const test = require('node:test');
const assert = require('node:assert');
const LL = require('../lyric_lines.js');

const lines = [[10, 'one'], [14, 'two'], [18, ''], [22, 'three']];

test('indexAt finds the line that is on', () => {
  assert.strictEqual(LL.indexAt(lines, 5), -1);
  assert.strictEqual(LL.indexAt(lines, 10), 0);
  assert.strictEqual(LL.indexAt(lines, 15), 1);
  assert.strictEqual(LL.indexAt(lines, 99), 3);
});

test('around gives the current and the next sung line, skipping gaps', () => {
  assert.deepStrictEqual(LL.around(lines, 5), { index: -1, current: '', next: 'one' });
  assert.deepStrictEqual(LL.around(lines, 15), { index: 1, current: 'two', next: 'three' });
  assert.strictEqual(LL.around(lines, 19).current, '');
  assert.strictEqual(LL.around(lines, 30).next, '');
});

test('no lines (none, unsynced, bad data) shows nothing and does not throw', () => {
  for (const bad of [undefined, null, [], 'text', {}]) {
    assert.strictEqual(LL.indexAt(bad, 5), -1);
    assert.deepStrictEqual(LL.around(bad, 5), { index: -1, current: '', next: '' });
    assert.deepStrictEqual(LL.stripItems(bad, 0, 30, 600), []);
  }
});

test('the strip shows only when zoomed in far enough', () => {
  assert.strictEqual(LL.stripVisible(1, 900, 240), false);      // 3.75 px per second
  assert.strictEqual(LL.stripVisible(10, 900, 240), true);      // 37.5 px per second
  assert.strictEqual(LL.stripVisible(8, 900, 240), true);       // 30 px/s is the edge: exactly 30 counts
  assert.strictEqual(LL.stripVisible(7, 900, 240), false);
  assert.strictEqual(LL.stripVisible(1, 0, 240), false);
  assert.strictEqual(LL.stripVisible(1, 900, 0), false);
});

test('stripItems places labels in pixels and clips each to its own span', () => {
  const items = LL.stripItems(lines, 8, 24, 160);                // 10 px per second
  assert.deepStrictEqual(items.map(i => i.text), ['one', 'two', 'three']);
  assert.strictEqual(items[0].x0, 20);
  assert.strictEqual(items[0].x1, 60);                           // next line starts at 14 s
  assert.strictEqual(items[1].x1, 100);                          // 'two' runs on to the empty line at 18 s
});

test('stripItems includes the line already on at the window start', () => {
  const items = LL.stripItems(lines, 12, 16, 400);
  assert.deepStrictEqual(items.map(i => i.text), ['one', 'two']);
  assert.ok(items[0].x0 < 0);
});
