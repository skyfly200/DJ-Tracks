// Unit tests for the DJ Desk keyboard shortcut map. Run: node --test code/app/tests/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const K = require('../dj_keys.js');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const memStorage = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; };
const ev = (code, o) => Object.assign({ code, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false, target: { tagName: 'BODY' }, preventDefault() { this.prevented = true; } }, o);

function rig(opts) {
  opts = opts || {};
  const calls = [];
  const vals = { 'mixer.crossfader': 0.5, 'mixer.master': 0 };
  const C = {
    press: id => calls.push('press ' + id), release: id => calls.push('release ' + id),
    get: id => vals[id], set: (id, v) => { vals[id] = v; calls.push('set ' + id + ' ' + v.toFixed(1)); },
    getMappings: () => opts.mappings || [], learnState: () => ({ target: opts.learning || null }),
  };
  const clicked = [];
  const root = { querySelector: sel => (opts.hidden && sel === '#deckC' ? { getClientRects: () => [] } : { click: () => clicked.push(sel), sel }), querySelectorAll: () => [] };
  const keys = K.create({ controls: C, root, storage: memStorage(), document: null });
  return { keys, calls, clicked, vals };
}

test('no two actions share a default key', () => {
  assert.deepStrictEqual(K.clashes(K.defaults(), {}), []);
});

test('binding ids are unique and every combo is well formed', () => {
  const d = K.defaults();
  assert.strictEqual(new Set(d.map(b => b.id)).size, d.length);
  d.forEach(b => assert.match(b.combo, /^(Shift\+)?(Key[A-Z]|Digit\d|[A-Z][A-Za-z]+)$/));
});

test('defaults avoid keys the browser, Electron or page navigation use', () => {
  K.defaults().forEach(b => {
    assert.ok(!K.isReserved(b.combo), b.id + ' uses reserved ' + b.combo);
    assert.ok(!/Ctrl|Alt|Meta|Control/.test(b.combo), b.id + ' uses a modifier other than Shift');
  });
  ['Escape', 'Tab', 'Space', 'Enter', 'F5', 'F11', 'F12', 'ArrowLeft', 'Shift+Tab', 'ShiftLeft'].forEach(c => assert.ok(K.isReserved(c), c));
});

test('every deck gets the same actions, with the same key position', () => {
  const d = K.defaults();
  const actions = deck => d.filter(b => b.deck === deck).map(b => b.action);
  K.DECKS.slice(1).forEach(x => assert.deepStrictEqual(actions(x), actions('a')));
  K.DECK_ACTIONS.forEach(a => {
    K.DECKS.forEach((deck, i) => {
      const b = d.find(x => x.id === 'deck.' + deck + '.' + a.key);
      assert.strictEqual(b.combo, (a.shift ? 'Shift+' : '') + a.keys[i]);
    });
  });
});

test('shortcuts point at real controls and real buttons in the desk', () => {
  const engine = read('dj_engine.js'), markup = read('dj_desk_markup.html');
  K.defaults().forEach(b => {
    const ctl = b.control && b.control.replace(/^deck\.[abcd]\./, '');
    if (ctl) {
      const hot = ctl.match(/^hotcue\.(\d)$/);
      if (hot) assert.ok(engine.includes("'hotcue.' + n"), b.id);
      else assert.ok(engine.includes("'" + ctl + "'") || engine.includes("id: P + '" + ctl + "'") || engine.includes("'" + ctl.split('.')[0] + "'"), b.id + ' control missing');
    }
    if (b.step) assert.ok(engine.includes("'" + b.step.control + "'"), b.id);
    if (b.control && /^mixer\./.test(b.control)) assert.ok(engine.includes("'" + b.control + "'"), b.id);
    const sel = b.click || b.el;
    const act = sel && sel.match(/data-(act|role|for)=(\w+)/);
    if (act) assert.ok(markup.includes('data-' + act[1] + '="' + act[2] + '"'), b.id + ' button missing: ' + sel);
  });
});

test('labels read well', () => {
  assert.strictEqual(K.comboLabel('KeyQ'), 'Q');
  assert.strictEqual(K.comboLabel('Digit1'), '1');
  assert.strictEqual(K.comboLabel('Shift+Digit1'), 'Shift+1');
  assert.strictEqual(K.comboLabel('Comma'), ',');
  assert.strictEqual(K.comboLabel('Shift+Slash'), 'Shift+/');
  assert.strictEqual(K.comboLabel(null), 'None');
});

test('rebind refuses clashes and reserved keys, and drops overrides that equal the default', () => {
  const b = K.defaults();
  assert.strictEqual(K.rebind(b, {}, 'deck.a.play', 'KeyQ').ok, false);        // deck A cue
  assert.strictEqual(K.rebind(b, {}, 'deck.a.play', 'Space').ok, false);
  assert.strictEqual(K.rebind(b, {}, 'nope', 'KeyL').ok, false);
  const r = K.rebind(b, {}, 'deck.a.play', 'KeyL');
  assert.deepStrictEqual(r.overrides, { 'deck.a.play': 'KeyL' });
  assert.deepStrictEqual(K.clashes(b, r.overrides), []);
  assert.strictEqual(K.rebind(b, r.overrides, 'deck.b.play', 'KeyL').ok, false);   // now taken
  assert.strictEqual(K.rebind(b, r.overrides, 'deck.b.play', 'Digit1').ok, true);  // A's old key is free
  assert.deepStrictEqual(K.rebind(b, r.overrides, 'deck.a.play', 'Digit1').overrides, {});
  assert.deepStrictEqual(K.rebind(b, {}, 'deck.a.play', null).overrides, { 'deck.a.play': null });
});

test('settings persist, and bad stored data falls back to defaults', () => {
  const st = memStorage();
  K.saveState(st, { on: false, overrides: { 'deck.a.play': 'KeyL', 'deck.b.play': 'Space' } });
  const s = K.loadState(st);
  assert.strictEqual(s.on, false);
  assert.deepStrictEqual(s.overrides, { 'deck.a.play': 'KeyL' });
  st.setItem(K.STORAGE_KEY, '{nonsense');
  assert.deepStrictEqual(K.loadState(st), { on: true, overrides: {} });
});

test('a key press drives the control, and release goes to the same control', () => {
  const { keys, calls } = rig();
  const e = ev('KeyQ');
  assert.strictEqual(keys.onKeyDown(e), true);
  assert.ok(e.prevented);
  keys.onKeyUp(ev('KeyQ'));
  assert.deepStrictEqual(calls, ['press deck.a.cue'.replace('cue', 'cuePoint'), 'release deck.a.cuePoint']);
});

test('shift layer is separate from the plain layer', () => {
  const { keys, calls, clicked } = rig();
  keys.onKeyDown(ev('Digit2', { shiftKey: true }));
  keys.onKeyDown(ev('Digit2'));
  keys.onKeyDown(ev('KeyS', { shiftKey: true }));
  assert.deepStrictEqual(calls, ['press deck.b.autoSync', 'press deck.b.play']);
  assert.deepStrictEqual(clicked, ['#deckB [data-act=master]']);
});

test('modifiers, typing, repeat, learn mode and user mappings leave keys alone', () => {
  let r = rig();
  assert.strictEqual(r.keys.onKeyDown(ev('KeyQ', { ctrlKey: true })), false);
  assert.strictEqual(r.keys.onKeyDown(ev('KeyQ', { metaKey: true })), false);
  assert.strictEqual(r.keys.onKeyDown(ev('KeyQ', { altKey: true })), false);
  assert.strictEqual(r.keys.onKeyDown(ev('KeyQ', { target: { tagName: 'INPUT' } })), false);
  assert.strictEqual(r.keys.onKeyDown(ev('KeyL')), false);       // unbound
  assert.deepStrictEqual(r.calls, []);
  r.keys.onKeyDown(ev('KeyQ'));
  r.keys.onKeyDown(ev('KeyQ', { repeat: true }));
  assert.strictEqual(r.calls.length, 1);
  r = rig({ learning: 'deck.a.play' });
  assert.strictEqual(r.keys.onKeyDown(ev('Digit1')), false);
  r = rig({ mappings: [{ key: 'key:Digit1' }] });
  assert.strictEqual(r.keys.onKeyDown(ev('Digit1')), false);
  assert.strictEqual(r.keys.onKeyDown(ev('Digit1', { shiftKey: true })), false);
});

test('hidden decks (2-deck mode) ignore their keys', () => {
  const { keys, calls } = rig({ hidden: true });
  assert.strictEqual(keys.onKeyDown(ev('Digit3')), false);
  assert.strictEqual(keys.onKeyDown(ev('Digit1')), true);
  assert.deepStrictEqual(calls, ['press deck.a.play']);
});

test('switching shortcuts off stops them, remapping moves them', () => {
  const { keys, calls } = rig();
  keys.rebind('deck.a.play', 'KeyL');
  assert.strictEqual(keys.onKeyDown(ev('Digit1')), false);
  assert.strictEqual(keys.onKeyDown(ev('KeyL')), true);
  keys.setOn(false);
  assert.strictEqual(keys.onKeyDown(ev('KeyL')), false);
  keys.reset();
  assert.strictEqual(keys.onKeyDown(ev('Digit1')), true);
  assert.deepStrictEqual(calls, ['press deck.a.play', 'release deck.a.play', 'press deck.a.play']);   // turning off lets go of held keys
});

test('mixer steps move the crossfader and master volume, and may repeat', () => {
  const { keys, calls, vals } = rig();
  keys.onKeyDown(ev('BracketLeft'));
  keys.onKeyDown(ev('BracketLeft', { repeat: true }));
  keys.onKeyDown(ev('Equal'));
  keys.onKeyDown(ev('Backslash'));
  assert.strictEqual(vals['mixer.crossfader'].toFixed(1), '0.3');
  assert.strictEqual(vals['mixer.master'], 1);
  assert.deepStrictEqual(calls.slice(-1), ['press mixer.crossfader']);
});
