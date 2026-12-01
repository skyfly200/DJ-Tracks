// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const M = require('../map3d.js');

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const front = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };

test('axisScaler maps the 2nd to 98th percentile onto -1..1 and clamps outliers', () => {
  const vals = Array.from({ length: 101 }, (_, i) => i).concat([5000]);
  const s = M.axisScaler(vals);
  assert.ok(s(0) <= -0.9 && s(0) >= -1);
  assert.strictEqual(s(5000), 1);
  assert.strictEqual(s(-100), -1);
  near(s(50), 0, 0.05);
});

test('axisScaler copes with empty, constant and non-numeric input', () => {
  assert.strictEqual(M.axisScaler([])(3), 0);
  assert.strictEqual(M.axisScaler([4, 4, 4])(4), 0);
  assert.strictEqual(M.axisScaler([1, 2, 3])(null), 0);
});

test('front view is the flat map: x right, y up, centre at the middle', () => {
  const c = M.project({ x: 0, y: 0, z: 0 }, front, 400, 200);
  near(c.sx, 200); near(c.sy, 100);
  const r = M.project({ x: 1, y: 0, z: 0 }, front, 400, 200), u = M.project({ x: 0, y: 1, z: 0 }, front, 400, 200);
  assert.ok(r.sx > c.sx); near(r.sy, c.sy);
  assert.ok(u.sy < c.sy);
});

test('points nearer the viewer are drawn larger and have smaller depth', () => {
  const nearP = M.project({ x: 0, y: 0, z: 1 }, front, 400, 400), farP = M.project({ x: 0, y: 0, z: -1 }, front, 400, 400);
  assert.ok(nearP.depth < farP.depth);
  assert.ok(nearP.scale > farP.scale);
});

test('a quarter turn of yaw brings the z axis onto the screen x axis', () => {
  const cam = Object.assign({}, front, { yaw: Math.PI / 2 });
  const p = M.project({ x: 0, y: 0, z: 1 }, cam, 400, 400);
  assert.ok(Math.abs(p.sx - 200) > 50);
});

test('flat mode ignores z and perspective', () => {
  const a = M.project({ x: 0.5, y: 0.5, z: -1 }, front, 400, 400, true), b = M.project({ x: 0.5, y: 0.5, z: 1 }, front, 400, 400, true);
  near(a.sx, b.sx); near(a.sy, b.sy); assert.strictEqual(a.scale, 1);
});

test('zoom and pan move the projection', () => {
  const base = M.project({ x: 1, y: 0, z: 0 }, front, 400, 400, true);
  const zoomed = M.project({ x: 1, y: 0, z: 0 }, Object.assign({}, front, { zoom: 2 }), 400, 400, true);
  assert.ok(zoomed.sx - 200 > (base.sx - 200) * 1.9);
  near(M.project({ x: 0, y: 0, z: 0 }, Object.assign({}, front, { panX: 30, panY: -10 }), 400, 400, true).sx, 230);
});

test('pick takes the nearest point, prefers the front on a tie, and skips dimmed points', () => {
  const pts = [{ sx: 100, sy: 100, depth: 1, rad: 3, p: { id: 'far' } }, { sx: 101, sy: 100, depth: -1, rad: 3, p: { id: 'front' } },
               { sx: 99, sy: 100, depth: -2, rad: 3, p: { id: 'dimmed', dim: true } }, { sx: 300, sy: 300, depth: 0, rad: 3, p: { id: 'away' } }];
  assert.strictEqual(M.pick(pts, 100, 100, 8).p.id, 'front');
  assert.strictEqual(M.pick(pts, 200, 200, 8), null);
  assert.strictEqual(M.pick(pts, 300, 301, 8).p.id, 'away');
});
