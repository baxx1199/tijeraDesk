const test = require('node:test');
const assert = require('node:assert/strict');
const FX = require('../renderer/lib/effects.js');

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const fx = (inT, inD, outT, outD, loopT = 'none', loopD = 0.8) => ({ in: { type: inT, dur: inD }, out: { type: outT, dur: outD }, loop: { type: loopT, dur: loopD } });
// Evaluates one of our FFmpeg expressions in JS (only the functions we emit).
const evalExpr = (expr, t) => Function('t', 'clip', 'pow', 'max', 'sin', 'cos', 'PI',
  `return ${expr};`)(t, (x, a, b) => Math.min(b, Math.max(a, x)), Math.pow, Math.max, Math.sin, Math.cos, Math.PI);

test('slide in from the left and out to the right: starts and ends fully off screen, rests in place', () => {
  const f = fx('slideL', 1, 'slideR', 1), W = 1080, H = 1920, cx = 540, cy = 960, r = 200;
  const at = t => FX.offsets(FX.state(f, t, 5), cx, cy, r, r, W, H);
  near(at(0).dx, -(cx + r));            // right edge of the item touches the left edge of the frame
  near(at(2.5).dx, 0); near(at(2.5).dy, 0);
  near(at(5).dx, W - cx + r);           // left edge leaves past the right edge
  assert.ok(at(0.5).dx < 0 && at(0.5).dx > -(cx + r));
  // Ease out on entry: more than half of the way covered at half time.
  assert.ok(Math.abs(at(0.5).dx) < (cx + r) / 2);
  assert.equal(FX.state(f, 2.5, 5).alpha, 1);
});

test('fade, zoom and pop: alpha and scale reach 1 when the entry ends and 0 at the very start', () => {
  for (const type of ['fade', 'zoom', 'pop', 'rise']) {
    const s0 = FX.state(fx(type, 0.6, 'none', 0), 0, 3), s1 = FX.state(fx(type, 0.6, 'none', 0), 0.6, 3);
    near(s0.alpha, 0); near(s1.alpha, 1); near(s1.scale, 1); near(s1.ry, 0);
  }
  near(FX.state(fx('zoom', 1, 'none', 0), 0, 3).scale, FX.ZOOM_MIN);
  // Pop overshoots past full size before settling.
  const peak = Math.max(...Array.from({ length: 50 }, (_, i) => FX.state(fx('pop', 1, 'none', 0), i / 50, 3).scale));
  assert.ok(peak > 1.05);
  near(FX.state(fx('none', 0, 'fade', 0.5), 3, 3).alpha, 0);
  near(FX.state(fx('none', 0, 'zoom', 0.5), 3, 3).scale, FX.ZOOM_MIN);
});

test('entry and exit shrink together when they do not fit in the item', () => {
  const w = FX.windows(fx('fade', 2, 'fade', 2), 1);
  near(w.din, 0.5); near(w.dout, 0.5);
  const w2 = FX.windows(fx('fade', 0.3, 'none', 2), 1);
  near(w2.din, 0.3); near(w2.dout, 0);
  assert.ok(FX.isTrivial(undefined));
  assert.ok(FX.isTrivial(FX.empty()));
  assert.ok(!FX.isTrivial(fx('none', 0, 'none', 0, 'pulse')));
});

test('pulse repeats every cycle and floats stay small', () => {
  const f = fx('none', 0, 'none', 0, 'pulse', 0.8);
  near(FX.state(f, 0, 10).scale, 1); near(FX.state(f, 0.8, 10).scale, 1);
  near(FX.state(f, 0.4, 10).scale, 1 + FX.PULSE);
  const fl = fx('none', 0, 'none', 0, 'float', 1);
  near(FX.state(fl, 0.25, 10).ry, FX.FLOAT);
});

test('FFmpeg expressions match the preview frame by frame', () => {
  const W = 1920, H = 1080, cx = 1300, cy = 400, r = 150, t0 = 7, dur = 4;
  for (const f of [fx('slideL', 0.8, 'slideR', 0.6), fx('slideU', 1, 'slideD', 1), fx('zoom', 0.5, 'zoom', 0.5, 'pulse', 0.7),
    fx('pop', 0.6, 'sink', 0.4, 'float', 1.1), fx('rise', 0.5, 'fade', 0.5)]) {
    const e = FX.ffmpegExprs(f, t0, dur, cx, cy, r, r, W, H);
    for (let k = 0; k <= 120; k++) {
      const t = t0 + dur * k / 120, s = FX.state(f, t - t0, dur), o = FX.offsets(s, cx, cy, r, r, W, H);
      near(e.dx ? evalExpr(e.dx, t) : 0, o.dx, 1e-2);
      near(e.dy ? evalExpr(e.dy, t) : 0, o.dy, 1e-2);
      near(e.scale ? evalExpr(e.scale, t) : 1, s.scale, 1e-3);
      // Alpha: the product of the linear fade ramps.
      const a = e.fades.reduce((m, x) => m * (x.type === 'in' ? Math.min(1, Math.max(0, (t - x.st) / x.d)) : 1 - Math.min(1, Math.max(0, (t - x.st) / x.d))), 1);
      near(a, s.alpha, 1e-3);
    }
  }
  assert.equal(FX.ffmpegScale(''), '');
  assert.match(FX.ffmpegScale('(1+0.1)'), /eval=frame/);
});

test('audio fades: ramps up and down, a transition forces at least its length, never longer than the clip', () => {
  const f = FX.audioFades({ fadeIn: 2, fadeOut: 3 }, 10);
  near(FX.gainAt(f, 0, 10), 0); near(FX.gainAt(f, 1, 10), 0.5); near(FX.gainAt(f, 5, 10), 1);
  near(FX.gainAt(f, 8.5, 10), 0.5); near(FX.gainAt(f, 10, 10), 0);
  const t = FX.audioFades({}, 10, 0.5, 0);
  near(t.fi, 0.5); near(t.fo, 0);
  const s = FX.audioFades({ fadeIn: 6, fadeOut: 6 }, 4);
  near(s.fi, 2); near(s.fo, 2);
  near(FX.gainAt(FX.audioFades({}, 5), 0, 5), 1);
});

test('transitions overlap clips: the video gets shorter by each transition, capped at half a clip', () => {
  const L = FX.layout([4, 3, 5], [{ type: 'fade', dur: 1 }, { type: 'slideleft', dur: 0.5 }, { type: 'fade', dur: 1 }]);
  assert.deepEqual(L.starts, [0, 3, 5.5]);
  assert.deepEqual(L.ds, [1, 0.5, 0]); // the last clip has nothing to transition into
  near(L.total, 10.5);
  const capped = FX.layout([1, 6], [{ type: 'fade', dur: 2 }, null]);
  near(capped.ds[0], 0.5); near(capped.total, 6.5);
  const none = FX.layout([2, 2], [{ type: 'none', dur: 1 }, null]);
  near(none.total, 4);
  assert.deepEqual(FX.layout([], []), { starts: [], ds: [], total: 0 });
});

test('old projects: the fixed text animations become timed effects', () => {
  assert.equal(FX.fromLegacyAnim('fade').in.type, 'fade');
  assert.equal(FX.fromLegacyAnim('fade').out.type, 'fade');
  assert.equal(FX.fromLegacyAnim('escribir').in.type, 'type');
  near(FX.fromLegacyAnim('escribir').in.dur, 1.2);
  assert.equal(FX.fromLegacyAnim('subir').in.type, 'rise');
  assert.equal(FX.fromLegacyAnim('none'), null);
});

test('text animation ranges: entry and exit windows, the whole item for a continuous effect', () => {
  assert.deepEqual(FX.animatedRanges(fx('fade', 0.5, 'fade', 0.5), 10, 4), [[10, 10.5], [13.5, 14]]);
  assert.deepEqual(FX.animatedRanges(fx('none', 0, 'none', 0, 'pulse'), 10, 4), [[10, 14]]);
  assert.deepEqual(FX.animatedRanges(undefined, 0, 4), []);
});

test('enable expressions stay short enough for FFmpeg', () => {
  const spans = Array.from({ length: 700 }, (_, i) => [i * 0.5, i * 0.5 + 0.3]);
  const e = FX.enableExpr(spans);
  assert.ok((e.match(/between/g) || []).length <= 60);
  // Still covers every original span, starting and ending where they did.
  const ev = t => e.split('+').some(x => { const [a, b] = x.match(/[\d.]+/g).map(Number); return t >= a && t <= b; });
  for (const [a, b] of spans) assert.ok(ev((a + b) / 2));
  assert.ok(!ev(-0.1) && !ev(350));
  assert.equal(FX.enableExpr([[1, 2], [1.5, 3], [5, 6]]), 'between(t,1,3)+between(t,5,6)');
});
