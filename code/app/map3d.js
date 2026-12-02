/* 3-D scatter for the Library map. No dependencies: a plain 2-D canvas with a perspective projection.
   The projection, axis scaling and picking are pure functions, so they run in Node for the tests (module.exports)
   and in the browser as window.Map3D.

   Points are { x, y, z, color, r?, dim?, t? } with x, y, z already scaled to -1..1 (see axisScaler).
   World axes: x right, y up, z toward the viewer when yaw and pitch are 0, so yaw 0 + pitch 0 is the flat 2-D map. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Map3D = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CAM_DIST = 3.2;            // distance of the eye from the centre of the cube, in cube half-widths
  const HOME = { yaw: -0.55, pitch: 0.42, zoom: 1, panX: 0, panY: 0 };
  const PRESETS = {
    home: HOME,
    front: { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 },
    side: { yaw: Math.PI / 2, pitch: 0, zoom: 1, panX: 0, panY: 0 },
    top: { yaw: 0, pitch: Math.PI / 2 - 0.001, zoom: 1, panX: 0, panY: 0 },
  };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // Scale one axis to -1..1. The 2nd and 98th percentile map to the ends so a few outliers do not squash the rest; they are clamped.
  function axisScaler(values) {
    const vs = values.filter(v => typeof v === 'number' && isFinite(v)).sort((a, b) => a - b);
    if (!vs.length) return () => 0;
    const lo = vs[Math.floor((vs.length - 1) * 0.02)], hi = vs[Math.ceil((vs.length - 1) * 0.98)];
    const span = hi - lo;
    if (!(span > 0)) return v => (typeof v === 'number' && isFinite(v) ? 0 : 0);
    return v => (typeof v === 'number' && isFinite(v) ? clamp(((v - lo) / span) * 2 - 1, -1, 1) : 0);
  }

  // Project a world point to the screen. depth > 0 is farther away. In flat mode z is ignored and there is no perspective.
  function project(p, cam, w, h, flat) {
    const yaw = flat ? 0 : cam.yaw, pitch = flat ? 0 : cam.pitch;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const z0 = flat ? 0 : p.z;
    const x1 = p.x * cy + z0 * sy, z1 = -p.x * sy + z0 * cy;
    const y2 = p.y * cp - z1 * sp, z2 = p.y * sp + z1 * cp;
    const depth = -z2;
    const persp = flat ? 1 : CAM_DIST / (CAM_DIST + depth);
    const unit = Math.min(w, h) * 0.5 * (flat ? 0.82 : 0.66) * cam.zoom;
    return { sx: w / 2 + cam.panX + x1 * persp * unit, sy: h / 2 + cam.panY - y2 * persp * unit, depth, scale: persp };
  }

  // Nearest projected point to (mx, my) within maxDist pixels; on a near tie the one in front wins.
  function pick(projected, mx, my, maxDist) {
    let best = null, bestScore = Infinity;
    for (const q of projected) {
      if (q.p && q.p.dim) continue;                     // filtered-out points can't be hovered or clicked
      const d = Math.hypot(q.sx - mx, q.sy - my);
      const reach = Math.max(maxDist, q.rad || 0);
      if (d > reach) continue;
      const score = d + q.depth * 1.5;
      if (score < bestScore) { bestScore = score; best = q; }
    }
    return best;
  }

  function create(canvas, opts) {
    opts = opts || {};
    const ctx = canvas.getContext('2d');
    const st = {
      points: [], overlays: [], cam: Object.assign({}, HOME), flat: false, autoRotate: false,
      pointSize: 3.4, showBox: true, labels: ['', '', ''], theme: { line: 'rgba(255,255,255,.16)', text: 'rgba(255,255,255,.7)' },
      projected: [], hover: null, anim: null, raf: 0, drag: null, w: 0, h: 0, dpr: 1, dead: false,
    };

    function resize() {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      st.w = Math.max(10, r.width); st.h = Math.max(10, r.height); st.dpr = dpr;
      canvas.width = Math.round(st.w * dpr); canvas.height = Math.round(st.h * dpr);
      draw();
    }

    function draw() {
      if (st.dead) return;
      const { w, h, cam, flat } = st;
      ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (st.showBox) drawBox();
      const proj = st.points.map(p => {
        const q = project(p, cam, w, h, flat);
        q.p = p; q.rad = (p.r || st.pointSize) * q.scale * (p.dim ? 0.7 : 1);
        return q;
      });
      proj.sort((a, b) => b.depth - a.depth);              // far to near
      st.projected = proj;
      for (const q of proj) {
        const fog = flat ? 1 : clamp(1 - (q.depth + 1.2) * 0.22, 0.35, 1);
        ctx.globalAlpha = q.p.dim ? 0.13 : fog;
        ctx.fillStyle = q.p.color;
        ctx.beginPath(); ctx.arc(q.sx, q.sy, Math.max(1, q.rad), 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      for (const o of st.overlays) {
        const q = project(o, cam, w, h, flat), r = (o.kind === 'deck' ? 9 : 12) * Math.max(0.7, q.scale);
        ctx.lineWidth = 2; ctx.strokeStyle = '#fff';
        if (o.kind === 'deck') { ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(q.sx - r / 2 - 1, q.sy - r / 2 - 1, r + 2, r + 2); ctx.strokeRect(q.sx - r / 2 - 1, q.sy - r / 2 - 1, r + 2, r + 2); }
        else { ctx.beginPath(); ctx.arc(q.sx, q.sy, r, 0, Math.PI * 2); ctx.stroke(); }
      }
      if (st.hover) {
        const q = st.hover;
        ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(q.sx, q.sy, Math.max(4, q.rad) + 3, 0, Math.PI * 2); ctx.stroke();
      }
    }

    function drawBox() {
      const { w, h, cam, flat } = st, c = [];
      for (let i = 0; i < 8; i++) c.push(project({ x: i & 1 ? 1 : -1, y: i & 2 ? 1 : -1, z: i & 4 ? 1 : -1 }, cam, w, h, flat));
      ctx.strokeStyle = st.theme.line; ctx.lineWidth = 1; ctx.beginPath();
      const edges = flat ? [[0, 1], [1, 3], [3, 2], [2, 0]] : [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
      for (const [a, b] of edges) { ctx.moveTo(c[a].sx, c[a].sy); ctx.lineTo(c[b].sx, c[b].sy); }
      ctx.stroke();
      ctx.fillStyle = st.theme.text; ctx.font = '11px sans-serif'; ctx.textAlign = 'center';
      const ends = [[{ x: 1.18, y: -1, z: -1 }, 0], [{ x: -1, y: 1.18, z: -1 }, 1], [{ x: -1, y: -1, z: 1.18 }, 2]];
      for (const [p, i] of ends) {
        if (flat && i === 2) continue;
        const q = project(p, cam, w, h, flat);
        if (st.labels[i]) ctx.fillText(st.labels[i], q.sx, q.sy);
      }
    }

    function schedule() { if (!st.raf && !st.dead) st.raf = requestAnimationFrame(tick); }
    function tick(now) {
      st.raf = 0;
      if (st.dead) return;
      let again = false;
      if (st.anim) {
        const a = st.anim, k = clamp((now - a.t0) / a.ms, 0, 1), e = 1 - Math.pow(1 - k, 3);
        for (const key of Object.keys(a.to)) st.cam[key] = a.from[key] + (a.to[key] - a.from[key]) * e;
        if (k >= 1) st.anim = null; else again = true;
      }
      if (st.autoRotate && !st.drag && !st.flat) { st.cam.yaw += 0.006; again = true; }
      draw();
      if (again) schedule();
    }

    function setView(name, ms) {
      const to = Object.assign({}, PRESETS[name] || HOME);
      if (st.flat) { draw(); return; }
      // turn the short way round
      const TAU = Math.PI * 2;
      let d = (to.yaw - st.cam.yaw) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU;
      to.yaw = st.cam.yaw + d;
      st.anim = { from: Object.assign({}, st.cam), to, t0: performance.now(), ms: ms == null ? 450 : ms };
      schedule();
    }

    function local(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

    function onDown(e) {
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
      const m = local(e);
      st.anim = null;
      st.drag = { x: m.x, y: m.y, sx: m.x, sy: m.y, pan: e.shiftKey || e.button === 2 || st.flat, moved: 0 };
    }
    function onMove(e) {
      const m = local(e), d = st.drag;
      if (d) {
        const dx = m.x - d.x, dy = m.y - d.y;
        d.moved += Math.abs(dx) + Math.abs(dy); d.x = m.x; d.y = m.y;
        if (d.pan) { st.cam.panX += dx; st.cam.panY += dy; }
        else { st.cam.yaw += dx * 0.009; st.cam.pitch = clamp(st.cam.pitch + dy * 0.009, -Math.PI / 2, Math.PI / 2); }
        if (st.hover) { st.hover = null; opts.onHover && opts.onHover(null); }
        draw();
        return;
      }
      const q = pick(st.projected, m.x, m.y, 7);
      if ((q && q.p) !== (st.hover && st.hover.p)) {
        st.hover = q; canvas.style.cursor = q ? 'pointer' : 'grab'; draw();
        opts.onHover && opts.onHover(q ? q.p : null, m.x, m.y);
      } else if (q) opts.onHover && opts.onHover(q.p, m.x, m.y);
    }
    function onUp(e) {
      const d = st.drag; st.drag = null;
      if (d && d.moved < 5) {
        const m = local(e), q = pick(st.projected, m.x, m.y, 8);
        if (q && opts.onPick) opts.onPick(q.p);
      }
      if (st.autoRotate) schedule();
    }
    function onLeave() { if (st.hover) { st.hover = null; opts.onHover && opts.onHover(null); draw(); } }
    function onWheel(e) {
      e.preventDefault();
      st.cam.zoom = clamp(st.cam.zoom * Math.exp(-e.deltaY * 0.0012), 0.3, 8);
      draw();
    }
    const onCtx = e => e.preventDefault();
    const onDbl = () => setView('home');

    canvas.style.cursor = 'grab'; canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onCtx); canvas.addEventListener('dblclick', onDbl);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(canvas);
    resize();

    return {
      state: st,
      setData(points, overlays, labels) { st.points = points; st.overlays = overlays || []; if (labels) st.labels = labels; st.hover = null; draw(); },
      set(o) {
        if ('flat' in o) { st.flat = !!o.flat; canvas.style.cursor = 'grab'; }
        if ('autoRotate' in o) st.autoRotate = !!o.autoRotate && !st.flat;
        if ('pointSize' in o) st.pointSize = o.pointSize;
        if ('showBox' in o) st.showBox = !!o.showBox;
        if (st.autoRotate) schedule(); draw();
      },
      setView, zoomBy(f) { st.cam.zoom = clamp(st.cam.zoom * f, 0.3, 8); draw(); },
      redraw: draw, resize,
      destroy() {
        st.dead = true; if (st.raf) cancelAnimationFrame(st.raf);
        if (ro) ro.disconnect();
        canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove);
        canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointerleave', onLeave);
        canvas.removeEventListener('wheel', onWheel); canvas.removeEventListener('contextmenu', onCtx); canvas.removeEventListener('dblclick', onDbl);
      },
    };
  }

  return { create, project, pick, axisScaler, PRESETS, HOME };
});
