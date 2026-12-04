// Library tool: finds lyrics for many songs at once and writes them (embedded or as .lrc).
// The file access is passed in, so the same engine runs in the apps, the web version and tests.
import { matchSong, fromFileName, isNoArtist, cleanTitle, key } from './matcher.js';
import { parse, format } from './lrc.js';
import { uncensor } from './censor.js';

/** Song row -> what the matcher needs: tags, or the file name when the tags are empty. */
export function songOf(row) {
  let title = row.title || '', artist = row.artist || '';
  if (!title) { const f = fromFileName(row.name || row.path || ''); title = f.title || ''; artist = artist || f.artist || ''; }
  if ((!artist || isNoArtist(artist)) && row.albumArtist && !isNoArtist(row.albumArtist)) artist = row.albumArtist;
  return { title, artist, album: row.album || '', duration: row.duration || 0 };
}

const folderOf = p => String(p || '').replace(/[\\/][^\\/]*$/, '');
/** Songs of one album: same album name in the same folder (so compilations with many artists stay together). */
export const albumKey = row => `${folderOf(row.path)}|${key(cleanTitle(row.album || ''))}`;

/** The LRC text to write for a match: synced if there is, else plain; real words put back into censored lyrics. */
export function lyricsFor(res, row, { allowPlain = true } = {}) {
  const r = res.record;
  if (!r) return null;
  let text = r.syncedLyrics && r.syncedLyrics.trim() ? r.syncedLyrics : allowPlain ? r.plainLyrics : null;
  if (!text) return null;
  if (res.uncensorFrom) {
    const d = parse(text);
    if (uncensor(d.lines, res.uncensorFrom.plainLyrics || res.uncensorFrom.syncedLyrics || '')) {
      text = d.synced ? format({ meta: {}, lines: d.lines }).replace(/^\[re:[^\]]*]\n/m, '') : d.lines.map(l => l.text).join('\n');
    }
  }
  const head = [];
  const t = (row.title || r.trackName || '').replace(/[[\]]/g, ''), a = (row.artist || r.artistName || '').replace(/[[\]]/g, ''), al = (row.album || r.albumName || '').replace(/[[\]]/g, '');
  if (t) head.push(`[ti:${t}]`);
  if (a) head.push(`[ar:${a}]`);
  if (al) head.push(`[al:${al}]`);
  return (head.length && /^\s*\[\d/.test(text) ? head.join('\n') + '\n' : '') + text.trim() + '\n';
}

/**
 * Runs the search over rows.
 * io: { api: {get, search}, write(row, text) -> Promise }  (write optional: without it nothing is saved)
 * opts: { concurrency, skipExisting, autoSave, allowPlain, onUpdate(row), onProgress(stats) }
 */
export class LibraryRun {
  constructor(rows, io, opts = {}) {
    this.rows = rows;
    this.io = io;
    this.opts = { concurrency: 8, skipExisting: true, autoSave: true, allowPlain: true, ...opts };
    this.stopped = false;
    this.done = 0;
    this.times = [];
  }

  stop() { this.stopped = true; }

  stats() {
    const c = { total: this.rows.length };
    for (const r of this.rows) c[r.status] = (c[r.status] || 0) + 1;
    const now = Date.now();
    this.times = this.times.filter(t => now - t < 5000);
    c.perSecond = this.times.length / Math.min(5, Math.max(0.5, (now - (this.times[0] || now)) / 1000 || 0.5));
    return c;
  }

  set(row, patch) {
    Object.assign(row, patch);
    this.opts.onUpdate && this.opts.onUpdate(row);
  }

  async one(row) {
    if (this.opts.skipExisting && (row.lyrics || row.lrc) && !row.force) { this.set(row, { status: 'has' }); return; }
    this.set(row, { status: 'searching' });
    try {
      const res = await matchSong(songOf(row), this.io.api, { preferSynced: true });
      this.finish(row, res);
    } catch (e) {
      this.set(row, { status: 'error', message: String(e && e.message || e) });
    }
  }

  finish(row, res) {
    const text = res.record ? lyricsFor(res, row, this.opts) : null;
    if (!text) {
      this.set(row, { status: res.alternatives && res.alternatives.length ? 'unsure' : 'none', match: null, alternatives: res.alternatives || [], text: null });
      return;
    }
    const synced = !!(res.record.syncedLyrics && res.record.syncedLyrics.trim());
    const status = res.confidence === 'high' ? 'found' : 'check';
    this.set(row, { status, match: res.record, synced, censored: !!res.censored, uncensored: !!res.uncensorFrom, alternatives: res.alternatives || [], text });
  }

  async save(row) {
    if (!this.io.write || !row.text) return;
    this.set(row, { status: 'saving' });
    try {
      await this.io.write(row, row.text);
      this.set(row, { status: 'saved', lyrics: row.synced ? 'synced' : 'plain' });
    } catch (e) {
      this.set(row, { status: 'error', message: String(e && e.message || e) });
    }
  }

  /** Finds lyrics for the given rows (default: all not yet done). Saves high-confidence ones when autoSave. */
  async run(rows = this.rows.filter(r => !r.status || r.status === 'queued')) {
    this.stopped = false;
    for (const r of rows) if (!r.status || r.status === 'queued') r.status = 'queued';
    let i = 0;
    const saves = [];
    const worker = async () => {
      while (!this.stopped && i < rows.length) {
        const row = rows[i++];
        await this.one(row);
        this.times.push(Date.now());
        this.done++;
        if (this.opts.autoSave && row.status === 'found') saves.push(this.save(row));
        this.opts.onProgress && this.opts.onProgress(this.stats());
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, this.opts.concurrency) }, worker));
    await Promise.all(saves);
    if (!this.stopped) await this.albumPass(rows);
    this.opts.onProgress && this.opts.onProgress(this.stats());
  }

  /** Songs not found: look at the rest of their album on LRCLIB, which catches odd titles and typos. */
  async albumPass(rows) {
    const groups = new Map();
    for (const r of rows) {
      if (!r.album) continue;
      const k = albumKey(r);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    for (const list of groups.values()) {
      const missed = list.filter(r => r.status === 'none' || r.status === 'unsure');
      if (!missed.length || this.stopped) continue;
      let extra = [];
      for (const artist of [...new Set(missed.map(r => songOf(r).artist).filter(Boolean))].slice(0, 3)) {
        try { extra.push(...(await this.io.api.search({ q: `${artist} ${cleanTitle(missed[0].album)}` }) || [])); } catch { /* try the next */ }
      }
      if (!extra.length) continue;
      for (const row of missed) {
        const res = await matchSong(songOf(row), this.io.api, { extra: [...extra, ...(row.alternatives || []).map(a => a.record)], offline: true });
        if (res.record) {
          this.finish(row, res);
          if (this.opts.autoSave && row.status === 'found') await this.save(row);
        }
      }
    }
  }
}

/** Groups rows by album for display: [{ key, album, artist, rows }] in first-seen order. */
export function byAlbum(rows) {
  const out = new Map();
  for (const r of rows) {
    const k = r.album ? albumKey(r) : '|';
    // (no album: one "No album" group)
    if (!out.has(k)) out.set(k, { key: k, album: r.album || 'No album', artist: '', rows: [] });
    out.get(k).rows.push(r);
  }
  for (const g of out.values()) {
    if (g.key === '|') continue;
    const aa = g.rows.find(r => r.albumArtist)?.albumArtist;
    const names = new Set(g.rows.map(r => key(r.artist)));
    g.artist = aa || (names.size === 1 ? g.rows[0].artist : 'Various artists');
  }
  for (const g of out.values()) g.rows.sort((a, b) => (a.track || 999) - (b.track || 999) || String(a.name).localeCompare(String(b.name)));
  return [...out.values()];
}
