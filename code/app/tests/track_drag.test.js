// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const TD = require('../track_drag.js');

const fakeDT = () => { const d = { store: {}, effectAllowed: '', setData(k, v) { this.store[k] = v; }, getData(k) { return this.store[k] || ''; }, get types() { return Object.keys(this.store); } }; return d; };

test('library row sets the file path as text/plain', () => {
  const dt = fakeDT();
  assert.strictEqual(TD.setPayload(dt, { file: 'a/b.mp3' }), true);
  assert.strictEqual(dt.getData('text/plain'), 'a/b.mp3');
  assert.strictEqual(dt.effectAllowed, 'copy');
});
test('Next-track suggestion ({t}) uses the wrapped track', () => {
  const dt = fakeDT();
  TD.setPayload(dt, { t: { file: 'x.mp3' }, s: {} });
  assert.strictEqual(TD.fileFrom(dt), 'x.mp3');
});
test('rows without a file drag nothing', () => {
  const dt = fakeDT();
  assert.strictEqual(TD.setPayload(dt, {}), false);
  assert.strictEqual(TD.setPayload(dt, null), false);
  assert.strictEqual(TD.canDrop(dt), false);
});
test('canDrop sees the payload', () => {
  const dt = fakeDT(); TD.setPayload(dt, { file: 'q.mp3' });
  assert.strictEqual(TD.canDrop(dt), true);
});
test('dashboard marks the Next track, similar, lyric lists draggable', () => {
  const html = fs.readFileSync(path.join(__dirname, '../music_dashboard.html'), 'utf8');
  for (const key of ['in nextSuggestions', 'x in similarOf(selected)', 'x in lyricNeighbours', 'm in lyricMatches']) {
    const lines = html.split('\n'); const at = lines.findIndex(l => l.includes(key));
    const line = lines.slice(at, at + 2).join(' ');
    assert.ok(line && line.includes('draggable="true"') && line.includes('@dragstart'), key + ' row is draggable');
  }
});
