// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStemQueue, summary } = require('../code/app/stem_queue.js');

// fake server: files[name] = {status, ...}; a POST moves none -> running, then each GET advances running by `ticks`
function fakeServer(files, { ticks = 1 } = {}) {
  const calls = [];
  const left = {};
  for (const k in files) if (files[k].status === 'running') left[k] = ticks;
  const f = async (u, o = {}) => {
    const file = decodeURIComponent(u.split('file=')[1]);
    const method = o.method || 'GET';
    calls.push(method + ' ' + file);
    const st = files[file];
    if (!st) return { ok: false, status: 404, json: async () => ({}) };
    if (method === 'POST' && st.status === 'none') { st.status = 'running'; left[file] = ticks; }
    else if (method === 'GET' && st.status === 'running') {
      if (st.fails) { st.status = 'none'; }
      else if (--left[file] < 0) st.status = 'ready';
    }
    return { ok: true, status: 200, json: async () => ({ ...st }) };
  };
  return { fetch: f, calls };
}
const noSleep = () => Promise.resolve();

test('skips tracks that already have stems and separates the rest one at a time', async () => {
  const files = { 'a.mp3': { status: 'ready' }, 'b.mp3': { status: 'none' }, 'c.mp3': { status: 'none' } };
  const srv = fakeServer(files);
  const q = createStemQueue({ fetch: srv.fetch, sleep: noSleep });
  const s = await q.start(['a.mp3', 'b.mp3', 'c.mp3']);
  assert.deepEqual(s.skipped, ['a.mp3']);
  assert.deepEqual(s.done, ['b.mp3', 'c.mp3']);
  assert.equal(s.running, false);
  assert.equal(s.index, 3);
  assert.equal(srv.calls.filter(c => c.startsWith('POST')).length, 2);
  assert.ok(!srv.calls.includes('POST a.mp3'));
  // c is only started after b finished
  assert.ok(srv.calls.indexOf('POST c.mp3') > srv.calls.lastIndexOf('GET b.mp3') - 1);
  assert.match(summary(s), /2 separated, 1 already had stems/);
});

test('duplicates in the playlist are only processed once', async () => {
  const files = { 'a.mp3': { status: 'none' } };
  const srv = fakeServer(files);
  const s = await createStemQueue({ fetch: srv.fetch, sleep: noSleep }).start(['a.mp3', 'a.mp3']);
  assert.equal(s.total, 1);
  assert.deepEqual(s.done, ['a.mp3']);
});

test('a track already running (started from a deck) is waited for, not started twice', async () => {
  const files = { 'a.mp3': { status: 'running' } };
  const srv = fakeServer(files, { ticks: 1 });
  const q = createStemQueue({ fetch: srv.fetch, sleep: noSleep });
  const s = await q.start(['a.mp3']);
  assert.equal(srv.calls.filter(c => c.startsWith('POST')).length, 0);
  assert.equal(s.done.length + s.failed.length, 1);
});

test('a separation that stops without output is reported as failed and the queue carries on', async () => {
  const files = { 'bad.mp3': { status: 'none', fails: true }, 'ok.mp3': { status: 'none' } };
  const srv = fakeServer(files);
  const s = await createStemQueue({ fetch: srv.fetch, sleep: noSleep }).start(['bad.mp3', 'ok.mp3']);
  assert.deepEqual(s.failed, ['bad.mp3']);
  assert.deepEqual(s.done, ['ok.mp3']);
  assert.match(summary(s), /1 failed/);
});

test('server unreachable stops the queue with a message instead of failing every track', async () => {
  const q = createStemQueue({ fetch: async () => { throw new Error('down'); }, sleep: noSleep });
  const s = await q.start(['a.mp3', 'b.mp3']);
  assert.match(s.error, /local server/);
  assert.equal(s.failed.length, 0);
  assert.equal(s.running, false);
});

test('cancel stops before the next track and reports progress through onChange', async () => {
  const files = { 'a.mp3': { status: 'none' }, 'b.mp3': { status: 'none' } };
  const srv = fakeServer(files, { ticks: 2 });
  const seen = [];
  let q;
  q = createStemQueue({ fetch: srv.fetch, sleep: noSleep, onChange: st => { seen.push(st.current); if (st.current === 'a.mp3' && st.currentText) q.cancel(); } });
  const s = await q.start(['a.mp3', 'b.mp3']);
  assert.equal(s.cancelled, true);
  assert.ok(!srv.calls.includes('POST b.mp3'));
  assert.ok(seen.includes('a.mp3'));
  assert.match(summary(s), /Stopped/);
});

test('progress text follows device and segment progress', () => {
  const { progressText } = require('../code/app/stem_queue.js');
  assert.equal(progressText({ status: 'running' }), 'starting');
  assert.equal(progressText({ device: 'NVIDIA RTX 3070 (CUDA)', done: 45, total: 100 }), 'NVIDIA RTX 3070 (CUDA) 45%');
});
