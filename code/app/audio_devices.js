/* Audio device helpers for the DJ Desk settings: the monitor (headphone) output, the mains (master)
   output and the microphone input. Kept free of DOM code so the tests can drive it with mocked devices. */
(function (root) {
  const KEYS = { monitor: 'djMonitorDevice', mains: 'djMainsDevice', mic: 'djMicDevice', micOn: 'djMicOn', micLevel: 'djMicLevel' };
  const MIC_DEFAULT_LEVEL = 0.8;

  // Splits enumerateDevices() into outputs and inputs. Entries with no id cannot be selected, so they are dropped.
  // labelsHidden is true when the browser is hiding names (no media permission yet), so the UI can offer to unlock them.
  async function listDevices(mediaDevices) {
    let all = [];
    if (mediaDevices && mediaDevices.enumerateDevices) {
      try { all = await mediaDevices.enumerateDevices(); } catch (e) { all = []; }
    }
    const pick = kind => all.filter(d => d.kind === kind && d.deviceId);
    const outputs = pick('audiooutput'), inputs = pick('audioinput');
    return {
      outputs, inputs,
      outputsHidden: outputs.length === 0 || outputs.some(d => !d.label),
      inputsHidden: inputs.length === 0 || inputs.some(d => !d.label)
    };
  }

  // The saved id if that device is still plugged in, otherwise '' (the system default).
  function resolveDevice(devices, savedId) {
    return savedId && devices.some(d => d.deviceId === savedId) ? savedId : '';
  }

  // Routes an AudioContext or media element to an output device. '' means the system default.
  // Resolves to true when the output was switched, false when this browser cannot (or the device refused).
  async function setOutput(target, deviceId) {
    if (!target || typeof target.setSinkId !== 'function') return false;
    try { await target.setSinkId(deviceId || ''); return true; } catch (e) { return false; }
  }

  // Mic capture for a DJ desk: no echo cancellation, noise suppression or auto gain (they pump and duck the music).
  function micConstraints(deviceId) {
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (deviceId) audio.deviceId = { exact: deviceId };
    return { audio };
  }

  function clampLevel(v) {
    const n = Number(v);
    return isFinite(n) ? Math.max(0, Math.min(1, n)) : MIC_DEFAULT_LEVEL;
  }

  // Reads and writes the saved choices. Defaults are what the desk did before these settings existed:
  // system default outputs, microphone off.
  function createStore(storage) {
    const get = k => { try { return storage.getItem(k); } catch (e) { return null; } };
    const set = (k, v) => { try { storage.setItem(k, v); } catch (e) {} };
    return {
      device: which => get(KEYS[which]) || '',
      setDevice: (which, id) => set(KEYS[which], id || ''),
      micOn: () => get(KEYS.micOn) === '1',
      setMicOn: on => set(KEYS.micOn, on ? '1' : '0'),
      micLevel: () => { const v = get(KEYS.micLevel); return v == null ? MIC_DEFAULT_LEVEL : clampLevel(v); },
      setMicLevel: v => set(KEYS.micLevel, String(clampLevel(v)))
    };
  }

  const api = { KEYS, MIC_DEFAULT_LEVEL, listDevices, resolveDevice, setOutput, micConstraints, clampLevel, createStore };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AudioDevices = api;
})(typeof window !== 'undefined' ? window : globalThis);
