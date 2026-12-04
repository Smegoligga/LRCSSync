// Speech recognition with Whisper (transformers.js), on the device, in a background worker.
// Models download from Hugging Face the first time and are cached by the browser engine.

const LIB_VERSION = '3.8.1';
const CDN = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${LIB_VERSION}/dist/`;

export const MODELS = {
  tiny: { id: 'Xenova/whisper-tiny', label: 'Tiny (about 40 MB, fastest, often wrong on music)' },
  base: { id: 'Xenova/whisper-base', label: 'Base (about 80 MB, good, faster)' },
  small: { id: 'Xenova/whisper-small', label: 'Small (about 250 MB, most accurate, slower)' },
};

function config() {
  const o = window.LRCSSYNC_ASR || {};
  return { lib: o.lib || CDN + 'transformers.min.js', wasm: o.wasm || CDN, localPath: o.localPath || null };
}

const WORKER = `
let pipe = null, pipeId = null;
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type !== 'chunk') return;
    if (!pipe || pipeId !== m.model) {
      const T = await import(m.cfg.lib);
      if (m.cfg.localPath) { T.env.allowLocalModels = true; T.env.allowRemoteModels = false; T.env.localModelPath = m.cfg.localPath; }
      else { T.env.allowLocalModels = false; }
      T.env.backends.onnx.wasm.wasmPaths = m.cfg.wasm;
      pipe = await T.pipeline('automatic-speech-recognition', m.model, {
        dtype: 'q8', device: 'wasm',
        progress_callback: p => self.postMessage({ type: 'download', p }),
      });
      pipeId = m.model;
    }
    const out = await pipe(m.audio, { return_timestamps: 'word', language: m.language || null, task: 'transcribe' });
    self.postMessage({ type: 'chunk', id: m.id, chunks: out.chunks || [], text: out.text || '' });
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) });
  }
};`;

let worker = null;
function getWorker() {
  if (!worker) worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })), { type: 'module' });
  return worker;
}

/** Removes rumble below ~120 Hz (bass and kick) so the voice stands out a little. */
export function voiceFilter(x, sr) {
  const out = new Float32Array(x.length);
  const f = 120, q = Math.SQRT1_2;
  const w = 2 * Math.PI * f / sr, cs = Math.cos(w), al = Math.sin(w) / (2 * q);
  const b0 = (1 + cs) / 2 / (1 + al), b1 = -(1 + cs) / (1 + al), b2 = b0, a1 = -2 * cs / (1 + al), a2 = (1 - al) / (1 + al);
  for (let pass = 0; pass < 2; pass++) {
    const src = pass ? out : x;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < src.length; i++) {
      const v = src[i];
      const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = y;
      out[i] = y;
    }
  }
  return out;
}

/**
 * Transcribes 16 kHz mono audio. Returns words [{ text, start, end }] in ms.
 * onProgress({ phase: 'download'|'transcribe', done, total, file }); onChunk(wordsSoFar, fraction) after each piece.
 * `signal.aborted` stops between pieces.
 */
/**
 * Transcribes 16 kHz mono audio in overlapping pieces. Returns words [{ text, start, end }] in ms.
 * runPiece(float32Audio) -> { chunks: [{ text, timestamp: [startSec, endSec] }] } does the speech model call
 * (a worker in the app, the library directly in the benchmark).
 */
export async function transcribeWith(runPiece, samples, { onProgress, onChunk, signal, filter = true, regions = null } = {}) {
  const SR = 16000, WIN = 28 * SR, STEP = 24 * SR, EDGE = 2 * SR;
  const audio = filter ? voiceFilter(samples, SR) : samples;
  const starts = [];
  for (let s = 0; s < audio.length; s += STEP) { starts.push(s); if (s + WIN >= audio.length) break; }
  const words = [];

  // One piece, in ms from the start of the song. When the model gets stuck repeating itself, the repeats are
  // dropped and the rest of the piece is listened to again on its own (up to twice).
  const listenPiece = async (from, to, depth) => {
    const res = await runPiece(audio.slice(from, to));
    const got = [];
    for (const c of res.chunks || []) {
      const [a, b] = c.timestamp || [];
      if (a == null) continue;
      const text = String(c.text || '').trim();
      if (!text || /^\[.*\]$|^\(.*\)$/.test(text)) continue; // [Music], (upbeat music)
      got.push({ text, start: Math.round((from / SR + a) * 1000), end: Math.round((from / SR + (b ?? a + 0.3)) * 1000) });
    }
    const loop = findLoop(got);
    if (loop == null) {
      if (depth >= 2 || !regions) return got;
      // singing the model skipped (before the first word, after the last, or a long hole): listen to it on its own
      const ms = x => Math.round((x / 1000) * SR);
      const holes = [];
      const a0 = from / SR * 1000, b0 = to / SR * 1000;
      const edges = [a0, ...got.flatMap(w => [w.start, w.end]), b0];
      for (let i = 0; i + 1 < edges.length; i += 2) {
        const a = edges[i] + (i ? 300 : 0), b = edges[i + 1] - (i + 2 < edges.length ? 300 : 1500);
        if (sungBetween(regions, a, b) > 3000) {
          const first = regions.find(r => r[1] > a);
          holes.push([Math.max(a, first ? first[0] - 300 : a), b + (i + 2 < edges.length ? 300 : 1500)]);
        }
      }
      let out = got;
      for (const [a, b] of holes) {
        if (ms(b) - ms(a) < 4 * SR) continue;
        const more = await listenPiece(Math.max(from, ms(a)), Math.min(to, ms(b)), depth + 1);
        out = out.concat(more.filter(w => !out.some(o => Math.abs(o.start - w.start) < 200)));
      }
      return out.sort((x, y) => x.start - y.start);
    }
    const kept = got.slice(0, loop.keep);
    const resume = Math.max(from + SR, Math.round((loop.at / 1000) * SR));
    if (depth < 2 && to - resume > 5 * SR) {
      const more = await listenPiece(resume, to, depth + 1);
      return kept.concat(more.filter(w => w.start >= (kept.length ? kept[kept.length - 1].end : 0)));
    }
    return kept;
  };

  for (let k = 0; k < starts.length; k++) {
    if (signal && signal.aborted) break;
    const s = starts[k];
    onProgress && onProgress({ phase: 'transcribe', done: k, total: starts.length });
    const got = await listenPiece(s, Math.min(audio.length, s + WIN), 0);
    // keep words from the middle of each overlapping window
    const lo = k === 0 ? 0 : (s + EDGE) / SR * 1000, hi = k === starts.length - 1 ? Infinity : (s + WIN - EDGE) / SR * 1000;
    for (const w of got) if (w.start >= lo && w.start < hi) words.push(w);
    onChunk && onChunk(words.slice(), (k + 1) / starts.length);
  }
  onProgress && onProgress({ phase: 'transcribe', done: starts.length, total: starts.length });
  return dedupeRepeats(words);
}

/** ms of detected singing between a and b (0 without a singing map). */
function sungBetween(regions, a, b) {
  if (!regions || b <= a) return 0;
  let s = 0;
  for (const [x, y] of regions) s += Math.max(0, Math.min(y, b) - Math.max(x, a));
  return s;
}

const nw = t => String(t).toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '');

/**
 * Where the speech model got stuck: the same 1-8 word phrase three or more times in a row, or a pile of words
 * squeezed onto one moment. Returns { keep: words to keep (one copy of the phrase), at: ms where it went wrong }.
 */
export function findLoop(words) {
  const n = words.length;
  const t = words.map(w => nw(w.text));
  for (let i = 0; i < n; i++) {
    for (let p = 1; p <= 8 && i + 3 * p <= n; p++) {
      let reps = 1;
      while (i + (reps + 1) * p <= n) {
        let same = true;
        for (let k = 0; k < p; k++) if (t[i + k] !== t[i + reps * p + k]) { same = false; break; }
        if (!same) break;
        reps++;
      }
      if (reps >= 3 && p * reps >= 6) return { keep: i + p, at: words[i + p].start };
    }
    // 5+ words starting within 150 ms of each other: timestamps collapsed
    if (i + 5 <= n && words[i + 4].start - words[i].start <= 150) return { keep: i, at: words[i].start };
  }
  return null;
}

/** The app's version: the speech model runs in a background worker. */
export async function transcribe(samples, { model = 'base', language = null, onProgress, onChunk, signal, regions = null } = {}) {
  const w = getWorker();
  const cfg = config();
  const modelId = (MODELS[model] || MODELS.base).id;
  let id = 0;
  const onMsg = e => {
    if (e.data.type === 'download' && onProgress) {
      const p = e.data.p;
      if (p.status === 'progress') onProgress({ phase: 'download', file: p.file, done: p.loaded, total: p.total });
    }
  };
  const runPiece = piece => new Promise((resolve, reject) => {
    const myId = ++id;
    const h = e => {
      if (e.data.id !== myId) return;
      w.removeEventListener('message', h);
      e.data.type === 'error' ? reject(new Error(e.data.message)) : resolve(e.data);
    };
    w.addEventListener('message', h);
    w.postMessage({ type: 'chunk', id: myId, audio: piece, model: modelId, language, cfg });
  });
  w.addEventListener('message', onMsg);
  try {
    return await transcribeWith(runPiece, samples, { onProgress, onChunk, signal, regions });
  } finally {
    w.removeEventListener('message', onMsg);
  }
}

/** Whisper sometimes loops the same phrase over instrumentals: drop runs of 4+ identical words. */
export function dedupeRepeats(words) {
  const out = [];
  let run = 0;
  for (const w of words) {
    const prev = out[out.length - 1];
    run = prev && prev.text.toLowerCase() === w.text.toLowerCase() ? run + 1 : 0;
    if (run < 3) out.push(w);
  }
  return out;
}
