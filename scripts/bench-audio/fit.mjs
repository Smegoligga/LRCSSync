// Development tool: how well "fit timing to this recording" undoes a shift/stretch (extended intro, faster or
// slower version) on the test songs, using only the audio. Synced lyrics that are already right must stay put.
//   node scripts/bench-audio/fit.mjs SONG_DIR [SONG_DIR...]
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { analyzeJs } from '../../ui/js/spectro.js';
import { analyzeBand, nearestSnap, DEFAULT_BAND } from '../../ui/js/voice.js';
import { fitTiming, applyFit, refineFit } from '../../ui/js/fit.js';
import { snapLines } from '../../ui/js/align.js';

function readWav(p) {
  const b = readFileSync(p);
  let o = 12;
  while (o < b.length) { const id = b.toString('ascii', o, o + 4), n = b.readUInt32LE(o + 4); if (id === 'data') { o += 8; break; } o += 8 + n; }
  const n = (b.length - o) >> 1, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = b.readInt16LE(o + 2 * i) / 32768;
  return x;
}
let seed = 5;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const errs = [], cases = { shifted: [], stretched: [], unchanged: [] };
for (const dir of process.argv.slice(2)) {
  for (const f of readdirSync(dir).filter(f => /^song\d+\.wav$/.test(f)).sort()) {
    const truth = JSON.parse(readFileSync(join(dir, f.replace('.wav', '.json')), 'utf8'));
    const pcm = readWav(join(dir, f));
    const voice = analyzeBand(analyzeJs(pcm, 16000), DEFAULT_BAND.lo, DEFAULT_BAND.hi);
    for (const kind of ['shifted', 'stretched', 'unchanged']) {
      // lyrics timed for another version: this recording = theirs * scale + offset
      const offset = kind === 'unchanged' ? 0 : (rnd() < 0.5 ? -1 : 1) * (3000 + rnd() * 25000);
      const scale = kind === 'stretched' ? 0.97 + rnd() * 0.06 : 1;
      const theirs = truth.lines.map(l => ({ text: l.text, t: Math.round((l.t - offset) / scale) }));
      let fit = fitTiming(theirs, voice.level, 10, { durationHintMs: Math.abs(offset) + (scale !== 1 ? 2000 : 0) });
      if (fit.better && !process.env.NO_REFINE) fit = refineFit(theirs, voice.starts, fit);
      const lines = theirs.map(l => ({ text: l.text, t: fit.better ? applyFit(l.t, fit) : l.t }));
      snapLines(lines, voice, fit.better ? 600 : 250, nearestSnap);
      const e = lines.map((l, i) => Math.abs(l.t - truth.lines[i].t));
      errs.push(...e);
      cases[kind].push(...e);
    }
  }
}
const pct = (a, x) => (100 * a.filter(e => e <= x).length / a.length).toFixed(1) + '%';
for (const [k, a] of Object.entries(cases)) console.log(k.padEnd(10), 'lines', a.length, 'within 300 ms', pct(a, 300), 'within 1 s', pct(a, 1000));
console.log('all       ', 'within 300 ms', pct(errs, 300), 'within 1 s', pct(errs, 1000));
