// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const R = require('../code/app/rekordbox.js');

const FIX = path.join(__dirname, 'fixtures', 'rekordbox');
const read = p => fs.readFileSync(path.join(FIX, p));

test('export.pdb: tracks with artist, key, bpm, paths', () => {
  const db = R.parsePdb(read('usb/PIONEER/rekordbox/export.pdb'));
  assert.equal(db.source, 'pdb');
  assert.equal(db.tracks.length, 6);
  const demo = db.tracks.find(t => t.title === 'Demo Track 1');
  assert.equal(demo.id, '1');
  assert.equal(demo.artist, 'Loopmasters');
  assert.equal(demo.key, 'Fm');
  assert.equal(demo.bpm, 128);
  assert.equal(demo.duration, 172);
  assert.equal(demo.path, '/Contents/Loopmasters/UnknownAlbum/Demo Track 1.mp3');
  assert.equal(demo.fileName, 'Demo Track 1.mp3');
  assert.equal(demo.analyzePath, '/PIONEER/USBANLZ/P016/0000875E/ANLZ0000.DAT');
  assert.deepEqual(db.tracks.map(t => t.title).sort(), ['Demo Track 1', 'Demo Track 2', 'HORN', 'NOISE', 'SINEWAVE', 'SIREN']);
});

test('export.pdb: playlist tree with folders', () => {
  const db = R.parsePdb(read('usb/PIONEER/rekordbox/export.pdb'));
  const flat = R.flattenPlaylists(db.playlists);
  assert.deepEqual(flat.map(p => p.path).sort(), ['Folder / Sub Playlist', 'Playlist 1']);
  flat.forEach(p => assert.deepEqual(p.trackIds, ['1', '2']));
});

test('export.pdb: rejects other files', () => {
  assert.throws(() => R.parsePdb(new Uint8Array(10)));
  assert.throws(() => R.parsePdb(read('rekordbox5.xml')));
});

test('ANLZ .DAT: path, beat grid, preview waveform', () => {
  const a = R.parseAnlz(read('usb/PIONEER/USBANLZ/P016/0000875E/ANLZ0000.DAT'));
  assert.equal(a.path, '/Contents/Loopmasters/UnknownAlbum/Demo Track 1.mp3');
  assert.equal(a.beatGrid.length, 368);
  assert.deepEqual(a.beatGrid[0], { beat: 1, bpm: 128, time: 0.025 });
  assert.deepEqual(a.beatGrid.slice(0, 8).map(b => b.beat), [1, 2, 3, 4, 1, 2, 3, 4]);
  // 128 BPM: one beat every 468.75 ms
  assert.ok(Math.abs(a.beatGrid[100].time - (0.025 + 100 * 60 / 128)) < 0.002);
  assert.equal(a.preview.length, 400);
  assert.ok(a.preview.every(v => v >= 0 && v <= 1));
});

test('ANLZ .EXT: detail waveforms and masked phrase analysis', () => {
  const dat = R.parseAnlz(read('usb/PIONEER/USBANLZ/P053/0001D21F/ANLZ0000.DAT'));
  const ext = R.parseAnlz(read('usb/PIONEER/USBANLZ/P053/0001D21F/ANLZ0000.EXT'));
  assert.equal(ext.detail.perSecond, 150);
  assert.equal(ext.detail.peaks.length, 19208);
  assert.equal(ext.colorDetail.peaks.length, 19208);
  const m = R.mergeAnlz(dat, ext);
  assert.equal(m.mood, 'mid');
  assert.equal(m.endBeat, 257);
  assert.deepEqual(m.phrases.map(p => p.label),
    ['Intro', 'Verse 1', 'Verse 2', 'Verse 2', 'Verse 3', 'Bridge', 'Bridge', 'Verse 4', 'Verse 5', 'Verse 4', 'Outro']);
  // phrases start on beats, so they get times from the grid
  assert.equal(m.phrases[1].beat, 33);
  assert.equal(m.phrases[1].time, m.beatGrid[32].time);
  assert.ok(m.phrases.every((p, i) => i === 0 || p.beat > m.phrases[i - 1].beat));
});

test('ANLZ: rejects other files', () => {
  assert.throws(() => R.parseAnlz(read('usb/PIONEER/rekordbox/export.pdb')));
});

// The fixtures have no cues set, so build PCOB / PCO2 sections by the published layout (crate-digger rekordbox_anlz.ksy).
function anlz(sections) {
  const body = Buffer.concat(sections);
  const head = Buffer.alloc(28); head.write('PMAI', 0); head.writeUInt32BE(28, 4); head.writeUInt32BE(28 + body.length, 8);
  return Buffer.concat([head, body]);
}
function section(tag, lenHeader, body) {
  const h = Buffer.alloc(12); h.write(tag, 0); h.writeUInt32BE(lenHeader, 4); h.writeUInt32BE(12 + body.length, 8);
  return Buffer.concat([h, body]);
}
function pcpt(hot, type, ms, loopMs) {
  const e = Buffer.alloc(56); e.write('PCPT', 0); e.writeUInt32BE(28, 4); e.writeUInt32BE(56, 8);
  e.writeUInt32BE(hot, 12); e.writeUInt32BE(4, 16); e.writeUInt32BE(0x10000, 20); e.writeUInt16BE(0xffff, 24); e.writeUInt16BE(0xffff, 26);
  e[28] = type; e.writeUInt16BE(1000, 30); e.writeUInt32BE(ms, 32); e.writeUInt32BE(loopMs == null ? 0xffffffff : loopMs, 36);
  return e;
}
function pcob(listType, entries) {
  const h = Buffer.alloc(12); h.writeUInt32BE(listType, 0); h.writeUInt16BE(entries.length, 6); h.writeUInt32BE(0xffffffff, 8);
  return section('PCOB', 24, Buffer.concat([h, ...entries]));
}
function pcp2(hot, type, ms, loopMs, colorId, comment, rgb) {
  const text = Buffer.from(comment ? comment + '\0' : '', 'utf16le').swap16();
  const e = Buffer.alloc(44 + text.length + 4 + 8);
  e.write('PCP2', 0); e.writeUInt32BE(16, 4); e.writeUInt32BE(e.length, 8);
  e.writeUInt32BE(hot, 12); e[16] = type; e.writeUInt16BE(1000, 18); e.writeUInt32BE(ms, 20);
  e.writeUInt32BE(loopMs == null ? 0xffffffff : loopMs, 24); e[28] = colorId;
  e.writeUInt32BE(text.length, 40); text.copy(e, 44);
  const c = 44 + text.length; e[c] = 0x22; e[c + 1] = rgb[0]; e[c + 2] = rgb[1]; e[c + 3] = rgb[2];
  return e;
}

test('ANLZ: PCOB hot and memory cues', () => {
  const buf = anlz([pcob(1, [pcpt(1, 1, 1500), pcpt(3, 2, 30000, 31875)]), pcob(0, [pcpt(0, 1, 64000)])]);
  const a = R.parseAnlz(buf);
  assert.deepEqual(a.cues.map(c => [c.kind, c.hotCue, c.type, c.start, c.end]),
    [['hot', 1, 'cue', 1.5, null], ['hot', 3, 'loop', 30, 31.875], ['memory', 0, 'cue', 64, null]]);
});

test('ANLZ: PCO2 cues carry names and colours and win over PCOB', () => {
  const h = Buffer.alloc(8); h.writeUInt32BE(1, 0); h.writeUInt16BE(2, 4);
  const ext = section('PCO2', 20, Buffer.concat([h, pcp2(1, 1, 1500, null, 0x2a, 'Drop', [0xff, 0x37, 0x6f]), pcp2(2, 2, 8000, 9000, 0, '', [0, 0, 0])]));
  const buf = anlz([pcob(1, [pcpt(1, 1, 1500)]), ext]);
  const a = R.parseAnlz(buf);
  assert.equal(a.cues.length, 2);
  assert.deepEqual(a.cues[0], { hotCue: 1, kind: 'hot', type: 'cue', start: 1.5, end: null, name: 'Drop', color: '#ff376f' });
  assert.equal(a.cues[1].type, 'loop');
  assert.equal(a.cues[1].end, 9);
});

test('XML: collection, tempo, memory cues, playlists', () => {
  const x = R.parseXml(read('rekordbox5.xml').toString('utf8'));
  assert.equal(x.product.version, '5.8.6');
  assert.equal(x.tracks.length, 6);
  const t = x.tracks.find(t => t.id === '5');
  assert.equal(t.title, 'Demo Track 1');
  assert.equal(t.path, 'C:/Music/PioneerDJ/Demo Tracks/Demo Track 1.mp3');
  assert.equal(t.fileName, 'Demo Track 1.mp3');
  assert.equal(t.bpm, 128);
  assert.deepEqual(t.cues.map(c => [c.kind, c.start]), [['memory', 0.025], ['memory', 15.025], ['memory', 30.025], ['memory', 45.025]]);
  // the XML stores one tempo marker; it is expanded to every beat up to the end of the track (172 s)
  assert.equal(t.beatGrid[0].time, 0.025);
  assert.ok(Math.abs(t.beatGrid.length - Math.ceil((172 - 0.025) * 128 / 60)) <= 1);
  assert.deepEqual(R.flattenPlaylists(x.playlists).map(p => [p.path, p.trackIds]),
    [['Folder / Sub Playlist', ['5', '6']], ['Playlist1', ['5', '6']]]);
});

test('XML: hot cues with colours, loops, tempo changes, location-keyed playlists, entities', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0"><PRODUCT Name="rekordbox" Version="6.7.4" Company="AlphaTheta"/>
<COLLECTION Entries="1">
 <TRACK TrackID="42" Name="Rock &amp; Roll &#233;" Artist="A" AverageBpm="124.00" TotalTime="10" Tonality="Am" Rating="255"
        Location="file://localhost/D:/M%C3%BAsica/rock.mp3">
  <TEMPO Inizio="0.000" Bpm="120.00" Metro="4/4" Battito="1"/>
  <TEMPO Inizio="4.000" Bpm="60.00" Metro="4/4" Battito="1"/>
  <POSITION_MARK Name="Drop" Type="0" Start="2.5" Num="0" Red="40" Green="226" Blue="20"/>
  <POSITION_MARK Name="" Type="4" Start="4" End="6" Num="1"/>
 </TRACK>
</COLLECTION>
<PLAYLISTS><NODE Type="0" Name="ROOT" Count="1">
  <NODE Name="By path" Type="1" KeyType="1" Entries="1"><TRACK Key="file://localhost/D:/M%C3%BAsica/rock.mp3"/></NODE>
</NODE></PLAYLISTS></DJ_PLAYLISTS>`;
  const x = R.parseXml(xml);
  const t = x.tracks[0];
  assert.equal(t.title, 'Rock & Roll é');
  assert.equal(t.path, 'D:/Música/rock.mp3');
  assert.equal(t.rating, 5);
  assert.deepEqual(t.cues[0], { hotCue: 1, kind: 'hot', type: 'cue', start: 2.5, end: null, name: 'Drop', color: '#28e214' });
  assert.equal(t.cues[1].type, 'loop');
  assert.equal(t.cues[1].hotCue, 2);
  // 120 BPM for 4 s (8 beats) then 60 BPM for 6 s (6 beats)
  assert.equal(t.beatGrid.length, 14);
  assert.equal(t.beatGrid[8].time, 4);
  assert.equal(t.beatGrid[9].time, 5);
  assert.deepEqual(R.flattenPlaylists(x.playlists)[0].trackIds, ['42']);
});

test('toDeskTrack: the shape the DJ desk expects', () => {
  const db = R.parsePdb(read('usb/PIONEER/rekordbox/export.pdb'));
  const t = db.tracks.find(t => t.id === '1');
  t.anlz = R.mergeAnlz(R.parseAnlz(read('usb/PIONEER/USBANLZ/P016/0000875E/ANLZ0000.DAT')),
    R.parseAnlz(read('usb/PIONEER/USBANLZ/P016/0000875E/ANLZ0000.EXT')));
  const d = R.toDeskTrack(t, { file: 'rekordbox:x', url: 'blob:y' });
  assert.equal(d.file, 'rekordbox:x');
  assert.equal(d.url, 'blob:y');
  assert.equal(d.track, 'Demo Track 1');
  assert.equal(d.camelot, '4A');
  assert.deepEqual(d.compatible, ['4A', '4B', '5A', '3A']);
  assert.equal(d.beats.length, 368);
  assert.equal(d.wave.peaks.length, 4000);
  assert.ok(d.phrases.length > 0);
});

test('camelotOf', () => {
  assert.equal(R.camelotOf('Am'), '8A');
  assert.equal(R.camelotOf('C'), '8B');
  assert.equal(R.camelotOf('F#m'), '11A');
  assert.equal(R.camelotOf('12B'), '12B');
  assert.equal(R.camelotOf(''), null);
});
