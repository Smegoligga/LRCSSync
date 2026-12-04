// The Library window: pick a folder or songs, find lyrics for all of them, review, save.
import { LibraryRun, byAlbum, songOf, lyricsFor, albumKey } from './library.js';
import { lrclibApi } from './lrclib.js';
import { chooseFolder, chooseSongs, can, zipBox, makeZip } from './libraryio.js';
import { matchSong, cleanTitle } from './matcher.js';
import * as P from './platform.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mmss = s => { s = Math.round(s || 0); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

const LABEL = {
  queued: 'Waiting', searching: 'Searching', has: 'Has lyrics', found: 'Found', check: 'Check', unsure: 'Not sure',
  none: 'Not found', saving: 'Saving', saved: 'Saved', error: 'Error',
};

let rows = [], src = null, run = null, filter = 'all', hooks = {};
const els = new Map();

export function initLibrary(h) {
  hooks = h;
  $('libFolder').hidden = !can.folder();
  $('libFolder').onclick = () => load(chooseFolder);
  $('libFiles').onclick = () => load(chooseSongs);
  $('libStart').onclick = () => start();
  $('libStop').onclick = () => { if (run) run.stop(); };
  $('libSaveAll').onclick = () => saveAll();
  $('libZip').onclick = () => downloadZip();
  for (const [id, k, def] of [['libSkip', 'libSkip', true], ['libAuto', 'libAuto', true], ['libPlain', 'libPlain', true]]) {
    $(id).checked = P.load(k, def);
    $(id).onchange = e => P.store(k, e.target.checked);
  }
  $('libMode').value = P.load('libMode', 'embed');
  $('libMode').onchange = e => P.store('libMode', e.target.value);
  $('libConc').value = String(P.load('libConc', 16));
  $('libConc').onchange = e => P.store('libConc', +e.target.value);
  $('libFilters').onclick = e => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    filter = b.dataset.f;
    for (const x of $('libFilters').querySelectorAll('[data-f]')) x.classList.toggle('active', x === b);
    render();
  };
  $('libList').onclick = e => onListClick(e);
}

export function openLibrary() {
  $('dlgLibrary').showModal();
}

function mode() {
  const m = $('libMode').value;
  const embed = (m === 'embed' || m === 'both') && src?.modes.embed;
  const lrc = (m === 'lrc' || m === 'both' || (m === 'embed' && !src?.modes.embed)) && src?.modes.lrc;
  return { embed, lrc };
}

function modeNote() {
  if (!src) return '';
  const m = mode();
  if (src.modes.zip) return 'This browser can\'t write to your files: the .lrc files come out as one zip to download. Chrome or Edge on a computer, or the app, can embed them.';
  if (!m.embed && !m.lrc) return 'Nothing can be saved here.';
  return `Saving ${m.embed && m.lrc ? 'into each song and as a .lrc next to it' : m.embed ? 'into each song (embedded)' : 'as a .lrc file next to each song'}.`;
}

/** Test hook: load rows directly with a writer. */
export function loadRows(list, write, modes = { embed: true, lrc: true }) { return load(async () => ({ rows: list, write, modes })); }

async function load(chooser) {
  if (run && !run.stopped && $('libStop').hidden === false) return;
  $('libStats').textContent = 'Reading your songs...';
  $('libFill').style.width = '0%';
  let got;
  try {
    got = await chooser({ recursive: true, onProgress: (d, t) => { $('libStats').textContent = `Reading your songs... ${d} / ${t}`; $('libFill').style.width = (100 * d / t) + '%'; } });
  } catch (e) {
    $('libStats').textContent = "Couldn't read that: " + (e.message || e);
    return;
  }
  if (!got) { $('libStats').textContent = rows.length ? '' : 'Pick a folder or some songs.'; return; }
  src = got;
  rows = got.rows.map((r, i) => ({ ...r, id: i, status: r.error ? 'error' : undefined, message: r.error || undefined }));
  run = null;
  const has = rows.filter(r => r.lyrics || r.lrc).length;
  $('libStats').textContent = `${rows.length} song${rows.length === 1 ? '' : 's'}${has ? `, ${has} already ${has === 1 ? 'has' : 'have'} lyrics` : ''}. ${modeNote()}`;
  $('libStart').disabled = !rows.length;
  $('libZip').hidden = true;
  render();
}

async function start(only) {
  if (!rows.length) return;
  const write = (row, text) => src.write(row, text, mode());
  run = new LibraryRun(rows, { api: lrclibApi, write: (mode().embed || mode().lrc) ? write : null }, {
    concurrency: +$('libConc').value || 16,
    skipExisting: $('libSkip').checked,
    autoSave: $('libAuto').checked,
    allowPlain: $('libPlain').checked,
    onUpdate: row => update(row),
    onProgress: st => progress(st),
  });
  const todo = (only || rows).filter(r => !['saved', 'has'].includes(r.status) || r.force);
  for (const r of todo) if (r.status !== 'error' || !r._readError) r.status = 'queued';
  $('libStart').hidden = true;
  $('libStop').hidden = false;
  const t0 = Date.now();
  try {
    await run.run(todo.filter(r => r.status === 'queued'));
  } catch (e) {
    $('libStats').textContent = String(e.message || e);
  } finally {
    $('libStart').hidden = false;
    $('libStop').hidden = true;
    const st = run.stats();
    progress(st, (Date.now() - t0) / 1000);
    if (src.modes.zip && zipBox.files.size) $('libZip').hidden = false;
    render();
  }
}

function progress(st, secs) {
  const done = st.total - (st.queued || 0) - (st.searching || 0);
  $('libFill').style.width = (100 * done / Math.max(1, st.total)) + '%';
  const found = (st.found || 0) + (st.saved || 0) + (st.check || 0) + (st.saving || 0);
  const parts = [`${done} / ${st.total}`];
  if (secs != null) parts.push(`done in ${secs < 60 ? secs.toFixed(1) + ' s' : Math.round(secs / 60) + ' min'}`);
  else if (st.perSecond) parts.push(`${st.perSecond.toFixed(1)} songs/s`);
  parts.push(`${found} found`);
  if (st.saved) parts.push(`${st.saved} saved`);
  if (st.check) parts.push(`${st.check} to check`);
  if (st.unsure) parts.push(`${st.unsure} not sure`);
  if (st.none) parts.push(`${st.none} not found`);
  if (st.has) parts.push(`${st.has} already had lyrics`);
  if (st.error) parts.push(`${st.error} errors`);
  $('libStats').textContent = parts.join(' · ');
  const savable = rows.filter(r => (r.status === 'found' || r.status === 'check') && r.text).length;
  $('libSaveAll').textContent = savable ? `Save found (${savable})` : 'Save found';
  $('libSaveAll').disabled = !savable || !(mode().embed || mode().lrc);
}

async function saveAll(list) {
  const todo = (list || rows).filter(r => (r.status === 'found' || r.status === 'check') && r.text);
  if (!todo.length) return;
  const r0 = run || new LibraryRun(rows, { api: lrclibApi, write: (row, text) => src.write(row, text, mode()) }, { onUpdate: row => update(row) });
  r0.io.write = (row, text) => src.write(row, text, mode());
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < todo.length) await r0.save(todo[i++]); }));
  progress(r0.stats());
  if (src.modes.zip && zipBox.files.size) $('libZip').hidden = false;
}

function downloadZip() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(makeZip(zipBox.files));
  a.download = 'lyrics.zip';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---------------- list ----------------
const visible = r => filter === 'all' || (filter === 'found' ? ['found', 'saved', 'check', 'saving'].includes(r.status) : filter === 'missing' ? ['none', 'unsure', 'error'].includes(r.status) : r.status === filter);

function chip(r) {
  let l = LABEL[r.status] || '';
  if ((r.status === 'found' || r.status === 'check' || r.status === 'saved') && r.match) l = (r.status === 'saved' ? 'Saved' : r.status === 'check' ? 'Check' : 'Found') + (r.synced ? ' · synced' : ' · text');
  l = l || (r.lyrics ? 'Has lyrics' : r.lrc ? 'Has .lrc' : '');
  return l ? `<span class="lchip st-${r.status || 'new'}">${esc(l)}</span>` : '<span class="lchip lnone"></span>';
}

function rowHtml(r) {
  const s = songOf(r);
  let m = '';
  if (r.match) {
    const d = r.match.duration && r.duration ? Math.round((r.match.duration - r.duration) * 10) / 10 : null;
    m = `<span class="lm">${esc(r.match.trackName)} · ${esc(r.match.artistName)}${r.match.albumName ? ' · ' + esc(r.match.albumName) : ''}${d != null ? ` <span class="${Math.abs(d) <= 2 ? 'good' : 'warn'}">${d > 0 ? '+' : ''}${d}s</span>` : ''}${r.uncensored ? ' <span class="badge">uncensored</span>' : r.censored ? ' <span class="badge censored">censored</span>' : ''}</span>`;
  } else if (r.message) m = `<span class="lm warn">${esc(r.message)}</span>`;
  const acts = [];
  if ((r.status === 'found' || r.status === 'check') && r.text) acts.push('<button data-a="save">Save</button>');
  if ((r.alternatives && r.alternatives.length) || r.match) acts.push('<button data-a="choices">Choices</button>');
  if (['none', 'unsure', 'error', 'has', 'saved'].includes(r.status)) acts.push('<button data-a="again">Search again</button>');
  acts.push('<button data-a="open">Edit</button>');
  return `<div class="lrow st-${r.status || 'new'}" data-id="${r.id}">${chip(r)}<span class="ln">${r.track ? `<span class="muted">${r.track}</span> ` : ''}<b>${esc(s.title || r.name)}</b> <span class="muted">${esc(s.artist)} · ${mmss(r.duration)}</span></span>${m}<span class="lact">${acts.join('')}</span></div>`;
}

function render() {
  els.clear();
  const groups = byAlbum(rows.filter(visible));
  $('libList').innerHTML = groups.map(g => {
    const all = rows.filter(r => (r.album ? albumKey(r) : '|') === g.key);
    const got = all.filter(r => ['saved', 'found', 'check', 'has'].includes(r.status) || r.lyrics).length;
    return `<div class="lalbum" data-k="${esc(g.key)}"><div class="lahead"><b>${esc(g.album)}</b> <span class="muted">${esc(g.artist)}</span><span class="muted">${got} / ${all.length} with lyrics</span><span class="lact">${g.key !== '|' ? '<button data-a="album-find">Find album</button><button data-a="album-save">Save album</button><button data-a="album-other">Use another album...</button>' : ''}</span></div>${g.rows.map(rowHtml).join('')}</div>`;
  }).join('') || `<p class="muted">${rows.length ? 'Nothing here with this filter.' : 'Pick a folder (or some songs). LRCSSync looks up lyrics for every song on LRCLIB, picks the right version by title, artist and length, and saves them into the songs or as .lrc files.'}</p>`;
  for (const el of $('libList').querySelectorAll('.lrow')) els.set(+el.dataset.id, el);
}

let pending = new Set(), raf = 0;
function update(row) {
  pending.add(row);
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    for (const r of pending) {
      const el = els.get(r.id);
      if (!el) continue;
      const tmp = document.createElement('div');
      tmp.innerHTML = rowHtml(r);
      const n = tmp.firstChild;
      el.replaceWith(n);
      els.set(r.id, n);
    }
    pending.clear();
  });
}

async function onListClick(e) {
  const b = e.target.closest('button[data-a]');
  if (!b) return;
  const a = b.dataset.a;
  if (a.startsWith('album')) {
    const k = b.closest('.lalbum').dataset.k;
    const list = rows.filter(r => (r.album ? albumKey(r) : '|') === k);
    if (a === 'album-find') { for (const r of list) if (['none', 'unsure', 'error'].includes(r.status)) r.status = 'queued'; await start(list); }
    else if (a === 'album-save') await saveAll(list);
    else if (a === 'album-other') await otherAlbum(list);
    return;
  }
  const row = rows[+b.closest('.lrow').dataset.id];
  if (a === 'save') await saveAll([row]);
  else if (a === 'again') { row.force = true; row.status = 'queued'; await start([row]); row.force = false; }
  else if (a === 'open') hooks.openSong && hooks.openSong(row, row.text);
  else if (a === 'choices') showChoices(row, b.closest('.lrow'));
}

function showChoices(row, el) {
  const next = el.nextElementSibling;
  if (next && next.classList.contains('lchoices')) { next.remove(); return; }
  const alts = (row.alternatives || []).filter(x => x.record);
  const box = document.createElement('div');
  box.className = 'lchoices';
  box.innerHTML = (alts.length ? alts.map((x, i) => {
    const r = x.record, d = r.duration && row.duration ? Math.round((r.duration - row.duration) * 10) / 10 : null;
    return `<div class="lalt"><span>${esc(r.trackName)} · ${esc(r.artistName)} · ${esc(r.albumName || '')} · ${mmss(r.duration)}${d != null ? ` <span class="${Math.abs(d) <= 2 ? 'good' : 'warn'}">${d > 0 ? '+' : ''}${d}s</span>` : ''} ${r.syncedLyrics ? '<span class="badge synced">Synced</span>' : '<span class="badge">Text</span>'}</span><button data-i="${i}">Use</button></div>`;
  }).join('') : '<p class="muted">No other candidates. Try "Edit" to search by hand.</p>');
  box.onclick = ev => {
    const btn = ev.target.closest('button[data-i]');
    if (!btn) return;
    const rec = alts[+btn.dataset.i].record;
    row.match = rec;
    row.synced = !!rec.syncedLyrics;
    row.text = lyricsFor({ record: rec }, row, { allowPlain: true });
    row.status = 'check';
    box.remove();
    update(row);
    progress((run || new LibraryRun(rows, {})).stats());
  };
  el.after(box);
}

async function otherAlbum(list) {
  const name = prompt('Find lyrics on LRCLIB from which album? (for example the standard edition of a deluxe album, or the album a compilation song is from)', list[0]?.album || '');
  if (!name) return;
  const artist = songOf(list[0]).artist;
  $('libStats').textContent = `Looking for "${name}"...`;
  let extra = [];
  try { extra = await lrclibApi.search({ q: `${artist} ${cleanTitle(name)}` }); } catch (e) { $('libStats').textContent = String(e.message || e); return; }
  let n = 0;
  const r0 = run || new LibraryRun(rows, { api: lrclibApi }, { onUpdate: row => update(row), allowPlain: $('libPlain').checked });
  for (const row of list) {
    if (['saved', 'has'].includes(row.status)) continue;
    const res = await matchSong({ ...songOf(row), album: name }, lrclibApi, { extra, offline: true });
    if (res.record) { r0.finish(row, res); if (row.status === 'found') row.status = 'check'; update(row); n++; }
  }
  $('libStats').textContent = `Matched ${n} song${n === 1 ? '' : 's'} with "${name}". Check them, then Save album.`;
  progress(r0.stats());
}
