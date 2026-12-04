// Development tool: runs Sync all and Write lyrics on the test songs from make-songs.py and scores them.
//
//   TRANSFORMERS=/path/to/node_modules/@huggingface/transformers MODELS=/path/to/models \
//   node scripts/bench-audio/run.mjs SONG_DIR [tiny|base] [more SONG_DIRs...]
//
// What the speech model heard is cached next to each song (songNN.<model>.words.json), so changes to the
// alignment can be compared in seconds. Delete those files after changing the listening step itself.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeJs } from '../../ui/js/spectro.js';
import { analyzeBand, nearestSnap, DEFAULT_BAND } from '../../ui/js/voice.js';
import { alignLines, wordsToLines, snapLines, normWord } from '../../ui/js/align.js';
import { transcribeWith } from '../../ui/js/asr.js';
import { parse } from '../../ui/js/lrc.js';
import { matchRatio } from '../../ui/js/identify.js';

const dirs = process.argv.slice(2).filter(a => !/^(tiny|base|small)$/.test(a));
const model = process.argv.find(a => /^(tiny|base|small)$/.test(a)) || 'base';
let pipe = null;

async function listen(pcm, cache, regions) {
  if (existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8'));
  if (!pipe) {
    const T = await import(pathToFileURL(join(process.env.TRANSFORMERS, 'dist/transformers.node.mjs')));
    T.env.allowRemoteModels = false;
    T.env.localModelPath = process.env.MODELS;
    pipe = await T.pipeline('automatic-speech-recognition', `Xenova/whisper-${model}`, { dtype: 'q8' });
  }
  const t0 = Date.now();
  const words = await transcribeWith(piece => pipe(piece, { return_timestamps: 'word', language: 'en', task: 'transcribe' }), pcm, { regions });
  writeFileSync(cache, JSON.stringify(words));
  process.stderr.write(`  heard ${words.length} words in ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
  return words;
}

function readWav(p) {
  const b = readFileSync(p);
  let o = 12;
  while (o < b.length) { const id = b.toString('ascii', o, o + 4), n = b.readUInt32LE(o + 4); if (id === 'data') { o += 8; break; } o += 8 + n; }
  const n = (b.length - o) >> 1, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = b.readInt16LE(o + 2 * i) / 32768;
  return x;
}

function wer(ref, hyp) {
  const a = ref.flatMap(t => t.split(/\s+/)).map(normWord).filter(Boolean), b = hyp.map(w => normWord(w.text)).filter(Boolean);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length] / a.length;
}

const errs = [], perSong = [];
const split = { hit: 0, truth: 0, made: 0 }, ident = { right: 0, wrongOther: 0, songs: 0 };
const all = [];
let werSum = 0, songs = 0;
for (const dir of dirs) {
  for (const f of readdirSync(dir).filter(f => /^song\d+\.wav$/.test(f)).sort()) {
    const name = f.replace('.wav', ''), truth = JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8'));
    const pcm = readWav(join(dir, f));
    const spec = analyzeJs(pcm, 16000);
    const voice = analyzeBand(spec, DEFAULT_BAND.lo, DEFAULT_BAND.hi);
    const words = await listen(pcm, join(dir, `${name}.${model}.words.json`), voice.regions);
    // Sync all with plain lyrics
    const lines = truth.lines.map(l => ({ text: l.text }));
    const res = alignLines(lines, words, { voice });
    lines.forEach((l, i) => { l.t = res[i].t; l.raw = res[i].t; });
    snapLines(lines, voice, 180, nearestSnap);
    const e = lines.map((l, i) => (l.t == null ? 30000 : Math.abs(l.t - truth.lines[i].t)));
    errs.push(...e);
    if (process.env.DEBUG && name === process.env.DEBUG) {
      for (const [i, l] of lines.entries()) {
        const tr = truth.lines[i].t, near = words.filter(w => w.start > tr - 2500 && w.start < tr + 3500).map(w => `${w.text}@${(w.start / 1000).toFixed(2)}`).join(' ');
        console.log(`${e[i] > 300 ? 'XX' : '  '} truth ${(tr / 1000).toFixed(2)} got ${(l.t / 1000).toFixed(2)} (before snap ${(l.raw / 1000).toFixed(2)}) conf ${res[i].conf?.toFixed?.(2)} | ${l.text}\n      heard: ${near}`);
      }
      console.log('voice starts:', voice.starts.map(x => (x / 1000).toFixed(2)).join(' '));
      console.log('regions:', voice.regions.map(r => (r[0] / 1000).toFixed(2) + '-' + (r[1] / 1000).toFixed(2)).join(' '));
    }
    // Write lyrics: how many real line starts get a written line starting within 500 ms
    const made = wordsToLines(words, { starts: voice.starts });
    snapLines(made, voice, 320, nearestSnap); // as the app does after writing
    for (const tl of truth.lines) if (made.some(m => Math.abs(m.t - tl.t) <= 500)) split.hit++;
    split.truth += truth.lines.length; split.made += made.length;
    all.push({ words, text: truth.lines.map(l => l.text).join('\n') });
    const w = wer(truth.lines.map(l => l.text), words);
    werSum += w; songs++;
    perSong.push(`${dir.split('/').pop()}/${name} snr ${truth.snrDb}dB  within 300ms ${(100 * e.filter(x => x <= 300).length / e.length).toFixed(0)}%  median ${e.slice().sort((a, b) => a - b)[e.length >> 1]}ms  word errors ${(100 * w).toFixed(0)}%`);
  }
}
// song recognition from the first minute: right song recognised, and never another song
for (let i = 0; i < all.length; i++) {
  const heard = all[i].words.filter(w => w.start < all[i].words[0]?.start + 60000);
  ident.songs++;
  if (matchRatio(all[i].text, heard).ratio >= 0.55 && matchRatio(all[i].text, heard).matched >= 8) ident.right++;
  for (let j = 0; j < all.length; j++) if (j !== i) { const m = matchRatio(all[j].text, heard); if (m.ratio >= 0.55 && m.matched >= 8) ident.wrongOther++; }
}
errs.sort((a, b) => a - b);
const pct = x => (100 * errs.filter(e => e <= x).length / errs.length).toFixed(1) + '%';
if (process.env.PER_SONG) console.log(perSong.join('\n'));
console.log(JSON.stringify({ model, songs, lines: errs.length, within150: pct(150), within300: pct(300), within500: pct(500), within1s: pct(1000), median: errs[errs.length >> 1], wordErrorRate: (100 * werSum / songs).toFixed(1) + '%',
  writeLineStartsFound: (100 * split.hit / split.truth).toFixed(1) + '%', writeLinesMadePerReal: (split.made / split.truth).toFixed(2),
  recognised: `${ident.right}/${ident.songs}`, wrongSongRecognised: ident.wrongOther }));
