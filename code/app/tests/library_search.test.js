// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const LS = require('../library_search.js');

const tracks = [
  { no: 1, file: 'a/one.mp3', track: 'Night Drive', artist: 'Kavinsky', subgenre: 'Synthwave', family: 'Electronic', key: 'A minor', camelot: '8A', instruments: [{ label: 'Synth' }], kw: ['night'], fields: { album: 'OutRun' } },
  { no: 2, file: 'b/two.mp3', track: 'Dance All Night', artist: 'The Hooks', subgenre: 'Pop Rock', family: 'Rock', key: 'C major', camelot: '8B', kw: ['dance'] },
  { no: 3, file: 'c/three.mp3', track: 'Quiet', artist: 'Someone', subgenre: 'Ambient', family: 'Electronic', kw: ['instrumental'] },
];
const lyrics = { 2: 'we dance all night\nhold on to me', 3: 'really really quiet, hold on' };
const files = (q, ly = lyrics) => LS.search(tracks, ly, q).map(r => r.t.no);

test('matches title, artist, album tag, genre, key, instruments and file name', () => {
  assert.deepStrictEqual(files('kavinsky'), [1]);
  assert.deepStrictEqual(files('outrun'), [1]);
  assert.deepStrictEqual(files('synthwave'), [1]);
  assert.deepStrictEqual(files('synth'), [1]);
  assert.deepStrictEqual(files('8B'), [2]);
  assert.deepStrictEqual(files('two.mp3'.replace('.mp3', '')), [2]);
  assert.deepStrictEqual(files('ambient'), [3]);
});

test('lyric results still work, with a marked snippet', () => {
  const r = LS.search(tracks, lyrics, '"hold on"');
  assert.deepStrictEqual(r.map(x => x.t.no).sort(), [2, 3]);
  assert.match(r[0].snippet, /<mark>hold on<\/mark>/);
});

test('whole words only', () => assert.deepStrictEqual(files('all', { 3: 'really' }), [2]));

test('several words must all appear, each in any field', () => {
  assert.deepStrictEqual(files('hooks dance'), [2]);       // artist + title
  assert.deepStrictEqual(files('hooks quiet'), []);
  assert.deepStrictEqual(files('electronic hold'), [3]);   // family + lyrics
});

test('title hits outrank lyric hits', () => {
  const r = LS.search(tracks, { 3: 'night night night night' }, 'night');
  assert.strictEqual(r.length, 3);
  assert.notStrictEqual(r[0].t.no, 3);
});

test('works with no lyrics loaded and ignores too-short queries', () => {
  assert.deepStrictEqual(files('kavinsky', null), [1]);
  assert.deepStrictEqual(files('a'), []);
  assert.deepStrictEqual(files('   '), []);
});

test('snippet is html-escaped', () => {
  const r = LS.search([{ no: 9, track: 'Tom <b> & Jerry', artist: 'x' }], null, 'jerry');
  assert.ok(!r[0].snippet.includes('<b>'));
});
