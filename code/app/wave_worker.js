/* Waveform worker: draws every deck's overview and zoomed waveform on its own thread (OffscreenCanvas),
   so the main thread stays free for controls and audio. The main thread sends small state updates. */
const surfaces = new Map();   // id -> { ctx, canvas, kind, w, h, dpr, data, state }

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'surface') {
    surfaces.set(m.id, { canvas: m.canvas, ctx: m.canvas.getContext('2d'), kind: m.kind,
                         w: m.w, h: m.h, dpr: m.dpr, data: null, state: {} });
    const s = surfaces.get(m.id);
    s.canvas.width = Math.max(1, Math.round(m.w * m.dpr));
    s.canvas.height = Math.max(1, Math.round(m.h * m.dpr));
  } else if (m.type === 'resize') {
    const s = surfaces.get(m.id);
    if (!s) return;
    s.w = m.w; s.h = m.h; s.dpr = m.dpr;
    s.canvas.width = Math.max(1, Math.round(m.w * m.dpr));
    s.canvas.height = Math.max(1, Math.round(m.h * m.dpr));
  } else if (m.type === 'track') {
    const s = surfaces.get(m.id);
    if (s) s.data = m.data;     // { peaks, beats, cues? } for the loaded track, or null
  } else if (m.type === 'state') {
    const s = surfaces.get(m.id);
    if (s) s.state = m.state;   // { pos, dur, view:{start,zoom}, loop:{inT,outT,on}, cues:{n:sec}, color }
  }
};

const CUE_COLORS = ['#ff2e88', '#00e5ff', '#ffb020', '#39ff88'];

function drawOverview(s) {
  const { ctx, w, h, dpr, data, state } = s;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!data || !data.peaks || !state.dur) return;
  const peaks = data.peaks, pos = state.pos || 0, bw = w / peaks.length;
  const L = state.loop || {};
  if (L.inT != null && L.outT != null) {
    ctx.fillStyle = 'rgba(255,159,28,.25)';
    ctx.fillRect((L.inT / state.dur) * w, 0, ((L.outT - L.inT) / state.dur) * w, h);
  }
  ctx.fillStyle = state.color || '#8fd0ff';
  for (let i = 0; i < peaks.length; i++) {
    const bh = Math.max(1, peaks[i] * (h - 4));
    ctx.globalAlpha = (i / peaks.length) < pos ? 1 : 0.28;
    ctx.fillRect(i * bw, (h - bh) / 2, Math.max(1, bw - 1), bh);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(pos * w - 0.75, 0, 1.5, h);
}

function drawZoomed(s) {
  const { ctx, w, h, dpr, data, state } = s;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!data || !data.peaks || !state.dur) return;
  const peaks = data.peaks, pos = state.pos || 0, dur = state.dur;
  const V = state.view || { start: 0, zoom: 1 };
  const span = 1 / V.zoom;
  const xOf = f => (f - V.start) * V.zoom * w;
  const L = state.loop || {};
  if (L.inT != null && L.outT != null) {
    ctx.fillStyle = L.on ? 'rgba(255,159,28,.22)' : 'rgba(255,159,28,.08)';
    ctx.fillRect(xOf(L.inT / dur), 0, (L.outT - L.inT) / dur * V.zoom * w, h);
  }
  // only the visible slice of peaks is drawn, so zoomed views stay cheap
  const i0 = Math.max(0, Math.floor(V.start * peaks.length));
  const i1 = Math.min(peaks.length, Math.ceil((V.start + span) * peaks.length));
  const bw = w / Math.max(1, i1 - i0);
  ctx.fillStyle = state.color || '#8fd0ff';
  for (let i = i0; i < i1; i++) {
    const bh = Math.max(1, peaks[i] * (h - 6));
    ctx.globalAlpha = (i / peaks.length) < pos ? 1 : 0.3;
    ctx.fillRect((i - i0) * bw, (h - bh) / 2, Math.max(1, bw - 1), bh);
  }
  ctx.globalAlpha = 1;
  (data.beats || []).forEach((sec, k) => {
    const x = xOf(sec / dur);
    if (x < 0 || x > w) return;
    const down = k % 4 === 0;
    ctx.fillStyle = down ? 'rgba(255,255,255,.7)' : 'rgba(255,159,28,.35)';
    ctx.fillRect(x, 0, down ? 1.5 : 1, down ? h : h * 0.3);
  });
  Object.entries(state.cues || {}).forEach(([n, sec]) => {
    const x = xOf(sec / dur);
    if (x < 0 || x > w) return;
    ctx.fillStyle = CUE_COLORS[(Number(n) - 1) % 4];
    ctx.fillRect(x, 0, 2, h);
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText(n, x + 3, 11);
  });
  const px = xOf(pos);
  if (px >= 0 && px <= w) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(px, 0, 1.5, h);
    ctx.beginPath(); ctx.arc(px, 6, 4, 0, Math.PI * 2); ctx.fill();
  }
  if (V.zoom > 1) { ctx.fillStyle = '#ff9f1c'; ctx.font = 'bold 11px sans-serif'; ctx.fillText(V.zoom.toFixed(1) + 'x', w - 36, h - 4); }
}

// draw all surfaces at about 30 fps, off the main thread
setInterval(() => {
  surfaces.forEach(s => { if (s.kind === 'overview') drawOverview(s); else drawZoomed(s); });
}, 33);
