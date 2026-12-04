// Finds the right lyrics for a song file from its tags (or file name) and length, the way a lyrics app does for a
// whole library: tries LRCLIB's exact lookup, then searches, scores every candidate and only accepts one it's sure
// about. Wrong lyrics are worse than none, so it says "not found" rather than guess.
//
// The LRCLIB calls are passed in (api.get / api.search), so the same code runs in the app, the web version and the
// benchmark (scripts/sim-match.mjs).

// "(feat. X)", "[prod. by Y]", "(Remastered 2011)", "(Radio Edit)", "- 2011 Remaster", " feat. X" ...
const EXTRA = 'feat\\.?|ft\\.?|featuring|with|prod\\.?|produced\\s+by|remaster(?:ed)?|\\d{4}\\s+remaster(?:ed)?|remastered\\s+\\d{4}'
  + '|explicit|clean|dirty|radio\\s+edit|single\\s+version|album\\s+version|lp\\s+version|mono|stereo|bonus\\s+track|deluxe(?:\\s+edition)?'
  + '|original\\s+mix|official\\s+(?:audio|video|music\\s+video|lyric\\s+video)|lyrics?|hq|hd|audio|visualizer|from\\s+[^)\\]]*';
const BRACKETED = new RegExp(`\\s*[(\\[{][^)\\]}]*?\\b(?:${EXTRA})\\b[^)\\]}]*[)\\]}]`, 'gi');
const DASH_SUFFIX = new RegExp(`\\s+[-–—]\\s+(?:[^-–—]*\\b(?:${EXTRA})\\b.*)$`, 'i');
const BARE_FEAT = /\s+(?:feat\.?|ft\.?|featuring|prod\.?|produced\s+by)\s+.*$/i;

// Different recordings of a song: lyrics or timing differ, so they must match the user's file.
export const VERSION_WORDS = ['live', 'acoustic', 'remix', 'mix', 'edit', 'extended', 'instrumental', 'karaoke', 'demo',
  'sped up', 'speed up', 'slowed', 'reverb', 'nightcore', 'cover', "taylor's version", 'unplugged', 'session', 'rehearsal',
  'piano', 'orchestral', 'a cappella', 'acapella', 'remake', 'reprise', 'interlude', 'skit', 'chopped', 'screwed', 'tribute',
  '8d', 'bass boosted', 'en vivo', 'en directo', 'ao vivo'];
const VERSION_RE = new RegExp(`\\b(${VERSION_WORDS.map(w => w.replace(/ /g, '\\s+')).join('|')})\\b`, 'gi');
// these "versions" are the same recording: ignore them
const SAME_RECORDING = /\b(remaster(ed)?|radio\s+edit|single\s+version|album\s+version|lp\s+version|explicit|clean|dirty|mono|stereo|original\s+mix|bonus\s+track|deluxe)\b/gi;

export const fold = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[’‘`´]/g, "'").replace(/[“”]/g, '"');
/** Loose comparison key: letters and digits only, "&" = "and". */
export const key = s => fold(s).replace(/[&+]/g, ' and ').replace(/^the\s+/, '').replace(/[^\p{L}\p{N}]+/gu, '');
const tokens = s => fold(s).replace(/&/g, ' and ').split(/[^\p{L}\p{N}']+/u).map(t => t.replace(/'/g, '')).filter(Boolean);

/** Song title without featured artists, producers, remaster/edit tags, track numbers. */
export function cleanTitle(title) {
  let t = String(title || '').trim();
  t = t.replace(/^\s*(?:track\s*)?\d{1,3}\s*[-._)]\s*(?=\S)/i, '');
  let prev;
  do { prev = t; t = t.replace(BRACKETED, ''); } while (t !== prev);
  t = t.replace(DASH_SUFFIX, '').replace(BARE_FEAT, '').replace(/\s+/g, ' ').trim();
  return t || String(title || '').trim();
}

const SPLIT_ARTISTS = /\s*(?:,|;|\/|&|\+|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\band\b|\bvs\.?\b)\s*/i;

/** Everyone credited: artist field split on "&", ",", "feat." etc., plus "(feat. X)" from the title. Main artist first. */
export function credits(artist, title) {
  const out = [];
  const add = a => { a = a.trim(); if (a && !out.some(o => key(o) === key(a))) out.push(a); };
  // keep a band name with "&"/"and" in it whole as well as split, e.g. "Simon & Garfunkel"
  if (artist) add(artist);
  for (const a of String(artist || '').split(SPLIT_ARTISTS)) add(a);
  const m = String(title || '').matchAll(/(?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)/gi);
  for (const x of m) for (const a of x[1].split(/\s*(?:,|&|\band\b|\bx\b)\s*/i)) add(a);
  return out;
}

export const mainArtist = a => String(a || '').split(SPLIT_ARTISTS)[0].trim() || String(a || '').trim();

/** Title without version tags: "Heaven (Live)" / "Heaven - Live at X" -> "Heaven", for comparing titles. */
export function baseTitle(title) {
  let t = cleanTitle(title);
  const vb = new RegExp(`\\s*[(\\[{][^)\\]}]*?\\b(?:${VERSION_WORDS.map(w => w.replace(/ /g, '\\s+')).join('|')}|version)\\b[^)\\]}]*[)\\]}]`, 'gi');
  const vd = new RegExp(`\\s+[-–—]\\s+[^-–—]*\\b(?:${VERSION_WORDS.map(w => w.replace(/ /g, '\\s+')).join('|')}|version)\\b.*$`, 'i');
  const b = t.replace(vb, '').replace(vd, '').trim();
  return b || t;
}

/** Version words in a title (after taking out the ones that mean the same recording). */
export function versionOf(title) {
  const t = fold(title).replace(SAME_RECORDING, ' ');
  return new Set([...t.matchAll(VERSION_RE)].map(m => m[1].replace(/\s+/g, ' ').replace('speed up', 'sped up')));
}

/** Title/artist from a file name like "03. Artist - Title (feat. X).mp3" when the tags are empty. */
export function fromFileName(name) {
  let base = String(name || '').split(/[\\/]/).pop().replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ');
  base = base.replace(/^\s*(?:cd\s*\d+\s*[-.]?\s*)?\d{1,3}\s*[-._)]?\s+/i, '').trim();
  const parts = base.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    // "Artist - Title" or "Artist - Album - Title"
    const last = parts[parts.length - 1];
    // a last part that is only a tag: "2011 Remaster", "Live at X", "Radio Edit", "X Remix"
    const suffixy = /^(?:\d{4}\s+)?(?:remaster(?:ed)?(?:\s+\d{4})?|live(?:\s+(?:at|from|in|on)\b.*)?|.*\bremix|.*\bmix|radio\s+edit|edit|(?:single|album|acoustic|live|extended|radio|explicit|clean)\s+version|mono|stereo|bonus\s+track|demo|instrumental|explicit|clean|from\s+.*soundtrack|.*soundtrack)$/i.test(last.trim());
    if (parts.length === 2 && suffixy) return { title: base };
    const from = parts.length >= 3 && !suffixy ? 2 : 1;
    const title = parts.slice(from).join(' - ').trim().replace(/^\d{1,3}\s*[-._)]?\s+(?=\p{L})/u, '');
    return { artist: parts[0].trim(), title };
  }
  return { title: base };
}

/** "Various Artists", "Unknown Artist" and the like say nothing about who sings. */
export const isNoArtist = a => /^\s*(various(\s+artists?)?|va|unknown(\s+artist)?|<unknown>|artist|untitled|n\/?a|-+)\s*$/i.test(String(a || ''));

/** Title with a leading track number taken off ("05 Want Say" -> "Want Say"); null when there's none to take. */
export function withoutTrackNo(title) {
  const m = String(title || '').match(/^\s*\d{1,2}\s+(?=\p{L})(.*)$/u);
  return m && m[1].trim().length > 1 ? m[1].trim() : null;
}

// ---------------- similarity ----------------

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}
const ratio = (a, b) => (!a && !b ? 1 : 1 - lev(a, b) / Math.max(a.length, b.length));

/** 0..1 how alike two titles are, after cleaning. */
export function titleSim(a, b) {
  const n = withoutTrackNo(a);
  if (n) return Math.max(titleSim1(n, b), titleSim1(a, b));
  return titleSim1(a, b);
}

function titleSim1(a, b) {
  a = baseTitle(a); b = baseTitle(b);
  const ka = key(a), kb = key(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  // one is the other plus a subtitle: "Song (Part 2)" vs "Song" is NOT the same, but "Song, Pt. 1" style is close
  const r = ratio(ka, kb);
  const ta = new Set(tokens(a)), tb = new Set(tokens(b));
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  const jac = common / (ta.size + tb.size - common || 1);
  return Math.max(r, jac * 0.95);
}

/** 0..1 how well any credited artist matches. */
export function artistSim(userArtist, userTitle, recArtist) {
  if (!userArtist) return null;
  const mine = credits(userArtist, userTitle).map(key).filter(Boolean);
  const theirs = credits(recArtist, '').map(key).filter(Boolean);
  let best = 0;
  for (const a of mine) for (const b of theirs) {
    if (a === b) return 1;
    best = Math.max(best, ratio(a, b));
  }
  // "Beyoncé" inside "DJ Tyler Beyoncé" is a different artist: whole-name matches only (handled above)
  return best;
}

const synced = r => !!(r.syncedLyrics && r.syncedLyrics.trim());
const plain = r => !!(r.plainLyrics && r.plainLyrics.trim());
// f***, sh*t, n-, b—h (but not re-do, x-ray)
const MASKED = /(^|[\s\]])(?:[\p{L}]{0,6}[*#@$%!_]{2,}[\p{L}]{0,4}|[\p{L}]{1,6}[-–—]{1,3}|[\p{L}]{1,4}[–—]{1,2}[\p{L}]{1,4})(?=[\s,.!?)"']|$)/mu;
export const isCensored = r => MASKED.test(r.plainLyrics || '') || MASKED.test(r.syncedLyrics || '');
const censored = isCensored;

/**
 * Scores one LRCLIB record for the song. Returns { score 0..1, why } or null when it can't be the song.
 * song: { title, artist, album, duration (s) }
 */
export function scoreRecord(song, r, opts = {}) {
  if (r.instrumental || (!synced(r) && !plain(r))) return null;
  const ts = titleSim(song.title, r.trackName || r.name);
  if (ts < 0.6) return null;
  const as = artistSim(song.artist, song.title, r.artistName);
  if (as != null && as < 0.8) return null;

  // version words must agree ("Live", "Remix", "Sped Up"...)
  const vu = versionOf(song.title), vr = versionOf(`${r.trackName || ''} ${r.albumName || ''}`);
  const vrTitle = versionOf(r.trackName || '');
  let vPenalty = 0;
  for (const v of vrTitle) if (!vu.has(v)) vPenalty += 0.5;
  for (const v of vu) if (!vr.has(v)) vPenalty += 0.2;

  let ds = 0.5, diff = null;
  if (song.duration > 0 && r.duration > 0) {
    diff = Math.abs(r.duration - song.duration);
    // another recording: its timing can't fit this file. Live recordings differ a lot, so be stricter there.
    const live = versionOf(song.title).has('live') || versionOf(r.trackName || '').has('live');
    if (diff > (opts.maxDiff ?? (live ? 3 : 8))) return null;
    ds = diff <= 1.5 ? 1 : diff <= 3 ? 0.85 : diff <= 6 ? 0.45 : diff <= 12 ? 0.15 : 0;
  } else if (song.duration > 0) ds = 0.3;

  const albumBonus = song.album && r.albumName && key(cleanTitle(song.album)) === key(cleanTitle(r.albumName)) ? 0.05 : 0;
  const kind = synced(r) ? 0.08 : 0;
  const cens = censored(r) && !/\bclean\b/i.test(song.title || '') ? (opts.allowCensored ? 0.02 : 0.06) : 0;
  const score = 0.42 * ts + 0.28 * (as == null ? 0.7 : as) + 0.3 * ds + albumBonus + kind - cens - vPenalty;
  return { score, ts, as, ds, diff, synced: synced(r) };
}

/** Search requests to try, most specific first. */
export function attempts(song) {
  const raw = String(song.title || '').trim(), clean = cleanTitle(song.title), alb = cleanTitle(song.album || '');
  const who = song.artist ? credits(song.artist, song.title) : [];
  const main = song.artist ? mainArtist(song.artist) : '';
  const q = [];
  const add = p => { const s = JSON.stringify(p); if (!q.some(x => JSON.stringify(x) === s)) q.push(p); };
  if (clean && main) add({ track_name: clean, artist_name: main });
  if (raw && song.artist && raw !== clean) add({ track_name: raw, artist_name: song.artist });
  for (const a of who.slice(1)) if (clean && a !== song.artist) add({ track_name: clean, artist_name: a });
  if (clean) add({ track_name: clean });
  const noNum = withoutTrackNo(clean);
  if (noNum && main) add({ track_name: cleanTitle(noNum), artist_name: main });
  else if (noNum) add({ track_name: cleanTitle(noNum) });
  if (clean && main) add({ q: `${clean} ${main}` });
  // typos: each longer word of the title on its own, with the artist
  if (main) add({ q: main });
  if (main) for (const w of tokens(noNum || clean).filter(w => w.length >= 3).sort((a, b) => b.length - a.length).slice(0, 3)) add({ track_name: w, artist_name: main });
  return q;
}

/**
 * Finds lyrics for one song.
 * api: { get(params) -> record|null, search(params) -> [record] }  (LRCLIB /api/get and /api/search)
 * Returns { record, score, confidence: 'high'|'medium', alternatives, tried } or { record: null, ... }.
 */
export async function matchSong(song, api, { preferSynced = true, minScore = 0.72, maxSearches = 6, extra = [], offline = false } = {}) {
  const s = { ...song, title: song.title || '', artist: isNoArtist(song.artist) ? '' : (song.artist || '') };
  if (!s.title) return { record: null, reason: 'no title' };
  const seen = new Map();
  const consider = r => { if (r && r.id != null && !seen.has(r.id)) seen.set(r.id, r); };
  let tried = 0;
  for (const r of extra) consider(r);

  const best = () => {
    let top = null;
    for (const r of seen.values()) {
      const sc = scoreRecord(s, r);
      if (!sc) continue;
      if (!top || sc.score > top.score) top = { record: r, ...sc };
    }
    return top;
  };
  const good = b => b && b.score >= minScore + 0.12 && (!preferSynced || b.synced) && (b.diff == null || b.diff <= 2) && !censored(b.record);

  // 1. exact lookups (fast, cached on LRCLIB's side)
  if (!offline && s.duration > 0 && s.artist) {
    const tries = [{ track_name: cleanTitle(s.title), artist_name: mainArtist(s.artist) }];
    if (s.title !== cleanTitle(s.title) || s.artist !== mainArtist(s.artist)) tries.push({ track_name: s.title, artist_name: s.artist });
    for (const p of tries) {
      tried++;
      try { consider(await api.get({ ...p, duration: Math.round(s.duration) })); } catch (e) { if (e && e.fatal) throw e; }
      if (good(best())) break;
    }
  }
  // 2. searches until something good turns up
  if (!offline && !good(best())) {
    let n = 0;
    for (const p of attempts(s)) {
      // past the usual searches, only keep going while nothing at all has turned up (typos)
      if (n++ >= maxSearches && (best() || n > maxSearches + 4)) break;
      tried++;
      let res = [];
      try { res = await api.search(p); } catch (e) { if (e && e.fatal) throw e; }
      for (const r of res || []) consider(r);
      if (good(best())) break;
    }
  }

  const scored = [...seen.values()].map(r => ({ record: r, ...(scoreRecord(s, r) || { score: -1 }) }))
    .filter(x => x.score >= 0).sort((a, b) => b.score - a.score);
  let top = scored[0];
  // Without an artist, a title alone is only trusted when it's exact, the length matches and no other song fits
  if (top && !s.artist) {
    const sameArtist = x => artistSim(top.record.artistName, '', x.record.artistName) >= 0.8 || artistSim(x.record.artistName, '', top.record.artistName) >= 0.8;
    const rivals = scored.filter(x => x.ts === 1 && x.diff != null && x.diff <= 4 && !sameArtist(x));
    const albumOk = s.album && key(cleanTitle(s.album)) === key(cleanTitle(top.record.albumName || ''));
    if (top.ts < 1 || top.diff == null || top.diff > 2 || (rivals.length && !albumOk)) top = { ...top, score: Math.min(top.score, minScore - 0.01) };
  }
  if (!top || top.score < minScore) return { record: null, alternatives: scored.slice(0, 8), tried, reason: top ? 'not sure' : 'not found' };
  // prefer synced among near-equal candidates of the same version
  let pick = top;
  if (preferSynced && !top.synced) {
    const alt = scored.find(x => x.synced && x.score >= top.score - 0.06 && (x.diff == null || x.diff <= 3));
    if (alt) pick = alt;
  }
  // censored words: put the real ones back from an uncensored copy of the same song (timing stays)
  let uncensorFrom = null;
  if (censored(pick.record)) {
    const clean = scored.find(x => x !== pick && !censored(x.record) && x.synced && x.ts >= 0.95 && x.score >= pick.score - 0.08 && (x.diff == null || x.diff <= 3));
    if (clean) pick = clean;
    else {
      // the words are the same in every version (live, other albums...), so any uncensored copy will do
      const words = [...seen.values()].filter(r => r !== pick.record && !censored(r) && (r.plainLyrics || r.syncedLyrics)
        && titleSim(s.title, r.trackName) >= 0.95 && (!s.artist || artistSim(s.artist, s.title, r.artistName) >= 0.9));
      if (words.length) uncensorFrom = words[0];
    }
  }
  return { record: pick.record, uncensorFrom, censored: censored(pick.record) && !uncensorFrom, score: pick.score,
    confidence: pick.score >= minScore + 0.12 ? 'high' : 'medium', alternatives: scored.slice(0, 8), tried };
}
