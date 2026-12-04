//! Library tool: reads tags and lengths of many songs quickly, and writes lyrics into them.
//! Works on desktop paths and Android content:// links alike (both open as normal files here).

use std::str::FromStr;
use tauri::Runtime;
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

const AUDIO: &[&str] = &["mp3", "flac", "ogg", "opus", "m4a", "mp4", "aac", "wav", "aif", "aiff", "ape", "wv", "mpc", "spx", "oga", "alac"];

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    path: String,
    name: String,
    title: String,
    artist: String,
    album: String,
    album_artist: String,
    track: u32,
    duration: f64,
    /// "synced", "plain" or ""
    lyrics: String,
    /// a .lrc next to the song (desktop paths only)
    lrc: bool,
    error: Option<String>,
}

fn file_name(path: &str) -> String {
    let p = percent_decode(path);
    p.rsplit(['/', '\\', ':']).next().unwrap_or(&p).to_string()
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_local(path: &str) -> bool {
    !path.contains("://")
}

fn sidecar(path: &str) -> Option<std::path::PathBuf> {
    if !is_local(path) {
        return None;
    }
    Some(std::path::Path::new(path).with_extension("lrc"))
}

fn open<R: Runtime>(app: &tauri::AppHandle<R>, path: &str, write: bool) -> Result<std::fs::File, String> {
    let fp = FilePath::from_str(path).unwrap();
    let mut o = OpenOptions::new();
    o.read(true);
    if write {
        o.write(true);
    }
    app.fs().open(fp, o).map_err(|e| e.to_string())
}

fn row<R: Runtime>(app: &tauri::AppHandle<R>, path: &str) -> Row {
    let mut r = Row {
        path: path.to_string(), name: file_name(path), title: String::new(), artist: String::new(), album: String::new(),
        album_artist: String::new(), track: 0, duration: 0.0, lyrics: String::new(), lrc: false, error: None,
    };
    r.lrc = sidecar(path).map(|p| p.exists()).unwrap_or(false);
    match open(app, path, false).and_then(lrcs_core::tags::track_info) {
        Ok(i) => {
            r.title = i.title;
            r.artist = i.artist;
            r.album = i.album;
            r.album_artist = i.album_artist;
            r.track = i.track;
            r.duration = i.duration_ms as f64 / 1000.0;
            r.lyrics = i.lyrics;
        }
        Err(e) => r.error = Some(e),
    }
    r
}

/// Reads many files on several threads.
fn rows<R: Runtime>(app: &tauri::AppHandle<R>, paths: &[String]) -> Vec<Row> {
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 12);
    let chunk = paths.len().div_ceil(threads).max(1);
    let mut out: Vec<Row> = Vec::with_capacity(paths.len());
    std::thread::scope(|s| {
        let handles: Vec<_> = paths.chunks(chunk).map(|c| s.spawn(move || c.iter().map(|p| row(app, p)).collect::<Vec<_>>())).collect();
        for h in handles {
            out.extend(h.join().unwrap_or_default());
        }
    });
    out
}

fn walk(dir: &std::path::Path, recursive: bool, out: &mut Vec<String>, depth: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let p = e.path();
        let ft = match e.file_type() { Ok(t) => t, Err(_) => continue };
        if ft.is_dir() {
            if recursive && depth < 12 && !e.file_name().to_string_lossy().starts_with('.') {
                walk(&p, recursive, out, depth + 1);
            }
        } else if p.extension().and_then(|x| x.to_str()).map(|x| AUDIO.contains(&x.to_ascii_lowercase().as_str())).unwrap_or(false) {
            out.push(p.to_string_lossy().into_owned());
        }
    }
}

/// Every song in a folder (and its subfolders), with tags, length and whether it has lyrics.
#[tauri::command]
pub async fn library_scan<R: Runtime>(app: tauri::AppHandle<R>, dir: String, recursive: bool) -> Result<Vec<Row>, String> {
    let mut paths = Vec::new();
    walk(std::path::Path::new(&dir), recursive, &mut paths, 0);
    Ok(tauri::async_runtime::spawn_blocking(move || rows(&app, &paths)).await.map_err(|e| e.to_string())?)
}

/// The same for songs picked one by one (on Android these are content:// links).
#[tauri::command]
pub async fn library_info<R: Runtime>(app: tauri::AppHandle<R>, paths: Vec<String>) -> Result<Vec<Row>, String> {
    Ok(tauri::async_runtime::spawn_blocking(move || rows(&app, &paths)).await.map_err(|e| e.to_string())?)
}

/// Writes lyrics into the song (embed) and/or a .lrc next to it.
#[tauri::command]
pub async fn library_write<R: Runtime>(app: tauri::AppHandle<R>, path: String, lyrics: String, embed: bool, lrc: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if embed {
            let mut f = open(&app, &path, true)?;
            lrcs_core::tags::embed_lyrics_in_file(&mut f, &lyrics)?;
        }
        if lrc {
            let p = sidecar(&path).ok_or("A .lrc file can't be put next to this song here. Embed the lyrics instead.")?;
            std::fs::write(&p, lyrics.trim_end().to_string() + "\n").map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
