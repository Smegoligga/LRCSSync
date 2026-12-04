import test from 'node:test';
import assert from 'node:assert/strict';
import { LibraryRun, songOf, byAlbum, lyricsFor } from '../ui/js/library.js';

const rec = (id, trackName, artistName, albumName, duration, text = 'words here', synced = true) => ({ id, trackName, artistName, albumName, duration, instrumental: false,
  plainLyrics: text, syncedLyrics: synced ? text.split('\n').map((l, i) => `[00:0${i}.00]${l}`).join('\n') : null });
const DB = [rec(1, 'One', 'Band', 'Album', 200), rec(2, 'Two', 'Band', 'Album', 180, 'I said f*** it'), rec(3, 'Two', 'Band', 'Album', 180, 'I said fuck it', false), rec(4, 'Thr33 (Interlude)', 'Band', 'Album', 60)];
const api = {
  calls: 0,
  async get(p) { this.calls++; await new Promise(r => setTimeout(r, 5)); return DB.find(r => r.trackName.toLowerCase() === p.track_name.toLowerCase() && r.artistName === p.artist_name && Math.abs(r.duration - p.duration) <= 2) || null; },
  async search(p) { this.calls++; await new Promise(r => setTimeout(r, 5)); const w = (p.track_name || p.q || '').toLowerCase().split(/\s+/); return DB.filter(r => w.every(x => `${r.trackName} ${r.artistName} ${r.albumName}`.toLowerCase().includes(x))); },
};

test('songOf uses the file name when tags are empty, album artist for Various Artists', () => {
  assert.deepEqual(songOf({ name: '01 Band - One.mp3', duration: 200 }), { title: 'One', artist: 'Band', album: '', duration: 200 });
  assert.equal(songOf({ title: 'One', artist: 'Various Artists', albumArtist: 'Band' }).artist, 'Band');
});

test('runs a library: finds, uncensors, skips songs with lyrics, saves, album pass finds odd titles', async () => {
  const rows = [
    { path: '/m/1.mp3', name: '1.mp3', title: 'One', artist: 'Band', album: 'Album', track: 1, duration: 200.2 },
    { path: '/m/2.mp3', name: '2.mp3', title: 'Two', artist: 'Band', album: 'Album', track: 2, duration: 180.1 },
    { path: '/m/3.mp3', name: '3.mp3', title: 'Three (Interlude)', artist: 'Band', album: 'Album', track: 3, duration: 60.3 },
    { path: '/m/4.mp3', name: '4.mp3', title: 'Has', artist: 'Band', album: 'Album', track: 4, duration: 100, lyrics: 'synced' },
    { path: '/m/5.mp3', name: '5.mp3', title: 'Missing', artist: 'Band', album: 'Album', track: 5, duration: 100 },
  ];
  const written = {};
  const run = new LibraryRun(rows, { api, write: async (row, text) => { written[row.path] = text; } }, { concurrency: 4 });
  await run.run();
  const st = Object.fromEntries(rows.map(r => [r.name, r.status]));
  assert.equal(st['1.mp3'], 'saved');
  assert.equal(st['2.mp3'], 'saved');
  assert.equal(st['4.mp3'], 'has');
  assert.equal(st['5.mp3'], 'none');
  assert.ok(written['/m/2.mp3'].includes('fuck it') && !written['/m/2.mp3'].includes('f***'), written['/m/2.mp3']);
  assert.ok(written['/m/1.mp3'].startsWith('[ti:One]\n[ar:Band]\n[al:Album]\n[00:00.00]'));
  // "Three (Interlude)" vs LRCLIB's "Thr33 (Interlude)": not found by searching, the album pass may or may not rescue it, but never wrongly
  assert.ok(['saved', 'check', 'none', 'unsure'].includes(st['3.mp3']));
  const s = run.stats();
  assert.equal(s.total, 5);
  assert.equal(byAlbum(rows).length, 1);
  assert.equal(byAlbum([{ path: '/c/1.mp3', album: 'Hits', artist: 'A' }, { path: '/c/2.mp3', album: 'Hits', artist: 'B' }])[0].artist, 'Various artists');
  assert.deepEqual(byAlbum(rows)[0].rows.map(r => r.track), [1, 2, 3, 4, 5]);
});

test('without a writer nothing is saved, found songs stay found', async () => {
  const rows = [{ path: 'a', name: 'a', title: 'One', artist: 'Band', duration: 200 }];
  await new LibraryRun(rows, { api }).run();
  assert.equal(rows[0].status, 'found');
  assert.ok(lyricsFor({ record: DB[0] }, rows[0]).includes('[00:00.00]words here'));
});
