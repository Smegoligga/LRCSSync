// Development tool: measures how often matchSong() picks the right lyrics for a library of songs.
//
// It invents a music catalogue the way LRCLIB really looks (the same song on several albums, remasters, live and
// acoustic versions, radio edits, remixes, sped-up/slowed uploads, karaoke and instrumental entries, censored "clean"
// copies, covers, unrelated songs with the same title, songs that are missing, plain-only entries) and a user library
// with messy tags (feat. in titles, track numbers, no tags at all, accents dropped, typos, "Various Artists"...).
// A fake LRCLIB answers /api/get and /api/search like the real one (exact-ish lookup with +-2 s, token search,
// at most 20 results). Then every decision is checked:
//   right    = lyrics of the same song and the same version (length within 3 s), or "not found" when none exist
//   wrong    = lyrics of another song or another version (the bad outcome: worse than nothing)
//   missed   = said "not found" although the right lyrics were there
//
//   node scripts/sim-match.mjs [songs=3000] [seed=7]      BY_CASE=1 lists the wrong ones
import { matchSong } from '../ui/js/matcher.js';

const N = +(process.argv[2] || 3000);
const HARD = !!process.env.HARD; // patterns the matcher wasn't tuned on
let seed = +(process.argv[3] || 7);
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = a => a[Math.floor(rnd() * a.length)];
const chance = p => rnd() < p;

const W = ('love night heart fire dream baby girl boy time way home light dark gold blue red wild young sweet bad good river city ' +
  'summer winter rain sun moon star sky ocean road car money diamond ghost angel devil king queen crazy lonely broken forever ' +
  'tonight yesterday tomorrow alive dead free lost found run dance cry fly fall rise burn shine stay go back down up high low ' +
  'slow fast hold kiss touch feel need want tell say call come stop wait leave little big last first one two three everything nothing ' +
  'something someone nobody together alone again away better world life soul body mind eyes hands song music radio paradise').split(' ');
const GENERIC = ['Intro', 'Outro', 'Home', 'Hello', 'Love', 'Forever', 'Stay', 'Alive', 'Crazy', 'Run', 'Hold On', 'Interlude', 'Dreams', 'Faded', 'Closer', 'Heaven'];
const FIRST = ['The', '', '', '', '', 'Lil', 'DJ', 'Young', 'MC', ''];
const NAMEW = ['Arctic', 'Monkeys', 'Kanye', 'Adele', 'Drake', 'Beyoncé', 'Rosalía', 'Sigur', 'Rós', 'Daft', 'Punk', 'Kendrick', 'Lamar', 'Taylor',
  'Black', 'Keys', 'Killers', 'Strokes', 'Weeknd', 'Frank', 'Ocean', 'Tame', 'Impala', 'Lana', 'Rey', 'Mac', 'Miller', 'Kid', 'Cudi',
  'Travis', 'Scott', 'Florence', 'Machine', 'Mumford', 'Sons', 'Simon', 'Garfunkel', 'Earth', 'Wind', 'Fire', 'Sade', 'Björk', 'Mø',
  'Twenty', 'Pilots', 'Panic', 'Disco', 'Gorillaz', 'Coldplay', 'Radiohead', 'Muse', 'Blur', 'Oasis', 'Pixies', 'Slowdive', 'Joji',
  'Doja', 'Cat', 'Tyler', 'Creator', 'Bad', 'Bunny', 'Shakira', 'Stromae', 'Måneskin', 'Zedd', 'Avicii', 'Sia', 'Lorde', 'Halsey'];
const artistName = () => {
  const r = rnd();
  if (r < 0.12) return `${pick(NAMEW)} & ${pick(NAMEW)}`;
  if (r < 0.18) return `${pick(NAMEW)} and the ${pick(NAMEW)}s`;
  return `${pick(FIRST)} ${pick(NAMEW)}${chance(0.5) ? ' ' + pick(NAMEW) : ''}`.trim();
};
const cap = s => s.replace(/\b\p{L}/gu, c => c.toUpperCase());
const CJK = ['夜に駆ける', '紅蓮華', '사랑해요', '봄날', 'Bésame Mucho', 'Despacito', 'Dès que le vent soufflera', 'Ça va', 'Ojitos Lindos', 'Tú', 'Él', 'Über den Wolken', 'Smells Like Teen Spirit', "Don't Stop Me Now", "Sweet Child O' Mine", 'Rock & Roll', 'Rock and Roll', '22', '7 Rings', '1979', 'Mr. Brightside', 'Señorita'];
const titleName = () => {
  if (HARD && chance(0.12)) return pick(CJK);
  if (chance(0.12)) return pick(GENERIC);
  let t = cap(Array.from({ length: ri(1, 4) }, () => pick(W)).join(' '));
  if (chance(0.05)) t = `(${cap(pick(W))} ${cap(pick(W))}) ${t}`;
  if (chance(0.05)) t += `, Pt. ${ri(1, 3)}`;
  if (chance(0.06)) t = t.replace(/(\w)(\w*)$/, "$1$2'") + 'n';
  return t;
};
const lyricsText = (censor) => {
  const lines = Array.from({ length: ri(12, 40) }, () => cap(Array.from({ length: ri(3, 9) }, () => pick(W)).join(' ')));
  if (chance(0.4)) lines[ri(0, lines.length - 1)] += censor ? ' f*** this' : ' fuck this';
  return lines.join('\n');
};

// ---------------- catalogue ----------------
const records = [];
let nextId = 1;
function addRec(song, { title = song.title, artist = song.artist, album = song.album, duration, kind = 'album', synced = chance(0.8), lyrics = true, instrumental = false, censor = false }) {
  const text = lyrics && !instrumental ? lyricsText(censor) : '';
  records.push({
    id: nextId++, trackName: title, artistName: artist, albumName: album, duration: Math.round(duration * 1000) / 1000,
    instrumental, plainLyrics: text || null, syncedLyrics: text && synced ? text.split('\n').map((l, i) => `[00:${String(i * 2 % 60).padStart(2, '0')}.00]${l}`).join('\n') : null,
    _song: song.id, _kind: kind,
  });
}

const songs = [];
const artists = Array.from({ length: Math.max(60, N / 6) }, artistName);
for (let i = 0; i < N * 1.2; i++) {
  const artist = pick(artists);
  const song = { id: i, title: titleName(), artist, album: cap(`${pick(W)} ${pick(W)}`), duration: ri(110, 380) + rnd(), versions: {} };
  songs.push(song);
  if (chance(0.1)) { song.missing = true; continue; }          // not on LRCLIB at all
  const syncedMain = chance(0.8);
  addRec(song, { duration: song.duration, synced: syncedMain });
  if (chance(0.35)) addRec(song, { album: chance(0.5) ? 'Greatest Hits' : `${song.title} - Single`, duration: song.duration + rnd() * 2 - 1, synced: chance(0.6) });
  if (chance(0.2)) addRec(song, { title: chance(0.5) ? `${song.title} - ${ri(1999, 2015)} Remaster` : `${song.title} (Remastered ${ri(1999, 2015)})`, duration: song.duration + rnd() - 0.5, kind: 'album' });
  if (chance(0.15)) { const d = song.duration + ri(15, 70); song.versions.live = d; addRec(song, { title: chance(0.5) ? `${song.title} (Live)` : `${song.title} - Live at ${cap(pick(W))}`, duration: d, kind: 'live', synced: chance(0.5) }); }
  if (chance(0.1)) { const d = song.duration - ri(20, 55); song.versions.edit = d; addRec(song, { title: `${song.title} (Radio Edit)`, duration: d, kind: 'edit' }); }
  if (chance(0.1)) { const d = song.duration + ri(-30, 90); song.versions.remix = d; addRec(song, { title: `${song.title} (${pick(NAMEW)} Remix)`, duration: d, kind: 'remix' }); }
  if (chance(0.1)) { const d = song.duration * 0.8; song.versions.sped = d; addRec(song, { title: `${song.title} (Sped Up)`, duration: d, kind: 'sped' }); }
  if (chance(0.06)) addRec(song, { title: `${song.title} (Slowed + Reverb)`, duration: song.duration * 1.2, kind: 'slowed' });
  if (chance(0.06)) { const d = song.duration + ri(-20, 20); song.versions.acoustic = d; addRec(song, { title: `${song.title} (Acoustic)`, duration: d, kind: 'acoustic' }); }
  if (chance(0.15)) addRec(song, { title: chance(0.5) ? `${song.title} (Karaoke Version)` : song.title, artist: chance(0.5) ? 'Karaoke Hits Band' : song.artist, duration: song.duration + ri(-3, 3), kind: 'karaoke', instrumental: true, lyrics: false });
  if (chance(0.08)) addRec(song, { title: `${song.title} (Instrumental)`, duration: song.duration, kind: 'instr', instrumental: chance(0.7), lyrics: chance(0.3) });
  if (chance(0.15)) addRec(song, { title: chance(0.3) ? `${song.title} (Clean)` : song.title, duration: song.duration + rnd() - 0.5, kind: 'clean', censor: true, synced: chance(0.9) });
  if (chance(0.1)) addRec(song, { artist: pick(['Vitamin String Quartet', 'Boyce Avenue', 'Postmodern Jukebox', pick(artists)]), duration: song.duration + ri(-40, 40), kind: 'cover' });
  if (chance(0.06)) addRec(song, { artist: `${song.artist} feat. ${pick(artists)}`, duration: song.duration + rnd() - 0.5, kind: 'album' });
  if (HARD && chance(0.1)) addRec(song, { artist: `${song.artist}, ${pick(artists)}`, duration: song.duration + rnd() - 0.5, kind: 'album' });
  if (HARD && chance(0.08)) addRec(song, { title: `${song.title} (From "${cap(pick(W))} ${cap(pick(W))}")`, duration: song.duration + rnd() - 0.5, kind: 'album' });
  if (HARD && chance(0.06)) addRec(song, { title: song.title.toUpperCase(), duration: song.duration + rnd() - 0.5, kind: 'album', synced: true });
  if (HARD && chance(0.05)) addRec(song, { title: `${song.title} (Part 2)`, duration: song.duration + ri(-20, 20), kind: 'other-part' });
  if (chance(0.04)) addRec(song, { duration: song.duration + ri(4, 9), kind: 'album-badlen' }); // a wrongly cut upload
}

// ---------------- fake LRCLIB ----------------
const fold = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
const toks = s => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const index = records.map(r => ({ r, t: new Set(toks(r.trackName)), a: new Set(toks(r.artistName)), al: new Set(toks(r.albumName)), all: new Set([...toks(r.trackName), ...toks(r.artistName), ...toks(r.albumName)]) }));
const has = (set, q) => q.every(w => set.has(w) || [...set].some(x => x.startsWith(w) && w.length >= 3));
let calls = 0;
const api = {
  async get({ track_name, artist_name, album_name, duration }) {
    calls++;
    const t = fold(track_name).trim(), a = fold(artist_name).trim(), al = album_name ? fold(album_name).trim() : null;
    const hits = records.filter(r => fold(r.trackName).trim() === t && fold(r.artistName).trim() === a && (!al || fold(r.albumName).trim() === al) && Math.abs(r.duration - duration) <= 2);
    hits.sort((x, y) => Math.abs(x.duration - duration) - Math.abs(y.duration - duration));
    return hits[0] || null;
  },
  async search(p) {
    calls++;
    const qt = toks(p.track_name), qa = toks(p.artist_name), qal = toks(p.album_name), qq = toks(p.q);
    if (!qt.length && !qq.length) return [];
    const out = index.filter(x => (!qt.length || has(x.t, qt)) && (!qa.length || has(x.a, qa)) && (!qal.length || has(x.al, qal)) && (!qq.length || has(x.all, qq)))
      .map(x => ({ r: x.r, s: x.t.size - qt.length + rnd() * 1.5 }));
    out.sort((x, y) => x.s - y.s);
    return out.slice(0, 20).map(x => x.r);
  },
};

// ---------------- the user's library ----------------
const dropAccents = s => s.normalize('NFKD').replace(/[̀-ͯ]/g, '');
const typo = s => { if (s.length < 5) return s; const i = ri(1, s.length - 2); return s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2); };
function userTrack(song) {
  // which recording the file is
  const r = rnd();
  let version = 'album';
  if (r < 0.06 && song.versions.live) version = 'live';
  else if (r < 0.09 && song.versions.remix) version = 'remix';
  else if (r < 0.12 && song.versions.sped) version = 'sped';
  else if (r < 0.14 && song.versions.edit) version = 'edit';
  else if (r < 0.16 && song.versions.acoustic) version = 'acoustic';
  else if (r < 0.2) version = 'live-unlisted';     // a live recording LRCLIB doesn't have
  const durations = { album: song.duration, live: song.versions.live, remix: song.versions.remix, sped: song.versions.sped, edit: song.versions.edit, acoustic: song.versions.acoustic, 'live-unlisted': song.duration + ri(20, 80) };
  const suffix = { album: '', live: ' (Live)', remix: ' (Remix)', sped: ' (Sped Up)', edit: ' (Radio Edit)', acoustic: ' (Acoustic Version)', 'live-unlisted': chance(0.7) ? ' (Live)' : '' };
  let title = song.title + suffix[version], artist = song.artist, album = song.album;
  const duration = durations[version] + rnd() * 0.8 - 0.4;
  if (chance(0.15)) title += ` (feat. ${pick(artists)})`;
  if (HARD && chance(0.08)) title += ` (with ${pick(artists)})`;
  if (HARD && chance(0.05)) title += ` - From "${cap(pick(W))}" Soundtrack`;
  if (HARD && chance(0.06)) artist = `${artist} x ${pick(artists)}`;
  if (HARD && chance(0.05)) title = typo(typo(title));
  if (HARD && chance(0.04)) title = title.replace(/ and /gi, ' & ');
  if (chance(0.05)) title += ' [Explicit]';
  if (chance(0.05) && version === 'album') title += ` - ${ri(2001, 2019)} Remaster`;
  if (chance(0.04)) title = `${String(ri(1, 14)).padStart(2, '0')} ${title}`;
  if (chance(0.05)) title = title.toLowerCase();
  if (chance(0.05)) title = dropAccents(title);
  if (chance(0.03)) title = typo(title);
  if (chance(0.03)) title = title.replace(/'/g, '’');
  if (chance(0.1)) artist = `${artist} feat. ${pick(artists)}`;
  else if (chance(0.05)) artist = `${artist}, ${pick(artists)}`;
  if (chance(0.06)) artist = dropAccents(artist);
  if (chance(0.04)) artist = artist.replace(/^The /, '');
  if (chance(0.03)) artist = 'Various Artists';
  if (chance(0.15)) album = '';
  else if (chance(0.05)) album += ' (Deluxe Edition)';
  let file = null;
  if (chance(0.08)) { // no tags: only a file name
    file = chance(0.7) ? `${String(ri(1, 14)).padStart(2, '0')} ${artist} - ${title}.mp3` : `${String(ri(1, 14)).padStart(2, '0')} - ${title}.mp3`;
    title = ''; artist = ''; album = '';
  }
  return { song, version, tags: { title, artist, album, duration, file } };
}

function rightAnswers(t) {
  const kinds = { album: ['album'], live: ['live'], remix: ['remix'], sped: ['sped'], edit: ['edit'], acoustic: ['acoustic'], 'live-unlisted': [] }[t.version];
  // a "clean" copy with nothing actually censored has the same words, so it's fine too
  const ok = r => kinds.includes(r._kind) || (r._kind === 'clean' && t.version === 'album' && !/\*\*\*/.test(r.plainLyrics || ''));
  return records.filter(r => r._song === t.song.id && ok(r) && !r.instrumental && (r.plainLyrics || r.syncedLyrics) && Math.abs(r.duration - t.tags.duration) <= 3);
}

// ---------------- run ----------------
// what the app did before: one search by title + artist, take the top synced result that's within 3 s
async function naive(t) {
  let res = await api.search({ track_name: t.title, artist_name: t.artist });
  if (!res.length) res = await api.search({ q: `${t.title} ${t.artist}` });
  const ok = res.filter(r => (r.syncedLyrics || r.plainLyrics) && !r.instrumental);
  ok.sort((a, b) => (Math.abs(a.duration - t.duration) <= 3 ? 0 : 1) - (Math.abs(b.duration - t.duration) <= 3 ? 0 : 1) || (b.syncedLyrics ? 1 : 0) - (a.syncedLyrics ? 1 : 0) || Math.abs(a.duration - t.duration) - Math.abs(b.duration - t.duration));
  return { record: ok[0] || null };
}
import { fromFileName } from '../ui/js/matcher.js';
const tracks = Array.from({ length: N }, () => userTrack(pick(songs)));
const tally = { censoredOnly: 0, right: 0, wrong: 0, missed: 0, rightNone: 0, syncedWhenPossible: 0, syncedPossible: 0, found: 0 };
const wrongs = [], misses = [];
let t0 = Date.now();
for (const t of tracks) {
  let { title, artist, album, duration, file } = t.tags;
  if (!title && file) ({ title = '', artist = '' } = fromFileName(file));
  const res = process.env.NAIVE ? await naive({ title, artist, album, duration }) : await matchSong({ title, artist, album, duration }, api);
  const ok = rightAnswers(t);
  const got = res.record;
  if (got) tally.found++;
  if (ok.some(r => r.syncedLyrics)) { tally.syncedPossible++; if (got && got.syncedLyrics && ok.includes(got)) tally.syncedWhenPossible++; }
  if (!ok.length) {
    if (!got) { tally.right++; tally.rightNone++; } else { tally.wrong++; wrongs.push({ t, got }); }
  } else if (got && ok.includes(got)) tally.right++;
  else if (got && got._song === t.song.id && got._kind === 'clean' && t.version === 'album' && res.uncensorFrom) tally.right++; // censored, fixed with real words
  else if (got && got._song === t.song.id && got._kind === 'clean' && t.version === 'album' && res.censored && !records.some(r => r._song === t.song.id && r.plainLyrics && !/\*\*\*/.test(r.plainLyrics))) { tally.right++; tally.censoredOnly++; } // only censored lyrics exist anywhere: flagged as such
  else if (got) { tally.wrong++; wrongs.push({ t, got }); }
  else { tally.missed++; misses.push({ t, res }); }
}
const pct = x => (100 * x / N).toFixed(1) + '%';
console.log(JSON.stringify({ songs: N, right: pct(tally.right), censoredOnly: tally.censoredOnly, wrong: pct(tally.wrong), missed: pct(tally.missed), syncedWhenAvailable: (100 * tally.syncedWhenPossible / tally.syncedPossible).toFixed(1) + '%', callsPerSong: (calls / N).toFixed(2), msPerSong: ((Date.now() - t0) / N).toFixed(2) }));
if (process.env.BY_CASE) {
  for (const w of wrongs.slice(0, +process.env.BY_CASE || 15)) console.log('WRONG', w.t.version, JSON.stringify(w.t.tags), '->', w.got._kind, w.got.trackName, '|', w.got.artistName, w.got.duration, 'song', w.got._song === w.t.song.id ? 'same' : 'OTHER');
  for (const m of misses.slice(0, +process.env.BY_CASE || 15)) console.log('MISS ', m.t.version, JSON.stringify(m.t.tags), m.res.reason, m.res.alternatives?.[0] ? `best ${m.res.alternatives[0].score.toFixed(2)} ${m.res.alternatives[0].record.trackName}|${m.res.alternatives[0].record.artistName} ${m.res.alternatives[0].record._kind}` : '');
}
