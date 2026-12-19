const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../renderer/lib/reframe.js');

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('fit: 16:9 into 9:16 keeps the whole frame, unstretched, with vertical placement', () => {
  for (const [valign, y] of [['top', 0], ['center', (1920 - 607.5) / 2], ['bottom', 1920 - 607.5]]) {
    const p = R.fitPlacement(1920, 1080, 1080, 1920, valign);
    near(p.w, 1080); near(p.h, 607.5); near(p.x, 0); near(p.y, y);
    near(p.w / p.h, 1920 / 1080); // aspect ratio preserved
  }
  const sq = R.fitPlacement(1080, 1920, 1080, 1080, 'center');
  near(sq.h, 1080); near(sq.w / sq.h, 1080 / 1920); near(sq.x, (1080 - sq.w) / 2);
});

test('centre crop: 9:16 window from a 16:9 source, full height, clamped at the edges', () => {
  const c = R.cropWindow(1920, 1080, 1080, 1920);
  near(c.h, 1080); near(c.w, 607.5); near(c.x, (1920 - 607.5) / 2); near(c.y, 0);
  near(R.cropWindow(1920, 1080, 1080, 1920, 0).x, 0);
  near(R.cropWindow(1920, 1080, 1080, 1920, 1).x, 1920 - 607.5);
  const wide = R.cropWindow(1080, 1920, 1920, 1080); // vertical source into horizontal: full width
  near(wide.w, 1080); near(wide.h, 607.5);
  const lim = R.cropLimits(1920, 1080, 1080, 1920);
  near(lim.min, 607.5 / 2 / 1920); near(lim.max, 1 - 607.5 / 2 / 1920);
});

test('face selection: largest by default, left or right on request', () => {
  const faces = [{ x: 0.1, y: 0.2, w: 0.1, h: 0.15 }, { x: 0.6, y: 0.2, w: 0.2, h: 0.3 }, { x: 0.8, y: 0.3, w: 0.05, h: 0.08 }];
  assert.equal(R.selectFace(faces), faces[1]);
  assert.equal(R.selectFace(faces, 'left'), faces[0]);
  assert.equal(R.selectFace(faces, 'right'), faces[2]);
  assert.equal(R.selectFace([], 'largest'), null);
});

const face = cx => [{ x: cx - 0.05, y: 0.3, w: 0.1, h: 0.2 }];
const samples = (n, dt, fn) => Array.from({ length: n }, (_, i) => ({ t: i * dt, faces: fn(i * dt) }));

test('tracking: small head movements inside the dead zone do not move the crop', () => {
  const k = R.smoothTrack(samples(40, 0.5, t => face(0.4 + 0.02 * Math.sin(t * 3))));
  const xs = k.map(p => p.cx);
  assert.ok(Math.max(...xs) - Math.min(...xs) < 1e-9, 'el recorte tembló');
});

test('tracking: a speaker change eases over time at a bounded speed', () => {
  const opts = { maxSpeed: 0.5 };
  const k = R.smoothTrack(samples(40, 0.25, t => face(t < 3 ? 0.25 : 0.75)), opts);
  for (let i = 1; i < k.length; i++) assert.ok(Math.abs(k[i].cx - k[i - 1].cx) <= 0.5 * 0.25 + 1e-9, 'salto demasiado rápido');
  near(k[0].cx, 0.25);
  assert.ok(Math.abs(k[k.length - 1].cx - 0.75) < 0.02, 'no llegó al nuevo hablante');
  const firstMove = k.findIndex(p => p.cx > 0.26);
  assert.ok(k[firstMove].t >= 3, 'se movió antes del cambio');
});

test('tracking: short gaps hold the position, long gaps fall back to the centre', () => {
  const k = R.smoothTrack(samples(60, 0.25, t => (t >= 2 && t < 2.5) || t >= 5 ? [] : face(0.2)), { tau: 0.1, maxSpeed: 10 });
  const at = t => k.find(p => Math.abs(p.t - t) < 1e-9).cx;
  near(at(2.25), 0.2);            // 0.5 s gap: held
  assert.ok(at(14.75) > 0.49);     // long gap: back to centre crop
  assert.equal(k.find(p => p.t === 6).found, false);
  const none = R.smoothTrack(samples(10, 0.5, () => []));
  none.forEach(p => near(p.cx, 0.5));
});

test('tracking: the crop centre stays within limits', () => {
  const lim = R.cropLimits(1920, 1080, 1080, 1920);
  const k = R.smoothTrack(samples(20, 0.5, () => face(0.02)), lim);
  k.forEach(p => assert.ok(p.cx >= lim.min - 1e-9));
});

test('centerAt interpolates and cropCommands emits one command per tick', () => {
  const k = [{ t: 10, cx: 0.2 }, { t: 12, cx: 0.6 }];
  near(R.centerAt(k, 11), 0.4);
  near(R.centerAt(k, 0), 0.2);
  near(R.centerAt([], 5), 0.5);
  const cmds = R.cropCommands(k, 10, 2, 1920, 1080, 1080, 1920, 10).trim().split('\n');
  assert.equal(cmds.length, 21);
  assert.match(cmds[0], /^0\.00 crop@trk x \d+;$/);
});

test('layout keeps title and subtitles apart and inside the vertical safe area', () => {
  for (const pos of ['top', 'center', 'bottom']) {
    const l = R.layoutFor('9:16', pos);
    assert.ok(Math.abs(l.titleY - l.capY) >= 0.1, `${pos}: título y subtítulos se tocan`);
    assert.ok(l.capY <= 0.75 && l.titleY <= 0.75, `${pos}: fuera de la zona segura`);
  }
  assert.throws(() => R.layoutFor('4:3', 'top'));
});
