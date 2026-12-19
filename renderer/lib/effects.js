// Animations (entry, exit, continuous), audio fades and transitions between main-track clips.
// The math is shared by the live preview, the FFmpeg export and the tests, so what is previewed
// is what gets exported. Transition formulas follow FFmpeg's xfade filter, where progress P goes
// from 1 (only the outgoing clip) to 0 (only the incoming one).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TijeraFX = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const num = v => Number(Number(v).toFixed(4));
  const easeOut = x => 1 - Math.pow(1 - x, 3);
  const easeIn = x => x * x * x;
  const C1 = 1.70158, C3 = C1 + 1;
  const backOut = x => 1 + C3 * Math.pow(x - 1, 3) + C1 * Math.pow(x - 1, 2);
  const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  const IN = [['none', 'Ninguna'], ['fade', 'Aparecer'], ['slideL', '→ Desde la izquierda'], ['slideR', '← Desde la derecha'],
    ['slideU', '↓ Desde arriba'], ['slideD', '↑ Desde abajo'], ['rise', 'Subir'], ['zoom', 'Zoom'], ['pop', 'Pop'], ['type', 'Escribir']];
  const OUT = [['none', 'Ninguna'], ['fade', 'Desvanecer'], ['slideL', '← Hacia la izquierda'], ['slideR', '→ Hacia la derecha'],
    ['slideU', '↑ Hacia arriba'], ['slideD', '↓ Hacia abajo'], ['sink', 'Bajar'], ['zoom', 'Encoger']];
  const LOOP = [['none', 'Ninguno'], ['pulse', 'Pulso'], ['float', 'Flotar']];
  const TRANS = [['fade', 'Fundido'], ['fadeblack', 'A negro'], ['fadewhite', 'Destello'], ['slideleft', 'Empujar ←'],
    ['slideright', 'Empujar →'], ['slideup', 'Empujar ↑'], ['slidedown', 'Empujar ↓'], ['wipeleft', 'Barrido ←'],
    ['wiperight', 'Barrido →'], ['circleopen', 'Círculo'], ['zoomin', 'Zoom'], ['pixelize', 'Pixelar']];
  const DEFAULTS = { in: 0.5, out: 0.5, loop: 0.8, trans: 0.5 };
  const RISE = 0.06, FLOAT = 0.02, PULSE = 0.1, ZOOM_MIN = 0.3, POP_FADE = 0.3;
  const MIN_SCALE_PX = 2;

  const has = s => !!(s && s.type && s.type !== 'none');
  // Entry and exit never overlap: when both are longer than the item, both shrink in proportion.
  function windows(fx, dur) {
    let din = fx && has(fx.in) ? Math.max(0.05, fx.in.dur) : 0, dout = fx && has(fx.out) ? Math.max(0.05, fx.out.dur) : 0;
    if (din + dout > dur && din + dout > 0) { const k = dur / (din + dout); din *= k; dout *= k; }
    return { din, dout };
  }
  const isTrivial = fx => !fx || (!has(fx.in) && !has(fx.out) && !has(fx.loop));

  // Look of an item at `local` seconds since it started, `dur` long.
  // ox/oy: -1..1 share of the distance that takes it fully off screen (negative = left/up);
  // ry: extra vertical offset as a share of the frame's short side; reveal: share of text typed.
  function state(fx, local, dur) {
    const s = { alpha: 1, scale: 1, ox: 0, oy: 0, ry: 0, reveal: 1 };
    if (isTrivial(fx)) return s;
    const { din, dout } = windows(fx, dur);
    if (din > 0) {
      const p = clamp(local / din, 0, 1), e = easeOut(p);
      switch (fx.in.type) {
        case 'fade': s.alpha *= p; break;
        case 'slideL': s.ox -= 1 - e; break;
        case 'slideR': s.ox += 1 - e; break;
        case 'slideU': s.oy -= 1 - e; break;
        case 'slideD': s.oy += 1 - e; break;
        case 'rise': s.alpha *= p; s.ry += (1 - e) * RISE; break;
        case 'zoom': s.scale *= ZOOM_MIN + (1 - ZOOM_MIN) * e; s.alpha *= p; break;
        case 'pop': s.scale *= Math.max(0, backOut(p)); s.alpha *= clamp(p / POP_FADE, 0, 1); break;
        case 'type': s.reveal = p; break;
      }
    }
    if (dout > 0) {
      const p = clamp((local - (dur - dout)) / dout, 0, 1), e = easeIn(p);
      switch (fx.out.type) {
        case 'fade': s.alpha *= 1 - p; break;
        case 'slideL': s.ox -= e; break;
        case 'slideR': s.ox += e; break;
        case 'slideU': s.oy -= e; break;
        case 'slideD': s.oy += e; break;
        case 'sink': s.alpha *= 1 - p; s.ry += e * RISE; break;
        case 'zoom': s.scale *= 1 - (1 - ZOOM_MIN) * e; s.alpha *= 1 - p; break;
      }
    }
    if (has(fx.loop)) {
      const ph = 2 * Math.PI * Math.max(0, local) / Math.max(0.1, fx.loop.dur);
      if (fx.loop.type === 'pulse') s.scale *= 1 + PULSE * (0.5 - 0.5 * Math.cos(ph));
      else if (fx.loop.type === 'float') s.ry += FLOAT * Math.sin(ph);
    }
    return s;
  }
  // Pixel offsets for a state. (cx, cy): item centre; (rx, ry): half the size that must leave the frame.
  function offsets(s, cx, cy, rx, ry, W, H) {
    const dx = s.ox < 0 ? s.ox * (cx + rx) : s.ox * (W - cx + rx);
    const dy = (s.oy < 0 ? s.oy * (cy + ry) : s.oy * (H - cy + ry)) + s.ry * Math.min(W, H);
    return { dx, dy };
  }

  // The same animation as FFmpeg expressions of t (seconds, item starts at t0).
  // Returns { scale, dx, dy } expressions ('' when constant) and linear alpha ramps for the fade filter.
  function ffmpegExprs(fx, t0, dur, cx, cy, rx, ry, W, H) {
    const out = { scale: '', dx: '', dy: '', fades: [] };
    if (isTrivial(fx)) return out;
    const { din, dout } = windows(fx, dur);
    const short = Math.min(W, H), scale = [], dx = [], dy = [];
    const P = (a, d) => `clip((t-${num(a)})/${num(d)},0,1)`;
    const L = num(cx + rx), R = num(W - cx + rx), U = num(cy + ry), D = num(H - cy + ry);
    if (din > 0) {
      const p = P(t0, din), e = `(1-pow(1-${p},3))`, rest = `(1-${e})`;
      switch (fx.in.type) {
        case 'fade': out.fades.push({ type: 'in', st: t0, d: din }); break;
        case 'slideL': dx.push(`-${L}*${rest}`); break;
        case 'slideR': dx.push(`${R}*${rest}`); break;
        case 'slideU': dy.push(`-${U}*${rest}`); break;
        case 'slideD': dy.push(`${D}*${rest}`); break;
        case 'rise': out.fades.push({ type: 'in', st: t0, d: din }); dy.push(`${num(RISE * short)}*${rest}`); break;
        case 'zoom': out.fades.push({ type: 'in', st: t0, d: din }); scale.push(`(${ZOOM_MIN}+${num(1 - ZOOM_MIN)}*${e})`); break;
        case 'pop': out.fades.push({ type: 'in', st: t0, d: din * POP_FADE }); scale.push(`max(0,1+${num(C3)}*pow(${p}-1,3)+${num(C1)}*pow(${p}-1,2))`); break;
      }
    }
    if (dout > 0) {
      const a = t0 + dur - dout, p = P(a, dout), e = `pow(${p},3)`;
      switch (fx.out.type) {
        case 'fade': out.fades.push({ type: 'out', st: a, d: dout }); break;
        case 'slideL': dx.push(`-${L}*${e}`); break;
        case 'slideR': dx.push(`${R}*${e}`); break;
        case 'slideU': dy.push(`-${U}*${e}`); break;
        case 'slideD': dy.push(`${D}*${e}`); break;
        case 'sink': out.fades.push({ type: 'out', st: a, d: dout }); dy.push(`${num(RISE * short)}*${e}`); break;
        case 'zoom': out.fades.push({ type: 'out', st: a, d: dout }); scale.push(`(1-${num(1 - ZOOM_MIN)}*${e})`); break;
      }
    }
    if (has(fx.loop)) {
      const ph = `2*PI*max(0,t-${num(t0)})/${num(Math.max(0.1, fx.loop.dur))}`;
      if (fx.loop.type === 'pulse') scale.push(`(1+${PULSE}*(0.5-0.5*cos(${ph})))`);
      else if (fx.loop.type === 'float') dy.push(`${num(FLOAT * short)}*sin(${ph})`);
    }
    out.scale = scale.join('*'); out.dx = dx.join('+'); out.dy = dy.join('+');
    return out;
  }
  // scale filter (eval=frame) that resizes a layer by the scale expression; '' when not animated.
  function ffmpegScale(expr) {
    if (!expr) return '';
    const dim = b => `'max(${MIN_SCALE_PX},trunc(${b}*${expr}/2)*2)'`;
    return `scale=w=${dim('iw')}:h=${dim('ih')}:eval=frame`;
  }
  // Moments where an animated item changes look (ranges to sample at every frame for the text layer).
  function animatedRanges(fx, start, dur) {
    if (isTrivial(fx)) return [];
    if (has(fx.loop)) return [[start, start + dur]];
    const { din, dout } = windows(fx, dur), r = [];
    if (din > 0) r.push([start, start + din]);
    if (dout > 0) r.push([start + dur - dout, start + dur]);
    return r;
  }

  /* ---------- Audio fades ---------- */
  // Fade-in and fade-out lengths (a transition overlap forces at least that much), never longer than the item.
  function audioFades(item, dur, minIn = 0, minOut = 0) {
    let fi = Math.max(item.fadeIn || 0, minIn), fo = Math.max(item.fadeOut || 0, minOut);
    if (fi + fo > dur && fi + fo > 0) { const k = dur / (fi + fo); fi *= k; fo *= k; }
    return { fi, fo };
  }
  function gainAt(fades, local, dur) {
    let g = 1;
    if (fades.fi > 0) g = Math.min(g, clamp(local / fades.fi, 0, 1));
    if (fades.fo > 0) g = Math.min(g, clamp((dur - local) / fades.fo, 0, 1));
    return g;
  }

  /* ---------- Transitions on the main track ---------- */
  // The two clips overlap for the transition, so a transition shortens the video by its length.
  // A transition takes at most half of each clip, so a clip's entry and exit never overlap.
  function transLen(tr, durA, durB) {
    if (!tr || !tr.type || tr.type === 'none' || !(durB > 0)) return 0;
    return Math.max(0, Math.min(tr.dur || DEFAULTS.trans, durA / 2, durB / 2));
  }
  // durs[i]: clip lengths; trans[i]: transition from clip i to clip i+1 (or null).
  function layout(durs, trans) {
    const starts = [], ds = [];
    let s = 0;
    for (let i = 0; i < durs.length; i++) {
      starts.push(s);
      const d = i + 1 < durs.length ? transLen(trans[i], durs[i], durs[i + 1]) : 0;
      ds.push(d);
      s += durs[i] - d;
    }
    const n = durs.length;
    return { starts, ds, total: n ? starts[n - 1] + durs[n - 1] : 0 };
  }

  // Draws the transition frame at progress P (1 → 0) from canvas a (outgoing) to b (incoming) on g.
  // tmp and small are scratch canvases.
  function drawTransition(g, type, P, a, b, W, H, tmp, small) {
    const q = 1 - P;
    const add = (src, w, dx = 0, dy = 0) => { if (w > 0.001) { g.globalAlpha = w; g.drawImage(src, dx, dy, W, H); } };
    g.save();
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    switch (type) {
      case 'fadeblack': case 'fadewhite': {
        const wa = P * smoothstep(0.8, 1, P), wb = (1 - P) * (1 - smoothstep(0.2, 1, P));
        g.globalCompositeOperation = 'lighter';
        if (type === 'fadewhite') { g.globalAlpha = clamp(1 - wa - wb, 0, 1); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); }
        add(a, wa); add(b, wb);
        break;
      }
      case 'slideleft': g.drawImage(a, -q * W, 0, W, H); g.drawImage(b, P * W, 0, W, H); break;
      case 'slideright': g.drawImage(a, q * W, 0, W, H); g.drawImage(b, -P * W, 0, W, H); break;
      case 'slideup': g.drawImage(a, 0, -q * H, W, H); g.drawImage(b, 0, P * H, W, H); break;
      case 'slidedown': g.drawImage(a, 0, q * H, W, H); g.drawImage(b, 0, -P * H, W, H); break;
      case 'wipeleft': case 'wiperight': case 'wipeup': case 'wipedown': {
        g.drawImage(a, 0, 0, W, H);
        const r = { wipeleft: [P * W, 0, q * W, H], wiperight: [0, 0, q * W, H], wipeup: [0, P * H, W, q * H], wipedown: [0, 0, W, q * H] }[type];
        g.beginPath(); g.rect(...r); g.clip(); g.drawImage(b, 0, 0, W, H);
        break;
      }
      case 'circleopen': {
        // Weight of the outgoing clip: smoothstep(dist / halfDiagonal + (P - 0.5) * 3).
        g.drawImage(a, 0, 0, W, H);
        const z = Math.hypot(W / 2, H / 2), p = (P - 0.5) * 3, t = tmp.getContext('2d');
        if (tmp.width !== W || tmp.height !== H) { tmp.width = W; tmp.height = H; }
        t.globalCompositeOperation = 'copy'; t.drawImage(b, 0, 0, W, H);
        const grad = t.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, z);
        for (let k = 0; k <= 20; k++) grad.addColorStop(k / 20, `rgba(0,0,0,${1 - smoothstep(0, 1, k / 20 + p)})`);
        t.globalCompositeOperation = 'destination-in'; t.fillStyle = grad; t.fillRect(0, 0, W, H);
        t.globalCompositeOperation = 'source-over';
        g.drawImage(tmp, 0, 0);
        break;
      }
      case 'zoomin': {
        const zf = smoothstep(0.5, 1, P), pz = smoothstep(0, 0.5, P);
        g.globalCompositeOperation = 'lighter';
        add(b, 1 - pz);
        // The outgoing clip is magnified by 1/zf around the centre while it fades out.
        if (zf > 0.001 && pz > 0.001) { const k = 1 / zf; g.globalAlpha = pz; g.drawImage(a, (W - W * k) / 2, (H - H * k) / 2, W * k, H * k); }
        break;
      }
      case 'pixelize': {
        const d = Math.min(P, 1 - P), dist = Math.ceil(d * 50) / 50, sq = 2 * dist * Math.min(W, H) / 20;
        const t = tmp.getContext('2d');
        if (tmp.width !== W || tmp.height !== H) { tmp.width = W; tmp.height = H; }
        // tmp = a·P + b·(1-P), then sampled in blocks that are largest halfway through.
        t.globalCompositeOperation = 'copy'; t.globalAlpha = P; t.drawImage(a, 0, 0, W, H);
        t.globalCompositeOperation = 'lighter'; t.globalAlpha = 1 - P; t.drawImage(b, 0, 0, W, H);
        t.globalCompositeOperation = 'source-over'; t.globalAlpha = 1;
        if (sq > 1.5) {
          const sw = Math.max(1, Math.round(W / sq)), sh = Math.max(1, Math.round(H / sq)), s = small.getContext('2d');
          if (small.width !== sw || small.height !== sh) { small.width = sw; small.height = sh; }
          s.imageSmoothingEnabled = false; s.drawImage(tmp, 0, 0, sw, sh);
          g.imageSmoothingEnabled = false; g.drawImage(small, 0, 0, W, H);
        } else g.drawImage(tmp, 0, 0);
        break;
      }
      default: // 'fade'
        g.globalCompositeOperation = 'lighter';
        add(a, P); add(b, 1 - P);
    }
    g.restore();
  }

  // FFmpeg 'enable' option for a layer shown during `spans` ([start, end] seconds). FFmpeg rejects
  // expressions with a few hundred terms ("Cannot allocate memory"), so above `max` spans the
  // closest ones are joined: blending a layer that is empty for a moment changes nothing visible.
  function enableExpr(spans, max = 60) {
    let s = spans.filter(([a, b]) => b > a).map(([a, b]) => [a, b]).sort((p, q) => p[0] - q[0]);
    const joined = [];
    for (const x of s) { const p = joined[joined.length - 1]; if (p && x[0] <= p[1]) p[1] = Math.max(p[1], x[1]); else joined.push(x); }
    s = joined;
    while (s.length > max) {
      let k = 0;
      for (let i = 1; i < s.length - 1; i++) if (s[i + 1][0] - s[i][1] < s[k + 1][0] - s[k][1]) k = i;
      s.splice(k, 2, [s[k][0], s[k + 1][1]]);
    }
    return s.map(([a, b]) => `between(t,${num(a)},${num(b)})`).join('+');
  }

  // Older projects stored one fixed-length text entry animation in `anim`.
  function fromLegacyAnim(anim) {
    switch (anim) {
      case 'fade': return { in: { type: 'fade', dur: 0.45 }, out: { type: 'fade', dur: 0.35 }, loop: { type: 'none', dur: DEFAULTS.loop } };
      case 'pop': return { in: { type: 'pop', dur: 0.45 }, out: { type: 'none', dur: DEFAULTS.out }, loop: { type: 'none', dur: DEFAULTS.loop } };
      case 'subir': return { in: { type: 'rise', dur: 0.45 }, out: { type: 'none', dur: DEFAULTS.out }, loop: { type: 'none', dur: DEFAULTS.loop } };
      case 'escribir': return { in: { type: 'type', dur: 1.2 }, out: { type: 'none', dur: DEFAULTS.out }, loop: { type: 'none', dur: DEFAULTS.loop } };
      default: return null;
    }
  }
  const empty = () => ({ in: { type: 'none', dur: DEFAULTS.in }, out: { type: 'none', dur: DEFAULTS.out }, loop: { type: 'none', dur: DEFAULTS.loop } });

  return { IN, OUT, LOOP, TRANS, DEFAULTS, RISE, FLOAT, PULSE, ZOOM_MIN, easeOut, easeIn, backOut, smoothstep,
    windows, isTrivial, state, offsets, ffmpegExprs, ffmpegScale, animatedRanges, audioFades, gainAt,
    transLen, layout, drawTransition, enableExpr, fromLegacyAnim, empty };
});
