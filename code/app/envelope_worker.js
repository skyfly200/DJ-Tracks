/* Builds a waveform envelope off the main thread. Message in: { id, chs: [Float32Array...] } (buffers are transferred).
   Message out: { id, env } or { id, error }. See envelope.js. */
importScripts('envelope.js');

self.onmessage = async e => {
  const { id, chs } = e.data;
  try {
    const env = await self.EnvelopeBuild.build(chs);
    const buffers = [];
    env.levels.forEach(L => buffers.push(L.mx.buffer, L.mn.buffer, L.ms.buffer));
    self.postMessage({ id, env }, buffers);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
