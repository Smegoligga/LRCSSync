//! Reading and writing lyrics embedded in audio files (MP3, FLAC, Ogg, Opus, M4A, WAV, AIFF, APE...).

use lofty::config::{ParseOptions, WriteOptions};
use lofty::file::{AudioFile, FileType, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag, TagSupport, TagType};
use std::io::Cursor;

fn target_type(file_type: FileType, primary: TagType) -> TagType {
    match file_type {
        // ID3v2 is what players read for these (WAV/AIFF's own tag formats have no lyrics field)
        FileType::Mpeg | FileType::Wav | FileType::Aiff => TagType::Id3v2,
        _ => primary,
    }
}

fn lyrics_key(tag_type: TagType) -> ItemKey {
    // ID3v2 only accepts lyrics as USLT (UnsyncLyrics); it holds LRC text fine and is what players read
    if tag_type == TagType::Id3v2 { ItemKey::UnsyncLyrics } else { ItemKey::Lyrics }
}

/// Returns `audio` with `lyrics` written into its tags. Other tags are kept.
pub fn embed_lyrics(audio: &[u8], lyrics: &str) -> Result<Vec<u8>, String> {
    let mut cursor = Cursor::new(audio.to_vec());
    let mut tagged = Probe::new(&mut cursor)
        .options(ParseOptions::new())
        .guess_file_type()
        .map_err(|e| e.to_string())?
        .read()
        .map_err(|e| format!("Can't read this file's tags: {e}"))?;
    let tt = target_type(tagged.file_type(), tagged.primary_tag_type());
    if !matches!(tagged.file_type().tag_support(tt), TagSupport::ReadWrite) {
        return Err("This file type can't hold lyrics".into());
    }
    if tagged.tag(tt).is_none() {
        tagged.insert_tag(Tag::new(tt));
    }
    let tag = tagged.tag_mut(tt).unwrap();
    tag.remove_key(ItemKey::Lyrics);
    tag.remove_key(ItemKey::UnsyncLyrics);
    let lyrics = lyrics.trim_end().replace("\r\n", "\n");
    if !tag.insert_text(lyrics_key(tt), lyrics) {
        return Err("Couldn't add lyrics to this file's tags".into());
    }
    let mut out = Cursor::new(audio.to_vec());
    tagged
        .save_to(&mut out, WriteOptions::default())
        .map_err(|e| format!("Couldn't write the tags: {e}"))?;
    Ok(out.into_inner())
}

/// Lyrics found in any of the file's tags.
pub fn read_lyrics(audio: &[u8]) -> Option<String> {
    let mut cursor = Cursor::new(audio);
    let tagged = Probe::new(&mut cursor).guess_file_type().ok()?.read().ok()?;
    for tag in tagged.tags() {
        for key in [ItemKey::Lyrics, ItemKey::UnsyncLyrics] {
            if let Some(v) = tag.get_string(key) {
                if !v.trim().is_empty() {
                    return Some(v.to_string());
                }
            }
        }
    }
    None
}

/// What the library list needs to know about a song file.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TrackInfo {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub track: u32,
    pub duration_ms: u64,
    /// "synced", "plain" or "" for none
    pub lyrics: String,
}

fn lyrics_kind(text: &str) -> &'static str {
    let synced = text.lines().any(|l| {
        let l = l.trim_start();
        l.len() > 6 && l.as_bytes()[0] == b'[' && l.as_bytes()[1].is_ascii_digit() && l[1..].contains(':')
            && l[1..l.find(']').unwrap_or(1)].chars().all(|c| c.is_ascii_digit() || c == ':' || c == '.')
    });
    if synced { "synced" } else if text.trim().is_empty() { "" } else { "plain" }
}

/// Tags, length and whether lyrics are embedded, read from any seekable source (only the parts needed are read).
pub fn track_info<R: std::io::Read + std::io::Seek>(reader: R) -> Result<TrackInfo, String> {
    let tagged = Probe::new(std::io::BufReader::new(reader))
        .guess_file_type()
        .map_err(|e| e.to_string())?
        .read()
        .map_err(|e| e.to_string())?;
    let mut info = TrackInfo { duration_ms: tagged.properties().duration().as_millis() as u64, ..Default::default() };
    let get = |k: ItemKey| -> String {
        // primary tag first, then any other
        tagged.primary_tag().and_then(|t| t.get_string(k).map(str::to_string))
            .or_else(|| tagged.tags().iter().find_map(|t| t.get_string(k).map(str::to_string)))
            .unwrap_or_default()
    };
    info.title = get(ItemKey::TrackTitle);
    info.artist = get(ItemKey::TrackArtist);
    info.album = get(ItemKey::AlbumTitle);
    info.album_artist = get(ItemKey::AlbumArtist);
    info.track = get(ItemKey::TrackNumber).split('/').next().and_then(|n| n.trim().parse().ok()).unwrap_or(0);
    for tag in tagged.tags() {
        for k in [ItemKey::Lyrics, ItemKey::UnsyncLyrics] {
            if let Some(v) = tag.get_string(k) {
                let kind = lyrics_kind(v);
                if kind == "synced" || (kind == "plain" && info.lyrics.is_empty()) {
                    info.lyrics = kind.to_string();
                }
            }
        }
    }
    Ok(info)
}

/// Writes lyrics into an open file in place (opened for reading and writing). Other tags are kept.
pub fn embed_lyrics_in_file(file: &mut std::fs::File, lyrics: &str) -> Result<(), String> {
    use std::io::{Seek, SeekFrom};
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut tagged = Probe::new(std::io::BufReader::new(&mut *file))
        .guess_file_type()
        .map_err(|e| e.to_string())?
        .read()
        .map_err(|e| format!("Can't read this file's tags: {e}"))?;
    let tt = target_type(tagged.file_type(), tagged.primary_tag_type());
    if !matches!(tagged.file_type().tag_support(tt), TagSupport::ReadWrite) {
        return Err("This file type can't hold lyrics".into());
    }
    if tagged.tag(tt).is_none() {
        tagged.insert_tag(Tag::new(tt));
    }
    let tag = tagged.tag_mut(tt).unwrap();
    tag.remove_key(ItemKey::Lyrics);
    tag.remove_key(ItemKey::UnsyncLyrics);
    if !tag.insert_text(lyrics_key(tt), lyrics.trim_end().replace("\r\n", "\n")) {
        return Err("Couldn't add lyrics to this file's tags".into());
    }
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    tagged.save_to(file, WriteOptions::default()).map_err(|e| format!("Couldn't write the tags: {e}"))
}

/// Frames the request body used by the app: u32 LE lyrics length, lyrics (UTF-8), audio bytes.
pub fn split_request(body: &[u8]) -> Result<(String, &[u8]), String> {
    if body.len() < 4 {
        return Err("bad request".into());
    }
    let n = u32::from_le_bytes([body[0], body[1], body[2], body[3]]) as usize;
    if body.len() < 4 + n {
        return Err("bad request".into());
    }
    let text = String::from_utf8(body[4..4 + n].to_vec()).map_err(|_| "lyrics are not UTF-8".to_string())?;
    Ok((text, &body[4 + n..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LRC: &str = "[ti:Tone]\n[00:00.10]First line\n[00:00.50]Second line\n";

    fn check(name: &str) {
        let path = format!("{}/testdata/{name}", env!("CARGO_MANIFEST_DIR"));
        let audio = std::fs::read(&path).unwrap();
        assert_eq!(read_lyrics(&audio), None, "{name} starts without lyrics");
        let out = embed_lyrics(&audio, LRC).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(read_lyrics(&out).as_deref(), Some(LRC.trim_end()), "{name}");
        // replacing keeps one copy
        let again = embed_lyrics(&out, "[00:01.00]New").unwrap();
        assert_eq!(read_lyrics(&again).as_deref(), Some("[00:01.00]New"), "{name}");
        // other tags survive
        let mut c = Cursor::new(&again[..]);
        let t = Probe::new(&mut c).guess_file_type().unwrap().read().unwrap();
        let title = t.tags().iter().find_map(|tag| tag.get_string(ItemKey::TrackTitle).map(str::to_string));
        assert_eq!(title.as_deref(), Some("Tone"), "{name} kept its title");
        // audio length roughly unchanged
        assert!(again.len() + 64 >= audio.len(), "{name} shrank");
    }

    #[test] fn mp3() { check("t.mp3"); }
    #[test] fn flac() { check("t.flac"); }
    #[test] fn ogg() { check("t.ogg"); }
    #[test] fn opus() { check("t.opus"); }
    #[test] fn m4a() { check("t.m4a"); }
    #[test] fn wav() { check("t.wav"); }

    #[test]
    fn info_and_in_place_embed() {
        for name in ["t.mp3", "t.flac", "t.ogg", "t.opus", "t.m4a", "t.wav"] {
            let src = format!("{}/testdata/{name}", env!("CARGO_MANIFEST_DIR"));
            let dir = std::env::temp_dir().join(format!("lrcs-test-{}-{name}", std::process::id()));
            std::fs::copy(&src, &dir).unwrap();
            let info = track_info(std::fs::File::open(&dir).unwrap()).unwrap();
            assert_eq!(info.title, "Tone", "{name}");
            if name != "t.opus" { assert_eq!(info.artist, "Tester", "{name}"); } // the opus sample only has a title
            assert!((900..=1100).contains(&info.duration_ms), "{name}: {}", info.duration_ms);
            assert_eq!(info.lyrics, "", "{name}");
            let mut f = std::fs::OpenOptions::new().read(true).write(true).open(&dir).unwrap();
            embed_lyrics_in_file(&mut f, LRC).unwrap_or_else(|e| panic!("{name}: {e}"));
            drop(f);
            let info = track_info(std::fs::File::open(&dir).unwrap()).unwrap();
            assert_eq!(info.lyrics, "synced", "{name}");
            assert_eq!(info.title, "Tone", "{name} kept its title");
            // a second, shorter write must not leave old bytes behind
            let mut f = std::fs::OpenOptions::new().read(true).write(true).open(&dir).unwrap();
            embed_lyrics_in_file(&mut f, "just text").unwrap();
            drop(f);
            let bytes = std::fs::read(&dir).unwrap();
            assert_eq!(read_lyrics(&bytes).as_deref(), Some("just text"), "{name}");
            assert_eq!(track_info(std::fs::File::open(&dir).unwrap()).unwrap().lyrics, "plain", "{name}");
            let _ = std::fs::remove_file(&dir);
        }
    }

    #[test]
    fn rejects_garbage() {
        assert!(embed_lyrics(b"not audio at all", LRC).is_err());
        assert_eq!(read_lyrics(b"nope"), None);
    }

    #[test]
    fn request_framing() {
        let mut b = (3u32).to_le_bytes().to_vec();
        b.extend_from_slice(b"abcXYZ");
        let (t, a) = split_request(&b).unwrap();
        assert_eq!(t, "abc");
        assert_eq!(a, b"XYZ");
        assert!(split_request(&[1, 0]).is_err());
    }
}
