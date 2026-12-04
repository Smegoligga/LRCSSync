import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTitle, credits, fromFileName, versionOf, baseTitle, titleSim, artistSim, matchSong, isNoArtist, withoutTrackNo, isCensored } from '../ui/js/matcher.js';

test('cleaning titles and credits', () => {
  assert.equal(cleanTitle('Hold On (feat. X) [Explicit] - 2011 Remaster'), 'Hold On');
  assert.equal(cleanTitle('03 - Song (Radio Edit)'), 'Song');
  assert.equal(cleanTitle('(I Can\'t Get No) Satisfaction'), "(I Can't Get No) Satisfaction");
  assert.equal(baseTitle('Heaven - Live at Wembley'), 'Heaven');
  assert.equal(baseTitle('Heaven (Acoustic Version)'), 'Heaven');
  assert.deepEqual(credits('Kanye West feat. Kid Cudi & Jay-Z', 'Song (with Rihanna)'), ['Kanye West feat. Kid Cudi & Jay-Z', 'Kanye West', 'Kid Cudi', 'Jay-Z', 'Rihanna']);
  assert.ok(isNoArtist('Various Artists') && isNoArtist('Unknown Artist') && !isNoArtist('Various Cruelties'));
  assert.equal(withoutTrackNo('05 Want Say'), 'Want Say');
  assert.equal(withoutTrackNo('7'), null);
});

test('file names', () => {
  assert.deepEqual(fromFileName('03. Artist - Title (feat. X).mp3'), { artist: 'Artist', title: 'Title (feat. X)' });
  assert.deepEqual(fromFileName('Artist - Album - 04 Title.flac'), { artist: 'Artist', title: 'Title' });
  assert.deepEqual(fromFileName('08 - Again Fast Leave - 2011 Remaster.mp3'), { title: 'Again Fast Leave - 2011 Remaster' });
  assert.deepEqual(fromFileName('Artist - Song - Live at Wembley.mp3'), { artist: 'Artist', title: 'Song - Live at Wembley' });
  assert.deepEqual(fromFileName('Lorde - Outro - 2008 Remaster.mp3'), { artist: 'Lorde', title: 'Outro - 2008 Remaster' });
});

test('versions and similarity', () => {
  assert.deepEqual([...versionOf('Song (Live) - 2011 Remaster')], ['live']);
  assert.deepEqual([...versionOf('Song (Radio Edit)')], []);
  assert.ok(titleSim('Heaven (Live)', 'Eyes (Live)') < 0.6);
  assert.equal(titleSim("don't stop me now", 'Don’t Stop Me Now'), 1);
  assert.equal(artistSim('Simon and Garfunkel', '', 'Simon & Garfunkel'), 1);
  assert.equal(artistSim('The Weeknd', '', 'Weeknd'), 1);
  assert.ok(artistSim('DJ Tyler Beyoncé', '', 'Lamar & Beyoncé') < 0.8);
  assert.ok(isCensored({ plainLyrics: 'all these n- in here' }) && !isCensored({ plainLyrics: 'a re-do and x-ray' }));
});

const rec = (id, trackName, artistName, duration, o = {}) => ({ id, trackName, artistName, albumName: o.album || 'Album', duration, instrumental: !!o.instrumental,
  plainLyrics: o.instrumental ? null : (o.text || 'some words here\nmore words'), syncedLyrics: o.instrumental || o.plainOnly ? null : `[00:01.00]${o.text || 'some words here'}` });

function fakeApi(records) {
  return {
    async get({ track_name, artist_name, duration }) {
      return records.find(r => r.trackName.toLowerCase() === track_name.toLowerCase() && r.artistName.toLowerCase() === artist_name.toLowerCase() && Math.abs(r.duration - duration) <= 2) || null;
    },
    async search(p) {
      const want = String(p.track_name || p.q || '').toLowerCase().split(/\W+/).filter(Boolean);
      return records.filter(r => want.every(w => `${r.trackName} ${r.artistName}`.toLowerCase().includes(w)));
    },
  };
}

test('picks the right version and refuses the wrong ones', async () => {
  const api = fakeApi([
    rec(1, 'Heaven', 'Band', 200), rec(2, 'Heaven (Live)', 'Band', 260), rec(3, 'Heaven (Karaoke Version)', 'Karaoke Hits', 200, { instrumental: true }),
    rec(4, 'Heaven', 'Other Band', 201), rec(5, 'Heaven (Sped Up)', 'Band', 160),
  ]);
  assert.equal((await matchSong({ title: 'Heaven (feat. X)', artist: 'Band', duration: 200.3 }, api)).record.id, 1);
  assert.equal((await matchSong({ title: 'Heaven (Live)', artist: 'Band', duration: 259 }, api)).record.id, 2);
  assert.equal((await matchSong({ title: 'Heaven (Sped Up)', artist: 'Band', duration: 160.2 }, api)).record.id, 5);
  // a live recording LRCLIB doesn't have: nothing, not the studio lyrics
  assert.equal((await matchSong({ title: 'Heaven (Live)', artist: 'Band', duration: 300 }, api)).record, null);
  // no artist and two songs with this title: not sure
  assert.equal((await matchSong({ title: 'Heaven', artist: 'Various Artists', duration: 200.5 }, api)).record, null);
});

test('censored lyrics get the real words from an uncensored copy', async () => {
  const api = fakeApi([rec(1, 'Song', 'Band', 200, { text: 'I said f*** that' }), rec(2, 'Song', 'Band', 200, { text: 'I said fuck that', plainOnly: true })]);
  const r = await matchSong({ title: 'Song', artist: 'Band', duration: 200 }, api);
  assert.equal(r.record.id, 1);
  assert.equal(r.uncensorFrom.id, 2);
});
