// Run with: node --test code/app/tests/
const test = require('node:test');
const assert = require('node:assert');
const R = require('../recorder.js');

test('fileName uses local time and a .webm extension', () => {
  assert.strictEqual(R.fileName(new Date(2026, 11, 3, 21, 5, 9)), 'show-2026-12-03_21-05-09.webm');
  assert.strictEqual(R.fileName(new Date(2027, 0, 1, 0, 0, 0)), 'show-2027-01-01_00-00-00.webm');
});

test('formatElapsed counts minutes, then hours', () => {
  assert.strictEqual(R.formatElapsed(0), '0:00');
  assert.strictEqual(R.formatElapsed(7999), '0:07');
  assert.strictEqual(R.formatElapsed(723000), '12:03');
  assert.strictEqual(R.formatElapsed(3723000), '1:02:03');
  assert.strictEqual(R.formatElapsed(-5), '0:00');
  assert.strictEqual(R.formatElapsed(NaN), '0:00');
});

test('pickMime prefers webm/opus and gives up when nothing is supported', () => {
  const only = list => ({ isTypeSupported: m => list.includes(m) });
  assert.strictEqual(R.pickMime(only(['audio/webm;codecs=opus', 'audio/webm'])), 'audio/webm;codecs=opus');
  assert.strictEqual(R.pickMime(only(['audio/webm'])), 'audio/webm');
  assert.strictEqual(R.pickMime(only(['audio/mp4'])), '');
  assert.strictEqual(R.pickMime(null), '');
});

// A MediaRecorder stand-in that emits one chunk per call to tick() and a final one on stop().
function fakeMR() {
  class FakeMR {
    static isTypeSupported() { return true; }
    constructor(stream, opts) { this.stream = stream; this.opts = opts; FakeMR.last = this; }
    start(ms) { this.ms = ms; }
    tick(text) { this.ondataavailable({ data: { size: text.length, text } }); }
    stop() { this.tick('last'); setImmediate(() => this.onstop()); }
  }
  return FakeMR;
}

function setup(over = {}) {
  const log = [], states = [];
  let t = 1000;
  const MR = fakeMR();
  const rec = R.createRecorder(Object.assign({
    MediaRecorder: MR,
    getStream: () => { log.push('tap'); return { id: 'stream' }; },
    releaseStream: () => log.push('release'),
    api: {
      start: async name => { log.push('start ' + name); return { id: 'r1', name, path: '/rec/' + name }; },
      chunk: async (id, b) => { log.push('chunk ' + id + ' ' + b.text); },
      stop: async id => { log.push('stop ' + id); return { path: '/rec/final.webm', bytes: 42 }; }
    },
    now: () => t, onChange: s => states.push(s.status)
  }, over));
  return { rec, log, states, MR, advance: ms => { t += ms; } };
}

test('start, record, stop: chunks go up in order and the file is finished', async () => {
  const { rec, log, states, MR, advance } = setup();
  assert.strictEqual(rec.state().status, 'idle');
  assert.strictEqual(await rec.start(), true);
  assert.strictEqual(rec.state().status, 'recording');
  assert.strictEqual(MR.last.opts.mimeType, 'audio/webm;codecs=opus');
  assert.strictEqual(MR.last.ms, R.CHUNK_MS);
  MR.last.tick('a'); MR.last.tick('b');
  advance(65000);
  assert.strictEqual(rec.elapsed(), 65000);
  const done = await rec.stop();
  assert.deepStrictEqual(log.slice(1), ['tap', 'chunk r1 a', 'chunk r1 b', 'chunk r1 last', 'stop r1', 'release'].map(x => x));
  assert.match(log[0], /^start show-\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.webm$/);
  assert.strictEqual(done.path, '/rec/final.webm');
  assert.strictEqual(done.bytes, 42);
  assert.strictEqual(done.durationMs, 65000);
  assert.strictEqual(done.complete, true);
  assert.strictEqual(rec.state().status, 'idle');
  assert.strictEqual(rec.elapsed(), 0);
  assert.deepStrictEqual(states, ['starting', 'recording', 'stopping', 'idle']);
});

test('a second start while recording does nothing, and stop while idle returns null', async () => {
  const { rec, MR } = setup();
  assert.strictEqual(await rec.stop(), null);
  await rec.start();
  const first = MR.last;
  assert.strictEqual(await rec.start(), false);
  assert.strictEqual(MR.last, first);
  await rec.stop();
});

test('no supported format: stays idle with a message and never contacts the server', async () => {
  const MR = fakeMR(); MR.isTypeSupported = () => false;
  const { rec, log } = setup({ MediaRecorder: MR });
  assert.strictEqual(await rec.start(), false);
  assert.strictEqual(rec.state().status, 'idle');
  assert.match(rec.state().error, /cannot record/);
  assert.deepStrictEqual(log, []);
});

test('a server error on start leaves the tap unconnected and reports it', async () => {
  const { rec, log } = setup({ api: { start: async () => { throw new Error('disk full'); } } });
  assert.strictEqual(await rec.start(), false);
  assert.strictEqual(rec.state().status, 'idle');
  assert.match(rec.state().error, /disk full/);
  assert.ok(!log.includes('tap'));
});

test('a chunk that keeps failing is retried, then flagged as incomplete without stopping the show', async () => {
  let calls = 0;
  const { rec, MR } = setup({
    api: {
      start: async name => ({ id: 'r1', name, path: '/rec/' + name }),
      chunk: async (id, b) => { if (b.text === 'bad') { calls++; throw new Error('offline'); } },
      stop: async () => ({ path: '/rec/x.webm', bytes: 1 })
    }
  });
  await rec.start();
  MR.last.tick('bad'); MR.last.tick('ok');
  assert.strictEqual(rec.state().status, 'recording');
  const done = await rec.stop();
  assert.strictEqual(calls, 3);
  assert.strictEqual(done.complete, false);
  assert.match(rec.state().error, /could not be saved/);
});
