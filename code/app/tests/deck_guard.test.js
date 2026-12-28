// Run with: node --test code/app/tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const DG = require('../deck_guard.js');

const deck = (paused, extra) => Object.assign({ audio: { paused } }, extra);

test('a playing deck is on air, a stopped deck is not', () => {
  assert.equal(DG.onAir(deck(false)), true);
  assert.equal(DG.onAir(deck(true)), false);
});

test('a playing deck held by the scratch wheel stays on air', () => {
  assert.equal(DG.onAir(deck(true, { scratching: true, scratchWasPlaying: true })), true);
  assert.equal(DG.onAir(deck(true, { scratching: true, scratchWasPlaying: false })), false);
  assert.equal(DG.onAir(deck(true, { scratching: false, scratchWasPlaying: true })), false);
});

test('freeDeck takes the first stopped deck and returns null when all are on air', () => {
  const a = deck(false), b = deck(true), c = deck(true);
  assert.equal(DG.freeDeck([a, b, c]), b);
  assert.equal(DG.freeDeck([a, deck(false)]), null);
});

test('both pages load deck_guard.js before the desk engine', () => {
  for (const page of ['dj_desk.html', 'music_dashboard.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', page), 'utf8');
    const guard = html.indexOf('src="deck_guard.js"'), engine = html.indexOf('src="dj_engine.js"');
    assert.ok(guard >= 0 && guard < engine, page);
  }
});
