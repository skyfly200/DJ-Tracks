// Run with: node --test code/app/tests/
const test = require('node:test');
const assert = require('node:assert');
const IS = require('../icecast_stream.js');

const memStore = (init = {}) => { const m = { ...init }; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m }; };
const GOOD = { host: 'radio.example.com', port: 8000, mount: '/mix.webm', password: 'secret', bitrate: 128 };

class FakeRecorder {
  static supported = ['audio/webm;codecs=opus'];
  static isTypeSupported(t) { return FakeRecorder.supported.includes(t); }
  static all = [];
  constructor(stream, opts) { this.stream = stream; this.opts = opts; this.state = 'inactive'; FakeRecorder.all.push(this); }
  start(ms) { this.state = 'recording'; this.ms = ms; }
  stop() { this.state = 'inactive'; }
  emit(text) { if (this.ondataavailable) this.ondataavailable({ data: { size: text.length, text } }); }
}

// A fake desk server: records calls, answers with a status the test can change.
function fakeServer() {
  const s = { calls: [], status: { state: 'connecting', message: '', restart: 0, bytes: 0, seconds: 0, target: 'radio.example.com:8000/mix.webm' }, startError: null };
  s.fetch = async (url, opts = {}) => {
    s.calls.push({ url, method: opts.method || 'GET', body: opts.body });
    const reply = (code, body) => ({ ok: code < 400, status: code, json: async () => body });
    if (url === '/api/stream/start') return s.startError ? reply(400, { error: s.startError }) : reply(200, s.status);
    if (url === '/api/stream/stop') return reply(200, { state: 'idle' });
    return reply(200, s.status);
  };
  return s;
}
function harness() {
  FakeRecorder.all = [];
  const srv = fakeServer(), texts = [], timers = [];
  const streamer = IS.createStreamer({
    stream: { id: 'mains' }, MediaRecorder: FakeRecorder, fetch: srv.fetch,
    onStatus: (t, st) => texts.push([t, st]),
    setInterval: fn => { timers.push(fn); return timers.length; }, clearInterval: () => { timers.length = 0; }
  });
  const tick = async () => { for (const fn of [...timers]) await fn(); await new Promise(r => setImmediate(r)); };
  return { srv, texts, streamer, tick, timers };
}
const settle = () => new Promise(r => setImmediate(r));

test('validate rejects missing or bad settings', () => {
  assert.strictEqual(IS.validate(GOOD), '');
  assert.match(IS.validate({ ...GOOD, host: ' ' }), /host/);
  assert.match(IS.validate({ ...GOOD, port: 70000 }), /port/);
  assert.match(IS.validate({ ...GOOD, mount: '' }), /mount/);
  assert.match(IS.validate({ ...GOOD, password: '' }), /password/);
  assert.match(IS.validate({ ...GOOD, bitrate: 2 }), /bitrate/);
});

test('pickMime prefers webm opus and returns empty when nothing works', () => {
  assert.strictEqual(IS.pickMime(FakeRecorder), 'audio/webm;codecs=opus');
  assert.strictEqual(IS.pickMime({ isTypeSupported: () => false }), '');
  assert.strictEqual(IS.pickMime(undefined), '');
});

test('store keeps the password under its own key and fills defaults', () => {
  const st = memStore(), s = IS.createStore(st);
  assert.strictEqual(s.load().mount, '/mix.webm');
  s.save({ ...GOOD, tls: true });
  assert.ok(!st.m[IS.KEYS.settings].includes('secret'));
  assert.strictEqual(st.m[IS.KEYS.password], 'secret');
  assert.deepStrictEqual([s.load().host, s.load().password, s.load().tls], ['radio.example.com', 'secret', true]);
  assert.strictEqual(IS.createStore({ getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } }).load().port, 8000);
});

test('describe gives a readable line for each state', () => {
  assert.match(IS.describe({ state: 'live', target: 'h:1/m', seconds: 75, bytes: 4096 }), /On air: h:1\/m \(01:15, 4 KB sent\)/);
  assert.match(IS.describe({ state: 'error', message: 'bad password' }), /Stream stopped: bad password/);
  assert.strictEqual(IS.describe({ state: 'idle' }), 'Not streaming.');
});

test('start posts the settings, then waits for the server to be live before encoding', async () => {
  const h = harness();
  assert.strictEqual(await h.streamer.start(GOOD), true);
  const startCall = h.srv.calls.find(c => c.url === '/api/stream/start');
  const sent = JSON.parse(startCall.body);
  assert.strictEqual(sent.contentType, 'audio/webm');
  assert.strictEqual(sent.password, 'secret');
  assert.strictEqual(FakeRecorder.all.length, 0, 'no encoder while still connecting');
  h.srv.status = { ...h.srv.status, state: 'live', restart: 1 };
  await h.tick();
  assert.strictEqual(FakeRecorder.all.length, 1);
  const r = FakeRecorder.all[0];
  assert.strictEqual(r.state, 'recording');
  assert.strictEqual(r.opts.audioBitsPerSecond, 128000);
  assert.deepStrictEqual(r.stream, { id: 'mains' });
  assert.match(h.texts.at(-1)[0], /On air/);
});

test('chunks are posted in order and only the first one is marked as the header', async () => {
  const h = harness();
  await h.streamer.start(GOOD);
  h.srv.status = { ...h.srv.status, state: 'live', restart: 1 };
  await h.tick();
  const r = FakeRecorder.all[0];
  r.emit('A'); r.emit('B'); r.emit('C');
  await settle(); await settle(); await settle();
  const data = h.srv.calls.filter(c => c.url.startsWith('/api/stream/data'));
  assert.deepStrictEqual(data.map(c => c.url.slice(-8)), ['header=1', 'header=0', 'header=0']);
  assert.deepStrictEqual(data.map(c => c.body.text), ['A', 'B', 'C']);
});

test('a reconnect (restart bumped) starts a fresh encoder run with a new header', async () => {
  const h = harness();
  await h.streamer.start(GOOD);
  h.srv.status = { ...h.srv.status, state: 'live', restart: 1 };
  await h.tick();
  FakeRecorder.all[0].emit('A'); await settle();
  h.srv.status = { ...h.srv.status, state: 'reconnecting', message: 'Connection lost. Reconnecting.' };
  await h.tick();
  assert.strictEqual(FakeRecorder.all[0].state, 'inactive');
  assert.match(h.texts.at(-1)[0], /Reconnecting/);
  h.srv.status = { ...h.srv.status, state: 'live', restart: 2 };
  await h.tick();
  assert.strictEqual(FakeRecorder.all.length, 2);
  FakeRecorder.all[1].emit('X'); await settle();
  assert.match(h.srv.calls.filter(c => c.url.startsWith('/api/stream/data')).at(-1).url, /header=1/);
});

test('a server error ends the session and shows the reason', async () => {
  const h = harness();
  await h.streamer.start(GOOD);
  h.srv.status = { ...h.srv.status, state: 'live', restart: 1 };
  await h.tick();
  h.srv.status = { ...h.srv.status, state: 'error', message: 'The server rejected the source password.' };
  await h.tick();
  assert.strictEqual(h.streamer.isActive(), false);
  assert.strictEqual(FakeRecorder.all[0].state, 'inactive');
  assert.match(h.texts.at(-1)[0], /rejected the source password/);
});

test('stop halts the encoder and tells the server', async () => {
  const h = harness();
  await h.streamer.start(GOOD);
  h.srv.status = { ...h.srv.status, state: 'live', restart: 1 };
  await h.tick();
  await h.streamer.stop();
  assert.strictEqual(FakeRecorder.all[0].state, 'inactive');
  assert.ok(h.srv.calls.some(c => c.url === '/api/stream/stop'));
  assert.strictEqual(h.streamer.isActive(), false);
  assert.strictEqual(h.texts.at(-1)[0], 'Not streaming.');
});

test('start fails cleanly on bad settings, server refusal or no Opus encoder', async () => {
  let h = harness();
  assert.strictEqual(await h.streamer.start({ ...GOOD, host: '' }), false);
  assert.strictEqual(h.srv.calls.length, 0);
  h = harness(); h.srv.startError = 'Enter the mount point.';
  assert.strictEqual(await h.streamer.start(GOOD), false);
  assert.match(h.texts.at(-1)[0], /Could not start streaming: Enter the mount point/);
  FakeRecorder.supported = [];
  h = harness();
  assert.strictEqual(await h.streamer.start(GOOD), false);
  assert.match(h.texts.at(-1)[0], /cannot encode Opus/);
  FakeRecorder.supported = ['audio/webm;codecs=opus'];
});
