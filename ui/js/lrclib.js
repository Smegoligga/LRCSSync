// LRCLIB search (https://lrclib.net).
import { httpFetch, isApp } from './platform.js';

const API = 'https://lrclib.net/api';
const UA = 'LRCSSync (https://github.com/Smegoligga/LRCSSync)';

async function getJson(url) {
  const headers = isApp() ? { 'User-Agent': UA } : {};
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await httpFetch(url, { method: 'GET', headers });
    if (res.ok) return res.json();
    last = res.status;
    if (res.status < 500 && res.status !== 429) break;
    await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
  }
  throw new Error(last >= 500 ? `LRCLIB is having problems right now (HTTP ${last}). Try again in a bit.` : `LRCLIB HTTP ${last}`);
}

/** Searches by title + artist, then by free text. Results sorted: synced first, closest length first. */
export async function search({ title, artist, album, q }, durationSec) {
  const urls = [];
  if (title) {
    const p = new URLSearchParams({ track_name: title });
    if (artist) p.set('artist_name', artist);
    if (album) p.set('album_name', album);
    urls.push(`${API}/search?${p}`);
    if (album) {
      const p2 = new URLSearchParams({ track_name: title });
      if (artist) p2.set('artist_name', artist);
      urls.push(`${API}/search?${p2}`);
    }
  }
  const free = q || [title, artist].filter(Boolean).join(' ');
  if (free) urls.push(`${API}/search?${new URLSearchParams({ q: free })}`);

  const seen = new Map();
  for (const u of urls) {
    const list = await getJson(u);
    for (const r of list || []) if (!seen.has(r.id)) seen.set(r.id, r);
    if (seen.size >= 5) break;
  }
  return rank([...seen.values()], durationSec);
}

export function rank(results, durationSec) {
  const diff = r => (durationSec && r.duration ? Math.abs(r.duration - durationSec) : 999);
  return results.slice().sort((a, b) => {
    const sa = a.syncedLyrics ? 0 : a.plainLyrics ? 1 : 2;
    const sb = b.syncedLyrics ? 0 : b.plainLyrics ? 1 : 2;
    const ca = diff(a) <= 3 ? 0 : 1, cb = diff(b) <= 3 ? 0 : 1;
    return ca - cb || sa - sb || diff(a) - diff(b);
  });
}

// ---------------- batch client for the Library tool ----------------
// /api/get and /api/search as the matcher wants them, with a memory cache and a shared pause when LRCLIB says
// "too many requests", so a big library doesn't hammer the server.
let pauseUntil = 0;
const cache = new Map();

async function getBatch(path) {
  if (cache.has(path)) return cache.get(path);
  const p = (async () => {
    const headers = isApp() ? { 'User-Agent': UA } : {};
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = pauseUntil - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      let res;
      try { res = await httpFetch(API + path, { method: 'GET', headers }); }
      catch (e) { if (attempt === 3) throw e; await new Promise(r => setTimeout(r, 600 * (attempt + 1))); continue; }
      if (res.status === 404) return null;
      if (res.ok) return res.json();
      if (res.status === 429 || res.status >= 500) {
        const ra = +(res.headers.get && res.headers.get('retry-after')) || 2 * (attempt + 1);
        pauseUntil = Math.max(pauseUntil, Date.now() + ra * 1000);
        continue;
      }
      throw new Error(`LRCLIB HTTP ${res.status}`);
    }
    const e = new Error('LRCLIB is busy right now. Try again in a minute.');
    e.fatal = true;
    throw e;
  })();
  cache.set(path, p);
  p.catch(() => cache.delete(path));
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return p;
}

export const lrclibApi = {
  get: p => getBatch('/get?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  search: async p => (await getBatch('/search?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v !== '' && v != null)))) || [],
};
