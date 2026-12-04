// Getting songs into the Library tool and writing lyrics back, on each platform:
//   desktop app: a folder (scanned in Rust) or picked songs, written in place or as .lrc next to them
//   Android app: picked songs (content:// links), lyrics embedded in place
//   Chrome/Edge on the web: a folder with write access, so embedding and .lrc both work in place
//   other browsers: a folder or songs read-only; the .lrc files come out as one zip download
import { isApp, isMobile, AUDIO_EXT, stripExt } from './platform.js';
import { wasmInfo, wasmEmbed, tagsWasmAvailable } from './tagswasm.js';
import { readTags } from './tags.js';

const T = () => window.__TAURI__;
const isAudio = n => AUDIO_EXT.includes(String(n).split('.').pop().toLowerCase());

export const can = {
  folder: () => (isApp() && !isMobile()) || (!isApp() && (typeof window.showDirectoryPicker === 'function' || 'webkitdirectory' in document.createElement('input'))),
  writeInPlace: () => isApp() || typeof window.showDirectoryPicker === 'function',
  lrc: () => (isApp() && !isMobile()) || (!isApp()),
  embed: () => isApp() || (typeof window.showDirectoryPicker === 'function' && tagsWasmAvailable()),
};

// ---------------- app ----------------
async function appRows(cmd, args) {
  const rows = await T().core.invoke(cmd, args);
  return rows.map(r => ({ ...r, error: r.error || null }));
}

const appWriter = async (row, text, { embed, lrc }) => {
  await T().core.invoke('library_write', { path: row.path, lyrics: text, embed: !!embed, lrc: !!lrc && !isMobile() });
};

// ---------------- browser ----------------
async function fileInfo(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (tagsWasmAvailable()) {
    try { return await wasmInfo(bytes); } catch { /* fall through */ }
  }
  const t = readTags(bytes, file.name);
  const duration = await new Promise(res => {
    const a = new Audio();
    const url = URL.createObjectURL(file);
    a.preload = 'metadata';
    a.onloadedmetadata = () => { res(isFinite(a.duration) ? a.duration : 0); URL.revokeObjectURL(url); };
    a.onerror = () => { res(0); URL.revokeObjectURL(url); };
    a.src = url;
  });
  return { ...t, albumArtist: '', track: 0, duration, lyrics: '' };
}

async function browserRows(entries, onProgress) {
  // entries: [{ file, name, path, handle?, dir? , lrcNames? }]
  const out = new Array(entries.length);
  let i = 0, done = 0;
  const worker = async () => {
    while (i < entries.length) {
      const k = i++, e = entries[k];
      let info = {};
      let error = null;
      try { info = await fileInfo(e.file || await e.handle.getFile()); } catch (err) { error = String(err.message || err); }
      out[k] = { path: e.path, name: e.name, title: info.title || '', artist: info.artist || '', album: info.album || '', albumArtist: info.albumArtist || '',
        track: info.track || 0, duration: info.duration || 0, lyrics: info.lyrics || '', lrc: !!(e.lrcNames && e.lrcNames.has(stripExt(e.name).toLowerCase() + '.lrc')),
        error, _h: e.handle || null, _dir: e.dir || null, _file: e.file || null };
      onProgress && onProgress(++done, entries.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}

async function walkHandle(dir, prefix, out, recursive) {
  const names = new Set();
  const kids = [];
  for await (const [name, h] of dir.entries()) { names.add(name.toLowerCase()); kids.push([name, h]); }
  kids.sort((a, b) => a[0].localeCompare(b[0]));
  for (const [name, h] of kids) {
    if (h.kind === 'directory') { if (recursive && !name.startsWith('.')) await walkHandle(h, prefix + name + '/', out, recursive); }
    else if (isAudio(name)) out.push({ name, path: prefix + name, handle: h, dir, lrcNames: names });
  }
}

const handleWriter = async (row, text, { embed, lrc }) => {
  if (embed) {
    if (!tagsWasmAvailable()) throw new Error('Embedding needs the app here');
    const f = await row._h.getFile();
    const out = await wasmEmbed(new Uint8Array(await f.arrayBuffer()), text);
    const w = await row._h.createWritable();
    await w.write(out);
    await w.close();
  }
  if (lrc) {
    const fh = await row._dir.getFileHandle(stripExt(row.name) + '.lrc', { create: true });
    const w = await fh.createWritable();
    await w.write(text);
    await w.close();
  }
};

// read-only browsers: collect .lrc files for one zip download
export const zipBox = { files: new Map() };
const zipWriter = async (row, text) => { zipBox.files.set(row.path.replace(/\.[^./]+$/, '') + '.lrc', text); };

function pickInput(dir) {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    if (dir) input.webkitdirectory = true; else input.accept = 'audio/*';
    input.onchange = () => resolve([...(input.files || [])]);
    input.click();
  });
}

/**
 * Asks for a folder (or songs) and reads them. Returns { rows, write(row, text, mode), modes } or null if cancelled.
 * onProgress(done, total) while reading tags in the browser.
 */
export async function chooseFolder({ recursive = true, onProgress } = {}) {
  if (isApp()) {
    const dir = await T().dialog.open({ directory: true, multiple: false });
    if (!dir) return null;
    return { rows: await appRows('library_scan', { dir, recursive }), write: appWriter, modes: { embed: true, lrc: true } };
  }
  if (typeof window.showDirectoryPicker === 'function') {
    let dir;
    try { dir = await window.showDirectoryPicker({ mode: 'readwrite' }); } catch { return null; }
    const entries = [];
    await walkHandle(dir, '', entries, recursive);
    return { rows: await browserRows(entries, onProgress), write: handleWriter, modes: { embed: tagsWasmAvailable(), lrc: true } };
  }
  const files = (await pickInput(true)).filter(f => isAudio(f.name));
  if (!files.length) return null;
  const lrcNames = new Set(files.map(f => f.name.toLowerCase()));
  zipBox.files.clear();
  return { rows: await browserRows(files.map(f => ({ file: f, name: f.name, path: f.webkitRelativePath || f.name, lrcNames })), onProgress), write: zipWriter, modes: { embed: false, lrc: true, zip: true } };
}

export async function chooseSongs({ onProgress } = {}) {
  if (isApp()) {
    const picked = await T().dialog.open({ multiple: true, filters: isMobile() ? undefined : [{ name: 'Audio', extensions: AUDIO_EXT }] });
    if (!picked || !picked.length) return null;
    const paths = Array.isArray(picked) ? picked : [picked];
    return { rows: await appRows('library_info', { paths }), write: appWriter, modes: { embed: true, lrc: !isMobile() } };
  }
  if (typeof window.showOpenFilePicker === 'function') {
    let hs;
    try { hs = await window.showOpenFilePicker({ multiple: true, types: [{ description: 'Audio', accept: { 'audio/*': AUDIO_EXT.map(e => '.' + e) } }] }); } catch { return null; }
    const entries = hs.map(h => ({ name: h.name, path: h.name, handle: h }));
    // a picked file has no folder handle, so only embedding can write back
    return { rows: await browserRows(entries, onProgress), write: async (row, text, m) => handleWriter(row, text, { embed: m.embed, lrc: false }), modes: { embed: tagsWasmAvailable(), lrc: false } };
  }
  const files = await pickInput(false);
  if (!files.length) return null;
  zipBox.files.clear();
  return { rows: await browserRows(files.map(f => ({ file: f, name: f.name, path: f.name })), onProgress), write: zipWriter, modes: { embed: false, lrc: true, zip: true } };
}

// ---------------- zip (store only) ----------------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** A .zip (no compression) of { name: text } files. */
export function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), crc = crc32(d);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint32(14, crc, true); h.setUint32(18, d.length, true); h.setUint32(22, d.length, true); h.setUint16(26, n.length, true);
    parts.push(new Uint8Array(h.buffer), n, d);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, d.length, true); c.setUint32(24, d.length, true); c.setUint16(28, n.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), n);
    offset += 30 + n.length + d.length;
  }
  const size = central.reduce((s, p) => s + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.size || files.length, true); e.setUint16(10, files.size || files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
