// Run with: node --test code/app/tests/
const test = require('node:test');
const assert = require('node:assert');
const AD = require('../audio_devices.js');

const dev = (kind, deviceId, label) => ({ kind, deviceId, label });
const fakeMedia = list => ({ enumerateDevices: async () => list });
const memStore = (init = {}) => { const m = { ...init }; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m }; };
const sink = () => { const s = { id: null, calls: 0, setSinkId: async id => { s.calls++; s.id = id; } }; return s; };

const DESK = [
  dev('audiooutput', 'speakers', 'Main speakers'), dev('audiooutput', 'phones', 'Headphones'),
  dev('audioinput', 'usbmic', 'USB microphone'), dev('audioinput', 'built', 'Built-in mic'),
  dev('audiooutput', '', '')
];

test('listDevices splits outputs from inputs and drops entries with no id', async () => {
  const r = await AD.listDevices(fakeMedia(DESK));
  assert.deepStrictEqual(r.outputs.map(d => d.deviceId), ['speakers', 'phones']);
  assert.deepStrictEqual(r.inputs.map(d => d.deviceId), ['usbmic', 'built']);
  assert.strictEqual(r.outputsHidden, false);
  assert.strictEqual(r.inputsHidden, false);
});

test('listDevices reports hidden labels until the browser grants access', async () => {
  const r = await AD.listDevices(fakeMedia([dev('audiooutput', 'a', ''), dev('audioinput', 'b', '')]));
  assert.strictEqual(r.outputsHidden, true);
  assert.strictEqual(r.inputsHidden, true);
});

test('listDevices copes with no media API or a failing one', async () => {
  for (const m of [undefined, {}, { enumerateDevices: async () => { throw new Error('denied'); } }]) {
    const r = await AD.listDevices(m);
    assert.deepStrictEqual(r.outputs, []);
    assert.deepStrictEqual(r.inputs, []);
    assert.strictEqual(r.outputsHidden, true);
  }
});

test('resolveDevice keeps a plugged-in device and falls back to the default when it is gone', async () => {
  const { outputs } = await AD.listDevices(fakeMedia(DESK));
  assert.strictEqual(AD.resolveDevice(outputs, 'phones'), 'phones');
  assert.strictEqual(AD.resolveDevice(outputs, 'unplugged'), '');
  assert.strictEqual(AD.resolveDevice(outputs, ''), '');
});

test('monitor and mains outputs are routed independently', async () => {
  const mains = sink(), monitor = sink();
  assert.strictEqual(await AD.setOutput(mains, 'speakers'), true);
  assert.strictEqual(await AD.setOutput(monitor, 'phones'), true);
  assert.strictEqual(mains.id, 'speakers');
  assert.strictEqual(monitor.id, 'phones');
  await AD.setOutput(monitor, '');
  assert.strictEqual(mains.id, 'speakers');   // the monitor change leaves the mains alone
  assert.strictEqual(monitor.id, '');
});

test('setOutput returns false when the target cannot switch or refuses', async () => {
  assert.strictEqual(await AD.setOutput({}, 'x'), false);
  assert.strictEqual(await AD.setOutput(null, 'x'), false);
  assert.strictEqual(await AD.setOutput({ setSinkId: async () => { throw new Error('nope'); } }, 'x'), false);
});

test('micConstraints turns off the voice processing and pins the chosen device', () => {
  const c = AD.micConstraints('usbmic').audio;
  assert.deepStrictEqual(c.deviceId, { exact: 'usbmic' });
  assert.strictEqual(c.echoCancellation, false);
  assert.strictEqual(c.noiseSuppression, false);
  assert.strictEqual(c.autoGainControl, false);
  assert.strictEqual('deviceId' in AD.micConstraints('').audio, false);   // default microphone
});

test('store defaults match the desk before these settings: default outputs, mic off', () => {
  const s = AD.createStore(memStore());
  assert.strictEqual(s.device('monitor'), '');
  assert.strictEqual(s.device('mains'), '');
  assert.strictEqual(s.device('mic'), '');
  assert.strictEqual(s.micOn(), false);
  assert.strictEqual(s.micLevel(), AD.MIC_DEFAULT_LEVEL);
});

test('store keeps the monitor key from before and saves each choice separately', () => {
  const m = memStore({ djMonitorDevice: 'phones' });
  const s = AD.createStore(m);
  assert.strictEqual(s.device('monitor'), 'phones');   // an existing setup does not change
  s.setDevice('mains', 'speakers');
  s.setDevice('mic', 'usbmic');
  s.setMicOn(true);
  s.setMicLevel(0.4);
  assert.strictEqual(m.m.djMonitorDevice, 'phones');
  assert.strictEqual(m.m.djMainsDevice, 'speakers');
  assert.strictEqual(m.m.djMicDevice, 'usbmic');
  const again = AD.createStore(m);
  assert.strictEqual(again.micOn(), true);
  assert.strictEqual(again.micLevel(), 0.4);
});

test('store clamps the mic level and survives broken storage', () => {
  const s = AD.createStore(memStore({ djMicLevel: '7' }));
  assert.strictEqual(s.micLevel(), 1);
  assert.strictEqual(AD.clampLevel('junk'), AD.MIC_DEFAULT_LEVEL);
  assert.strictEqual(AD.clampLevel(-3), 0);
  const broken = AD.createStore({ getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } });
  assert.strictEqual(broken.device('mains'), '');
  assert.doesNotThrow(() => broken.setDevice('mains', 'a'));
});
