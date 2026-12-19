// Reframing math for "Dividir en clips": fit, centre crop and speaker tracking. Pure functions,
// shared by the live preview, the FFmpeg export and the tests. The video is never stretched.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TijeraReframe = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const FORMATS = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080] };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // Whole source inside the target ("Ajustar"), never cropped. valign: 'top' | 'center' | 'bottom'.
  function fitPlacement(srcW, srcH, dstW, dstH, valign) {
    const k = Math.min(dstW / srcW, dstH / srcH);
    const w = srcW * k, h = srcH * k;
    const y = valign === 'top' ? 0 : valign === 'bottom' ? dstH - h : (dstH - h) / 2;
    return { x: (dstW - w) / 2, y, w, h };
  }

  // Largest window with the target's aspect ratio inside the source, centred on (cx, cy) in 0..1.
  function cropWindow(srcW, srcH, dstW, dstH, cx = 0.5, cy = 0.5) {
    const a = dstW / dstH;
    let w = srcW, h = srcW / a;
    if (h > srcH) { h = srcH; w = srcH * a; }
    const x = clamp(cx * srcW - w / 2, 0, srcW - w);
    const y = clamp(cy * srcH - h / 2, 0, srcH - h);
    return { x, y, w, h };
  }

  // How far the crop centre can move horizontally (0..1) before the window leaves the source.
  function cropLimits(srcW, srcH, dstW, dstH) {
    const { w } = cropWindow(srcW, srcH, dstW, dstH);
    const half = w / 2 / srcW;
    return { min: half, max: 1 - half };
  }

  // faces: [{ x, y, w, h }] normalized 0..1. 'largest' by default; 'left'/'right' pick by position.
  function selectFace(faces, target) {
    if (!faces || !faces.length) return null;
    const cx = f => f.x + f.w / 2;
    if (target === 'left') return faces.reduce((a, b) => (cx(b) < cx(a) ? b : a));
    if (target === 'right') return faces.reduce((a, b) => (cx(b) > cx(a) ? b : a));
    return faces.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
  }

  const TRACK_DEFAULTS = {
    target: 'largest',
    holdGap: 1.0,     // s: keep the last position through short detection gaps
    deadZone: 0.05,   // fraction of the frame width that never moves the crop
    tau: 0.45,        // s: smoothing time constant (larger = calmer)
    maxSpeed: 0.5,    // frame widths per second, caps fast pans and speaker switches
    fallback: 0.5,    // centre crop where nobody is found
    min: 0, max: 1    // crop centre limits (see cropLimits)
  };

  // samples: [{ t, faces }] sorted by time -> keyframes [{ t, cx, found }] with a smooth, calm path.
  function smoothTrack(samples, options) {
    const o = { ...TRACK_DEFAULTS, ...(options || {}) };
    if (!samples || !samples.length) return [];
    // 1. Raw target per sample, filling gaps: short gaps hold, long gaps fall back to the centre.
    let lastSeen = null, lastT = -Infinity;
    const raw = samples.map(s => {
      const f = selectFace(s.faces, o.target);
      if (f) { lastSeen = f.x + f.w / 2; lastT = s.t; return { t: s.t, v: lastSeen, found: true }; }
      const hold = lastSeen != null && s.t - lastT <= o.holdGap;
      return { t: s.t, v: hold ? lastSeen : o.fallback, found: false };
    });
    // 2. Dead zone: small moves of the subject do not move the target.
    let desired = clamp(raw[0].v, o.min, o.max);
    const want = raw.map(r => {
      const v = clamp(r.v, o.min, o.max);
      if (Math.abs(v - desired) > o.deadZone) desired = v;
      return desired;
    });
    // 3. Exponential smoothing with a speed cap: no jitter, eased transitions between speakers.
    let s = want[0];
    return raw.map((r, i) => {
      if (i > 0) {
        const dt = Math.max(1e-3, r.t - raw[i - 1].t);
        let step = (want[i] - s) * (1 - Math.exp(-dt / o.tau));
        const cap = o.maxSpeed * dt;
        step = clamp(step, -cap, cap);
        s += step;
      }
      return { t: r.t, cx: clamp(s, o.min, o.max), found: r.found };
    });
  }

  // Crop centre at time t (linear between keyframes, held at the ends).
  function centerAt(keyframes, t, fallback = 0.5) {
    if (!keyframes || !keyframes.length) return fallback;
    if (t <= keyframes[0].t) return keyframes[0].cx;
    const last = keyframes[keyframes.length - 1];
    if (t >= last.t) return last.cx;
    let lo = 0, hi = keyframes.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (keyframes[m].t <= t) lo = m; else hi = m; }
    const a = keyframes[lo], b = keyframes[hi], k = (t - a.t) / (b.t - a.t || 1);
    return a.cx + (b.cx - a.cx) * k;
  }

  // FFmpeg sendcmd script that moves `crop@trk` along the track. clipStart: source time where the clip begins.
  function cropCommands(keyframes, clipStart, clipDur, srcW, srcH, dstW, dstH, rate = 10) {
    const lines = [];
    for (let i = 0; i <= Math.ceil(clipDur * rate); i++) {
      const t = Math.min(clipDur, i / rate);
      const win = cropWindow(srcW, srcH, dstW, dstH, centerAt(keyframes, clipStart + t));
      lines.push(`${t.toFixed(2)} crop@trk x ${Math.round(win.x)};`);
    }
    return lines.join('\n') + '\n';
  }

  // Vertical centres (0..1) for the title and the subtitles. Keeps both inside each format's safe
  // area (vertical apps cover the bottom ~20 %) and keeps them from colliding.
  function layoutFor(format, titlePos) {
    const L = {
      '9:16': { top: 0.13, center: 0.42, bottom: 0.66, cap: 0.70, capAboveTitle: 0.55 },
      '16:9': { top: 0.12, center: 0.50, bottom: 0.84, cap: 0.84, capAboveTitle: 0.70 },
      '1:1': { top: 0.12, center: 0.50, bottom: 0.82, cap: 0.82, capAboveTitle: 0.66 }
    }[format] || null;
    if (!L) throw new Error('Formato desconocido: ' + format);
    const titleY = L[titlePos] != null ? L[titlePos] : L.top;
    const capY = titlePos === 'bottom' ? L.capAboveTitle : L.cap;
    return { titleY, capY };
  }

  return { FORMATS, fitPlacement, cropWindow, cropLimits, selectFace, smoothTrack, centerAt, cropCommands, layoutFor, TRACK_DEFAULTS };
});
