(() => {
'use strict';
window.addEventListener('unhandledrejection', e => console.error('Unhandled:', e.reason && e.reason.stack || e.reason));
window.addEventListener('error', e => console.error('Error:', e.error && e.error.stack || e.message));
const $ = s => document.querySelector(s);
const FPS = 30, LABEL_W = 64, X0 = LABEL_W + 12, SR = 16000;
const DIMS = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1080, 1080] };
const LIMITS = { over: 8, text: 3, audio: 5, cap: 1, main: 1 };
const ROW_H = { cap: 26, text: 28, over: 40, main: 54, audio: 30 };
const cv = $('#cv'), previewCtx = cv.getContext('2d');
let ctx = previewCtx; // swapped to an offscreen context while rendering export graphics
const bcv = document.createElement('canvas'), bctx = bcv.getContext('2d');
const tlInner = $('#tl-inner'), tlScroll = $('#tl-scroll'), mediaBox = $('#media-box');
const desktop = window.tijera || null;
let WS = null;   // open workspace (its library is shared by all its videos)
let PROJ = null; // open video project, null while the home screen shows

const S = {
  aspect: '16:9', clips: [], overlays: [], texts: [], captions: [], audio: [],
  capStyle: { preset: 'karaoke', x: 0.5, y: 0.8, size: 0.065, hl: true, hlColor: '#f2b134', upper: true },
  t: 0, playing: false, sel: null, pps: 60
};
const assets = new Map();      // id -> asset (main-track and audio-track media element lives here)
const clipMedia = new Map();   // overlay/audio clip id -> { el, gain } (own element so clips can play side by side)
const genCanvases = new Map(); // draw target per generated layer
let seq = 0;
const nid = p => p + (++seq).toString(36) + Math.random().toString(36).slice(2, 6);
let dirty = true, hits = [], guides = null, exporting = false, rendering = false, actx = null, exportDest = null;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n, l = 2) => String(n).padStart(l, '0');
const tc = t => { const f = Math.max(0, Math.floor(t * FPS + 1e-6)); return `${pad(Math.floor(f / (60 * FPS)))}:${pad(Math.floor(f / FPS) % 60)}:${pad(f % FPS)}`; };
const secs = t => (Math.round(t * 10) / 10).toFixed(1).replace('.', ',') + ' s';
const pct = v => Math.round(v * 100) + '%';

/* ---------- Generated sample clips ---------- */
const GENS = {
  cuenta: { name: 'Cuenta regresiva', draw(c, W, H, t) {
    c.fillStyle = '#2a2622'; c.fillRect(0, 0, W, H);
    const cx = W / 2, cy = H / 2, r = Math.min(W, H) * 0.36;
    const n = Math.max(1, 3 - Math.floor(t)), f = t % 1;
    c.fillStyle = '#3d362f'; c.beginPath(); c.moveTo(cx, cy);
    c.arc(cx, cy, Math.max(W, H), -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2); c.closePath(); c.fill();
    c.strokeStyle = '#d9cfbf'; c.lineWidth = Math.max(2, W / 400);
    c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.arc(cx, cy, r * 0.82, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.moveTo(0, cy); c.lineTo(W, cy); c.moveTo(cx, 0); c.lineTo(cx, H); c.stroke();
    c.fillStyle = '#f1e8d8'; c.font = `800 ${r * 1.1}px "Bricolage Grotesque", sans-serif`;
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(String(n), cx, cy + r * 0.05);
    c.fillStyle = 'rgba(255,255,255,0.06)';
    for (let i = 0; i < 60; i++) {
      const x = (Math.sin(i * 91.7 + t * 37) * 0.5 + 0.5) * W, y = (Math.cos(i * 47.3 + t * 53) * 0.5 + 0.5) * H;
      c.fillRect(x, y, 2, 2);
    }
  } },
  aurora: { name: 'Aurora', draw(c, W, H, t) {
    c.fillStyle = '#0b1022'; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'lighter';
    const R = Math.max(W, H) * 0.55;
    [['rgba(64,200,190,0.55)', 0.3, 0.4, 0.7], ['rgba(140,90,230,0.5)', 0.7, 0.5, 1.1], ['rgba(242,177,52,0.35)', 0.5, 0.78, 0.5]]
      .forEach(([col, bx, by, sp], i) => {
        const x = W * (bx + 0.18 * Math.sin(t * sp + i)), y = H * (by + 0.14 * Math.cos(t * sp * 0.8 + i * 2));
        const g = c.createRadialGradient(x, y, 0, x, y, R);
        g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = g; c.fillRect(0, 0, W, H);
      });
    c.globalCompositeOperation = 'source-over';
  } },
  atardecer: { name: 'Atardecer', draw(c, W, H, t) {
    const hz = H * 0.62;
    const sky = c.createLinearGradient(0, 0, 0, hz);
    sky.addColorStop(0, '#1d1238'); sky.addColorStop(1, '#e2615a');
    c.fillStyle = sky; c.fillRect(0, 0, W, hz);
    const r = Math.min(W, H) * 0.22, sy = hz - r * 0.15 - Math.min(t, 6) * H * 0.012;
    c.save(); c.beginPath(); c.rect(0, 0, W, hz); c.clip();
    const sun = c.createLinearGradient(0, sy - r, 0, sy + r);
    sun.addColorStop(0, '#ffd36b'); sun.addColorStop(1, '#ff7a59');
    c.fillStyle = sun; c.beginPath(); c.arc(W / 2, sy, r, 0, Math.PI * 2); c.fill();
    c.fillStyle = sky;
    for (let i = 0; i < 5; i++) c.fillRect(W / 2 - r, sy + r * 0.12 + i * r * 0.17, 2 * r, r * 0.035 * (i + 1));
    c.restore();
    c.fillStyle = '#160d26'; c.fillRect(0, hz, W, H - hz);
    c.strokeStyle = 'rgba(255,110,170,0.7)'; c.lineWidth = Math.max(1.5, W / 600);
    for (let i = -12; i <= 12; i++) { c.beginPath(); c.moveTo(W / 2 + i * W * 0.02, hz); c.lineTo(W / 2 + i * W * 0.16, H); c.stroke(); }
    const off = (t * 0.6) % 1;
    for (let k = 0; k < 10; k++) { const p = (k + off) / 10, y = hz + (H - hz) * p * p; c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); }
  } }
};

const FILTERS = {
  original: { label: 'Original', f: '' },
  bn: { label: 'B/N', f: 'grayscale(1) contrast(1.08)' },
  calido: { label: 'Cálido', f: 'sepia(0.28) saturate(1.3) hue-rotate(-10deg)' },
  frio: { label: 'Frío', f: 'saturate(0.9) hue-rotate(14deg) brightness(1.03)' },
  vintage: { label: 'Vintage', f: 'sepia(0.55) contrast(0.88) brightness(1.06) saturate(0.85)' },
  vivido: { label: 'Vívido', f: 'saturate(1.65) contrast(1.12)' }
};
const { F_DISPLAY, F_BODY, F_MONO, TSTYLES, CAP_PRESETS } = window.TijeraDraw;
const COLORS = ['#ffffff', '#111111', '#f2b134', '#7ef2e4', '#ff6b8b', '#9be37a'];
const HL_COLORS = ['#f2b134', '#9be37a', '#7ef2e4', '#ff6b8b', '#b99cff'];
const ANIMS = [['none', 'Ninguna'], ['fade', 'Aparecer'], ['pop', 'Pop'], ['subir', 'Subir'], ['escribir', 'Escribir']];
const TF_MAIN = () => ({ x: 0.5, y: 0.5, s: 1, r: 0 });
const TF_OVER = () => ({ x: 0.7, y: 0.32, s: 0.45, r: 0 });

/* ---------- Model helpers ---------- */
const FX = window.TijeraFX;
const clipDur = c => (c.out - c.in) / c.speed;
// A transition overlaps the end of a clip with the start of the next, so it shortens the video.
const mainLayout = () => FX.layout(S.clips.map(clipDur), S.clips.map(c => c.trans));
const mainTotal = () => mainLayout().total;
const startOfClip = id => { const i = S.clips.findIndex(c => c.id === id); return i < 0 ? 0 : mainLayout().starts[i]; };
// din: overlap with the previous clip (its transition in), dout: with the next one.
const mainInfo = (i, L) => ({ clip: S.clips[i], start: L.starts[i], dur: clipDur(S.clips[i]), index: i, din: i ? L.ds[i - 1] : 0, dout: L.ds[i] });
function span(type, it) {
  if (type === 'main') return { start: startOfClip(it.id), dur: clipDur(it) };
  if (type === 'over') return { start: it.start, dur: clipDur(it) };
  if (type === 'audio') return { start: it.start, dur: it.out - it.in };
  return { start: it.start, dur: it.dur };
}
const totalDur = () => Math.max(mainTotal(),
  ...S.overlays.map(o => o.start + clipDur(o)), ...S.texts.map(x => x.start + x.dur),
  ...S.captions.map(x => x.start + x.dur), ...S.audio.map(a => a.start + a.out - a.in), 0);
// The clip in charge at t. During a transition that is the incoming clip; see transFrom for the other.
function mainAt(t) {
  const L = mainLayout(), n = S.clips.length;
  for (let i = 0; i < n; i++) {
    const end = i + 1 < n ? L.starts[i + 1] : L.starts[i] + clipDur(S.clips[i]);
    if (t >= L.starts[i] && t < end) return mainInfo(i, L);
  }
  return null;
}
// The outgoing clip while the transition into m plays, with xfade progress P (1 → 0).
function transFrom(m, t) {
  if (!m || !(m.din > 0)) return null;
  const k = (t - m.start) / m.din;
  if (k >= 1) return null;
  const p = mainInfo(m.index - 1, mainLayout());
  return { ...p, P: 1 - Math.max(0, k), type: p.clip.trans.type };
}
// A clip entered through a transition plays from its own element: during the overlap the
// outgoing clip may be showing another moment of the same file.
function mainHolder(m) {
  const a = assets.get(m.clip.assetId);
  if (!a || a.kind !== 'video') return null;
  return m.din > 0 ? clipMediaFor({ id: 'tx-' + m.clip.id, assetId: m.clip.assetId }) : a;
}
const mainGain = (m, t) => FX.gainAt(FX.audioFades(m.clip, m.dur, m.din, m.dout), t - m.start, m.dur);
const itemGain = (it, local, dur) => FX.gainAt(FX.audioFades(it, dur), local, dur);
const active = (type, it, t = S.t) => { const s = span(type, it); return t >= s.start && t < s.start + s.dur; };
const LISTS = { main: 'clips', over: 'overlays', text: 'texts', cap: 'captions', audio: 'audio' };
const listOf = type => S[LISTS[type]];
const findItem = (type, id) => listOf(type).find(x => x.id === id);
const maxOut = a => (a.kind === 'video' || a.kind === 'audio') ? a.duration : 60;
function getSel() {
  if (!S.sel) return null;
  const it = findItem(S.sel.type, S.sel.id);
  if (!it) S.sel = null;
  return it || null;
}
const isVisual = type => type === 'main' || type === 'over';
function posOf(type, it) { return isVisual(type) ? it.tf : type === 'cap' ? S.capStyle : it; }
function scaleGet(type, it) { return isVisual(type) ? it.tf.s : type === 'cap' ? S.capStyle.size : it.size; }
/* ---------- Tracks (layers within a kind) ---------- */
const trackOf = it => it.track || 0;
const overlapsSpan = (a0, a1, b0, b1) => a0 < b1 - 1e-3 && b0 < a1 - 1e-3;
function trackFree(kind, track, start, dur, except) {
  return !listOf(kind).some(o => o !== except && trackOf(o) === track && overlapsSpan(start, start + dur, span(kind, o).start, span(kind, o).start + span(kind, o).dur));
}
// First track with room for [start, start+dur], trying `prefer` first; -1 when every track is busy.
function freeTrack(kind, start, dur, except, prefer = 0) {
  if (trackFree(kind, prefer, start, dur, except)) return prefer;
  for (let t = 0; t < LIMITS[kind]; t++) if (trackFree(kind, t, start, dur, except)) return t;
  return -1;
}
function trackCount(kind) {
  return clamp(listOf(kind).reduce((m, x) => Math.max(m, trackOf(x) + 1), 1), 1, LIMITS[kind]);
}
// Remove empty tracks so lanes stay packed, keeping relative order.
function compactTracks() {
  for (const kind of ['over', 'text', 'audio']) {
    const used = [...new Set(listOf(kind).map(trackOf))].sort((a, b) => a - b);
    listOf(kind).forEach(x => { x.track = used.indexOf(trackOf(x)); });
  }
}
const LIMIT_MSG = {
  over: 'Ya hay 8 capas ocupadas en ese momento. Mueve el cabezal o acorta otro clip.',
  text: 'Ya hay 3 textos al mismo tiempo. Mueve el cabezal o acorta otro texto.',
  audio: 'Ya hay 5 pistas de audio sonando en ese momento.'
};
function scaleSet(type, it, v) {
  if (isVisual(type)) it.tf.s = clamp(v, 0.05, 4);
  else if (type === 'cap') S.capStyle.size = clamp(v, 0.025, 0.16);
  else it.size = clamp(v, 0.02, 0.3);
}

/* ---------- Undo ---------- */
const undoStack = [];
const snap = () => JSON.stringify({ clips: S.clips, overlays: S.overlays, texts: S.texts, captions: S.captions, audio: S.audio, aspect: S.aspect, capStyle: S.capStyle });
function pushUndo() {
  const s = snap();
  if (undoStack[undoStack.length - 1] !== s) undoStack.push(s);
  if (undoStack.length > 100) undoStack.shift();
}
function undo() {
  const cur = snap();
  while (undoStack.length) {
    const s = undoStack.pop();
    if (s !== cur) {
      Object.assign(S, JSON.parse(s));
      S.t = clamp(S.t, 0, totalDur());
      getSel(); renderAll(); syncCapControls();
      return;
    }
  }
  toast('No hay nada que deshacer');
}

/* ---------- Audio routing (volume and export) ---------- */
function ensureAudio() {
  if (!actx) {
    try {
      actx = new AudioContext();
      exportDest = actx.createMediaStreamDestination();
      assets.forEach(attachAudio); clipMedia.forEach(attachAudio);
    } catch (e) { actx = null; }
  }
  if (actx && actx.state === 'suspended') actx.resume().catch(() => {});
}
function attachAudio(h) {
  if (!actx || h.gain || !h.el) return;
  try {
    const src = actx.createMediaElementSource(h.el), g = actx.createGain();
    src.connect(g); g.connect(actx.destination); g.connect(exportDest);
    h.gain = g;
  } catch (e) {}
}
function setVol(h, v) {
  if (h.gain) { h.gain.gain.value = v; if (h.el.volume !== 1) h.el.volume = 1; }
  else h.el.volume = clamp(v, 0, 1);
}
function clipMediaFor(item) {
  const a = assets.get(item.assetId);
  if (!a || (a.kind !== 'video' && a.kind !== 'audio')) return null;
  let h = clipMedia.get(item.id);
  if (!h) {
    const el = document.createElement(a.kind);
    el.preload = 'auto'; el.playsInline = true; el.src = a.url;
    el.addEventListener('seeked', () => { dirty = true; });
    el.addEventListener('loadeddata', () => { dirty = true; });
    mediaBox.appendChild(el);
    h = { el, gain: null };
    attachAudio(h);
    clipMedia.set(item.id, h);
  }
  return h;
}

/* ---------- Media sync ---------- */
function syncMedia() {
  const want = new Map();
  const m = mainAt(S.t);
  const playMain = x => {
    const h = mainHolder(x);
    if (h && !want.has(h)) want.set(h, { target: x.clip.in + (S.t - x.start) * x.clip.speed, rate: x.clip.speed, vol: x.clip.volume * mainGain(x, S.t) });
  };
  if (m) {
    playMain(m);
    const p = transFrom(m, S.t);
    if (p) playMain(p);
    // Have the next clip's element waiting on its first frame before its transition starts.
    if (m.dout > 0 && m.index + 1 < S.clips.length) {
      const nx = mainInfo(m.index + 1, mainLayout()), h = mainHolder(nx);
      if (h && nx.start - S.t < 2 && !want.has(h)) want.set(h, { target: nx.clip.in, rate: nx.clip.speed, vol: 0, idle: true });
    }
  }
  for (const ov of S.overlays) {
    if (!active('over', ov)) continue;
    const h = clipMediaFor(ov);
    if (h) want.set(h, { target: ov.in + (S.t - ov.start) * ov.speed, rate: ov.speed, vol: ov.volume * itemGain(ov, S.t - ov.start, clipDur(ov)) });
  }
  for (const au of S.audio) {
    if (!active('audio', au)) continue;
    const h = clipMediaFor(au);
    if (h) want.set(h, { target: au.in + (S.t - au.start), rate: 1, vol: au.volume * itemGain(au, S.t - au.start, au.out - au.in) });
  }
  const holders = [...assets.values(), ...clipMedia.values()];
  for (const h of holders) {
    const el = h.el;
    if (!el) continue;
    const w = want.get(h);
    if (!w || w.idle) {
      if (!el.paused) el.pause();
      if (w && !el.seeking && Math.abs(el.currentTime - w.target) > 0.02) el.currentTime = w.target;
      continue;
    }
    if (el.playbackRate !== w.rate) el.playbackRate = w.rate;
    setVol(h, w.vol);
    if (S.playing) {
      if (el.paused) {
        if (Math.abs(el.currentTime - w.target) > 0.05) el.currentTime = w.target;
        el.play().catch(() => {});
      } else if (!el.seeking && Math.abs(el.currentTime - w.target) > 0.35) el.currentTime = w.target;
    } else {
      if (!el.paused) el.pause();
      if (!el.seeking && Math.abs(el.currentTime - w.target) > 0.02) el.currentTime = w.target;
    }
  }
}

/* ---------- Rendering ---------- */
function filterOf(c) {
  let f = (FILTERS[c.filter] || FILTERS.original).f;
  if (c.adj.b !== 1) f += ` brightness(${c.adj.b})`;
  if (c.adj.c !== 1) f += ` contrast(${c.adj.c})`;
  if (c.adj.s !== 1) f += ` saturate(${c.adj.s})`;
  return f.trim() || 'none';
}
function genCanvas(key, W, H) {
  let c = genCanvases.get(key);
  if (!c) { c = document.createElement('canvas'); genCanvases.set(key, c); }
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  return c;
}
// Returns {src, sw, sh}, null (nothing to draw) or 'wait' (video frame not decoded yet).
function sourceFor(a, local, el, key, W, H) {
  if (a.kind === 'video') {
    if (!el || el.readyState < 2) return 'wait';
    return { src: el, sw: el.videoWidth, sh: el.videoHeight };
  }
  if (a.kind === 'image') return { src: a.img, sw: a.img.naturalWidth, sh: a.img.naturalHeight };
  if (a.kind === 'gen') {
    const c = genCanvas(key, W, H);
    GENS[a.gen].draw(c.getContext('2d'), W, H, local);
    return { src: c, sw: W, sh: H };
  }
  return null;
}
// st: animation state from FX.state (entry, exit, continuous effect), optional.
function drawVisual(type, id, s, tf, filter, opacity, W, H, st) {
  const k = Math.min(W / s.sw, H / s.sh) * tf.s;
  let dw = s.sw * k, dh = s.sh * k, cx = tf.x * W, cy = tf.y * H;
  if (st) {
    const r = Math.hypot(dw, dh) / 2, o = FX.offsets(st, cx, cy, r, r, W, H);
    cx += o.dx; cy += o.dy; dw *= st.scale; dh *= st.scale; opacity *= st.alpha;
  }
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(cx, cy); ctx.rotate(tf.r * Math.PI / 180);
  ctx.filter = filter;
  ctx.drawImage(s.src, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
  hits.push({ type, id, cx, cy, w: dw, h: dh, r: tf.r });
}
function drawFrame() {
  const [W, H] = DIMS[S.aspect];
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; fitCanvas(); }
  let m = mainAt(S.t);
  const mt = mainTotal();
  if (!m && S.clips.length && Math.abs(S.t - mt) < 1e-3) m = mainAt(mt - 1e-3);
  const p = transFrom(m, S.t);
  let ms = null, ps = null;
  if (m) { ms = mainSource(m, 'main', W, H); if (ms === 'wait') return false; }
  if (p) { ps = mainSource(p, 'mainprev', W, H); if (ps === 'wait') return false; }
  hits = [];
  ctx.save();
  ctx.filter = 'none'; ctx.globalAlpha = 1;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  ctx.restore();
  if (m) {
    if (!p && FX.isTrivial(m.clip.fx)) drawMain(m, ms, W, H);
    else {
      // Each clip is drawn whole (with its own animation), then the two are blended like FFmpeg's xfade.
      const b = mainLayer(m, ms, W, H, 'b');
      if (p) FX.drawTransition(ctx, p.type, p.P, mainLayer(p, ps, W, H, 'a'), b, W, H, scratch('tmp'), scratch('small'));
      else ctx.drawImage(b, 0, 0);
    }
  }
  for (const ov of byTrack(S.overlays)) {
    if (!active('over', ov)) continue;
    const a = assets.get(ov.assetId), h = clipMediaFor(ov);
    const s = sourceFor(a, ov.in + (S.t - ov.start) * ov.speed, h && h.el, 'over-' + ov.id, W, H);
    const st = FX.isTrivial(ov.fx) ? null : FX.state(ov.fx, S.t - ov.start, clipDur(ov));
    if (s && s !== 'wait' && s.sw && s.sh) drawVisual('over', ov.id, s, ov.tf, filterOf(ov), ov.opacity, W, H, st);
  }
  if (WS && S.brand !== false) drawLogo(W, H, tplOf(WS).logo);
  drawGraphics(W, H);
  if (!exporting) drawSelection(W, H);
  return true;
}
function mainSource(m, key, W, H) {
  const h = mainHolder(m);
  return sourceFor(assets.get(m.clip.assetId), m.clip.in + (S.t - m.start) * m.clip.speed, h ? h.el : null, key, W, H);
}
// A main-track clip fills the frame; when it does not, a blurred copy of itself fills the rest.
function drawMain(m, ms, W, H) {
  if (!ms || !ms.sw || !ms.sh) return;
  const f = filterOf(m.clip), tf = m.clip.tf;
  const fills = Math.abs(W / H - ms.sw / ms.sh) < 0.02 && tf.s >= 1 && tf.r === 0 && tf.x === 0.5 && tf.y === 0.5;
  if (!fills) {
    const bw = 40, bh = Math.max(1, Math.round(40 * H / W));
    if (bcv.width !== bw || bcv.height !== bh) { bcv.width = bw; bcv.height = bh; }
    const k = Math.max(bw / ms.sw, bh / ms.sh);
    bctx.drawImage(ms.src, (bw - ms.sw * k) / 2, (bh - ms.sh * k) / 2, ms.sw * k, ms.sh * k);
    ctx.save();
    ctx.filter = f; ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bcv, 0, 0, W, H);
    ctx.filter = 'none'; ctx.fillStyle = 'rgba(0,0,0,0.38)'; ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  drawVisual('main', m.clip.id, ms, tf, f, 1, W, H);
}
const scratchCanvases = new Map();
function scratch(key, W, H) {
  let c = scratchCanvases.get(key);
  if (!c) { c = document.createElement('canvas'); scratchCanvases.set(key, c); }
  if (W && (c.width !== W || c.height !== H)) { c.width = W; c.height = H; }
  return c;
}
// One main-track clip as a full frame, with its animation applied over black.
function mainLayer(m, ms, W, H, key) {
  const raw = scratch('raw' + key, W, H), g = raw.getContext('2d'), saved = ctx;
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  ctx = g;
  try { drawMain(m, ms, W, H); } finally { ctx = saved; }
  if (FX.isTrivial(m.clip.fx)) return raw;
  const out = scratch('fx' + key, W, H), o = out.getContext('2d');
  const st = FX.state(m.clip.fx, S.t - m.start, m.dur), d = FX.offsets(st, W / 2, H / 2, W / 2, H / 2, W, H);
  o.save();
  o.fillStyle = '#000'; o.fillRect(0, 0, W, H);
  o.globalAlpha = st.alpha;
  o.translate(W / 2 + d.dx, H / 2 + d.dy); o.scale(st.scale, st.scale);
  if (st.alpha > 0.001 && st.scale > 0.001) o.drawImage(raw, -W / 2, -H / 2);
  o.restore();
  return out;
}
const byTrack = list => [...list].sort((a, b) => trackOf(a) - trackOf(b));
// The workspace logo: same corner, size and opacity in every video of the workspace.
function logoRect(W, H, a, L) {
  const short = Math.min(W, H), k = L.size * short / Math.max(a.w || 1, a.h || 1);
  const w = (a.w || 1) * k, h = (a.h || 1) * k, m = 0.04 * short;
  const x = L.corner === 'c' ? (W - w) / 2 : L.corner[1] === 'l' ? m : W - m - w;
  const y = L.corner === 'c' ? (H - h) / 2 : L.corner[0] === 't' ? m : H - m - h;
  return { x, y, w, h };
}
function drawLogo(W, H, L) {
  const a = L.assetId && assets.get(L.assetId);
  if (!a || a.kind !== 'image' || !a.img || !a.img.naturalWidth) return;
  const r = logoRect(W, H, { w: a.img.naturalWidth, h: a.img.naturalHeight }, L);
  ctx.save(); ctx.globalAlpha = L.opacity; ctx.drawImage(a.img, r.x, r.y, r.w, r.h); ctx.restore();
}
// Texts and captions: the layer the FFmpeg export renders separately and places on top.
function drawGraphics(W, H) {
  byTrack(S.texts).filter(x => active('text', x)).forEach(x => drawText(x, W, H));
  S.captions.filter(x => active('cap', x)).forEach(x => drawCaption(x, W, H));
}
function drawSelection(W, H) {
  if (guides) {
    ctx.save(); ctx.strokeStyle = 'rgba(255,107,139,0.9)'; ctx.lineWidth = Math.max(1.5, W / 700);
    if (guides.v) { ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H); ctx.stroke(); }
    if (guides.h) { ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke(); }
    ctx.restore();
  }
  if (!S.sel) return;
  const h = hits.find(b => b.type === S.sel.type && b.id === S.sel.id);
  if (!h) return;
  const q = handleSize();
  ctx.save();
  ctx.translate(h.cx, h.cy); ctx.rotate(h.r * Math.PI / 180);
  ctx.strokeStyle = '#f2b134'; ctx.lineWidth = Math.max(2, W / 520); ctx.setLineDash([10, 6]);
  ctx.strokeRect(-h.w / 2, -h.h / 2, h.w, h.h);
  ctx.setLineDash([]);
  for (const [x, y] of corners(h)) {
    ctx.fillStyle = '#ffffff'; ctx.fillRect(x - q / 2, y - q / 2, q, q);
    ctx.strokeStyle = '#f2b134'; ctx.strokeRect(x - q / 2, y - q / 2, q, q);
  }
  ctx.restore();
}
const handleSize = () => Math.max(12, cv.width / 70);
const corners = h => [[-h.w / 2, -h.h / 2], [h.w / 2, -h.h / 2], [-h.w / 2, h.h / 2], [h.w / 2, h.h / 2]];
// Drawing lives in lib/textdraw.js (shared with the clip splitter); here we only record hit boxes.
function drawText(tx, W, H) {
  const D = window.TijeraDraw;
  if (FX.isTrivial(tx.fx)) { hits.push({ type: 'text', id: tx.id, ...D.drawTextOn(ctx, tx, W, H, S.t), r: 0 }); return; }
  const st = FX.state(tx.fx, S.t - tx.start, tx.dur), cx = tx.x * W, cy = tx.y * H;
  const box = D.textBox(ctx, tx, W, H), o = FX.offsets(st, cx, cy, box.w / 2, box.h / 2, W, H);
  const typed = tx.fx.in && tx.fx.in.type === 'type' ? { ...tx, anim: 'escribir', animDur: FX.windows(tx.fx, tx.dur).din } : { ...tx, anim: 'none' };
  ctx.save();
  ctx.globalAlpha *= st.alpha;
  ctx.translate(cx + o.dx, cy + o.dy); ctx.scale(st.scale, st.scale); ctx.translate(-cx, -cy);
  const b = st.alpha > 0.001 && st.scale > 0.001 ? D.drawTextOn(ctx, typed, W, H, S.t) : box;
  ctx.restore();
  hits.push({ type: 'text', id: tx.id, cx: cx + o.dx, cy: cy + o.dy, w: b.w * st.scale, h: b.h * st.scale, r: 0 });
}
function drawCaption(cap, W, H) {
  const b = window.TijeraDraw.drawCaptionOn(ctx, cap, W, H, S.t, S.capStyle);
  hits.push({ type: 'cap', id: cap.id, ...b, r: 0 });
}
function fitCanvas() {
  const [W, H] = DIMS[S.aspect];
  const r = $('#stage').getBoundingClientRect();
  const k = Math.min((r.width - 20) / W, (r.height - 20) / H);
  cv.style.width = Math.max(10, W * k) + 'px';
  cv.style.height = Math.max(10, H * k) + 'px';
}

/* ---------- Main loop ---------- */
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (S.playing) {
    const m = mainAt(S.t);
    let next = S.t + dt;
    const h = m && mainHolder(m), el = h && h.el;
    if (el && !el.paused && !el.seeking && !el.ended && el.readyState >= 3) {
      const tt = m.start + (el.currentTime - m.clip.in) / m.clip.speed;
      if (Math.abs(tt - next) < 0.5) next = tt;
    }
    S.t = next;
    if (S.stopAt != null && S.t >= S.stopAt && !exporting) { S.t = Math.min(S.stopAt, totalDur()); pause(); }
    const total = totalDur();
    if (S.t >= total) {
      S.t = total;
      const wasExporting = exporting;
      pause();
      if (wasExporting) finishExport();
    }
  }
  if (!rendering) syncMedia();
  if (!rendering && (S.playing || dirty)) dirty = !drawFrame();
  updatePlayhead();
  requestAnimationFrame(frame);
}
function play() {
  if (totalDur() <= 0) return toast('Añade un clip para reproducir');
  ensureAudio();
  if (S.t >= totalDur() - 1e-3) S.t = 0;
  S.playing = true; updatePlayBtn();
}
function pause() { S.playing = false; S.stopAt = null; syncMedia(); updatePlayBtn(); dirty = true; }
function toggle() { if (exporting) return; S.playing ? pause() : play(); }
function seek(t) { S.t = clamp(t, 0, totalDur()); dirty = true; syncMedia(); }
const ICON_PLAY = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>';
function updatePlayBtn() {
  const b = $('#btn-play');
  b.innerHTML = S.playing ? ICON_PAUSE : ICON_PLAY;
  b.setAttribute('aria-label', S.playing ? 'Pausar' : 'Reproducir');
}
function updatePlayhead() {
  const x = X0 + S.t * S.pps, ph = document.getElementById('playhead');
  if (ph) ph.style.transform = `translateX(${x}px)`;
  $('#tc-now').textContent = tc(S.t);
  if (S.playing && (x > tlScroll.scrollLeft + tlScroll.clientWidth - 40 || x < tlScroll.scrollLeft)) tlScroll.scrollLeft = x - 80;
  if (exporting) {
    $('#ex-bar').style.width = (S.t / (totalDur() || 1) * 100).toFixed(1) + '%';
    $('#ex-tc').textContent = tc(S.t);
  }
}

/* ---------- Timeline ---------- */
function renderTimeline() {
  const pps = S.pps, total = totalDur();
  const w = Math.max(tlScroll.clientWidth, X0 + (Math.max(total, 10) + 6) * pps);
  const step = pps >= 110 ? 1 : pps >= 45 ? 2 : pps >= 25 ? 5 : 10;
  const minor = step <= 2 ? step / 2 : step / 5;
  let ruler = '';
  for (let s = 0; X0 + s * pps < w; s += step) ruler += `<span class="rl" style="left:${X0 + s * pps}px">${pad(Math.floor(s / 60))}:${pad(s % 60)}</span>`;
  const sel = (type, id) => S.sel && S.sel.type === type && S.sel.id === id ? ' sel' : '';
  // Audio fades are drawn as ramps at the ends of the clip; ✦ marks clips with an animation.
  const ramps = (it, dur) => {
    if (!it.fadeIn && !it.fadeOut) return '';
    const f = FX.audioFades(it, dur);
    return (f.fi > 0 ? `<i class="fd fd-in" style="width:${f.fi * pps}px"></i>` : '') + (f.fo > 0 ? `<i class="fd fd-out" style="width:${f.fo * pps}px"></i>` : '');
  };
  const fxTag = it => FX.isTrivial(it.fx) ? '' : '✦ ';
  const box = (type, k, it, start, dur, label, thumb, extra = '') =>
    `<div class="clip ${k}${sel(type, it.id)}" data-type="${type}" data-id="${it.id}" style="left:${X0 + start * pps}px;width:${Math.max(6, dur * pps - 2)}px;${thumb ? `background-image:url(${thumb})` : ''}">${extra}<span class="h h-l" data-h="l"></span><span class="cl">${label}</span><span class="h h-r" data-h="r"></span></div>`;
  const speedTag = c => c.speed !== 1 ? ' · ' + String(c.speed).replace('.', ',') + '×' : '';
  const clipsIn = (kind, track) => {
    if (kind === 'main') {
      if (!S.clips.length) return '<div class="lane-empty">Importa un video o arrastra archivos aquí</div>';
      const L = mainLayout(), n = S.clips.length;
      // Each box runs until the next clip starts; the diamond between two clips opens the transition.
      return S.clips.map((c, i) => {
        const d = clipDur(c), a = assets.get(c.assetId), shown = i + 1 < n ? L.starts[i + 1] - L.starts[i] : d;
        let h = box('main', 'k-main', c, L.starts[i], shown, `${fxTag(c)}${esc(a.name)} · ${secs(d)}${speedTag(c)}`, a.thumb, a.kind === 'video' ? ramps(c, shown) : '');
        if (i + 1 < n) {
          const x = X0 + L.starts[i + 1] * pps, on = L.ds[i] > 0;
          if (on) h += `<span class="tr-band" style="left:${x}px;width:${L.ds[i] * pps}px"></span>`;
          h += `<button type="button" class="tr-btn${on ? ' on' : ''}${S.trSel === c.id ? ' sel' : ''}" data-tr="${c.id}" style="left:${x}px" title="${on ? 'Transición: ' + esc(transLabel(c.trans.type)) : 'Añadir transición'}" aria-label="Transición entre clip ${i + 1} y ${i + 2}"></button>`;
        }
        return h;
      }).join('');
    }
    const items = listOf(kind).filter(x => trackOf(x) === track);
    if (kind === 'over') return items.map(o => { const a = assets.get(o.assetId); return box('over', 'k-over', o, o.start, clipDur(o), fxTag(o) + esc(a.name) + speedTag(o), a.thumb, a.kind === 'video' ? ramps(o, clipDur(o)) : ''); }).join('');
    if (kind === 'text') return items.map(x => box('text', 'k-text', x, x.start, x.dur, fxTag(x) + esc(x.text.split('\n')[0] || 'Texto'))).join('');
    if (kind === 'cap') return items.map(x => box('cap', 'k-cap', x, x.start, x.dur, esc(x.text))).join('');
    return items.map(x => box('audio', 'k-audio', x, x.start, x.out - x.in, esc(assets.get(x.assetId).name), '', ramps(x, x.out - x.in))).join('');
  };
  const rows = timelineRows().map(r =>
    `<div class="row r-${r.kind}" data-kind="${r.kind}" data-track="${r.track}" style="height:${ROW_H[r.kind]}px"><span class="lane-label l-${r.kind}">${r.label}</span>${clipsIn(r.kind, r.track)}</div>`).join('');
  tlInner.style.width = w + 'px';
  tlInner.innerHTML = `<div class="ruler" style="background-image:repeating-linear-gradient(to right,var(--tick) 0 1px,transparent 1px ${minor * pps}px);background-position-x:${X0}px"><span class="ruler-corner"></span>${ruler}</div>`
    + rows + '<div class="playhead" id="playhead"><i></i></div>';
  $('#tc-total').textContent = '/ ' + tc(total);
  updatePlayhead();
}
// Top to bottom like CapCut: captions, text tracks, overlay layers (highest on top), main video, audio tracks.
function timelineRows() {
  const rows = [{ kind: 'cap', track: 0, label: 'Subtít.' }];
  const named = (kind, base, i) => trackCount(kind) > 1 ? `${base} ${i + 1}` : base;
  for (let i = trackCount('text') - 1; i >= 0; i--) rows.push({ kind: 'text', track: i, label: named('text', 'Texto', i) });
  for (let i = trackCount('over') - 1; i >= 0; i--) rows.push({ kind: 'over', track: i, label: named('over', 'Capa', i) });
  rows.push({ kind: 'main', track: 0, label: 'Video' });
  for (let i = 0; i < trackCount('audio'); i++) rows.push({ kind: 'audio', track: i, label: named('audio', 'Audio', i) });
  return rows;
}
// Track under the pointer for a clip being dragged; past the outer lane of its kind opens a new track.
function trackAtY(kind, y, item) {
  const rows = [...tlInner.querySelectorAll(`.row[data-kind="${kind}"]`)];
  if (!rows.length) return trackOf(item);
  for (const r of rows) { const b = r.getBoundingClientRect(); if (y >= b.top && y < b.bottom) return Number(r.dataset.track); }
  const n = trackCount(kind), cur = trackOf(item);
  const aloneOnTop = cur === n - 1 && !listOf(kind).some(o => o !== item && trackOf(o) === cur);
  const outer = kind === 'audio' ? rows[rows.length - 1].getBoundingClientRect() : rows[0].getBoundingClientRect();
  const beyond = kind === 'audio' ? y >= outer.bottom : y < outer.top;
  if (beyond && n < LIMITS[kind] && !aloneOnTop) return n;
  return cur;
}
const timeAtX = x => Math.max(0, (x - tlInner.getBoundingClientRect().left - X0) / S.pps);
// Linear re-timing keeps each caption word in sync after a move or trim.
const retimeWords = (words, o0, d0, n0, d1) => words.map(w => ({ ...w, start: n0 + (w.start - o0) * (d1 / d0), end: n0 + (w.end - o0) * (d1 / d0) }));
let drag = null;
tlInner.addEventListener('pointerdown', e => {
  if (e.button !== 0 || exporting || e.target.closest('.lane-label, .ruler-corner')) return;
  const trb = e.target.closest('.tr-btn');
  if (trb) { selectTrans(trb.dataset.tr); return; }
  const clipEl = e.target.closest('.clip');
  if (clipEl) {
    const type = clipEl.dataset.type, id = clipEl.dataset.id, h = e.target.dataset.h;
    if (!(S.sel && S.sel.type === type && S.sel.id === id)) select(type, id);
    drag = {
      mode: h === 'l' ? 'trimL' : h === 'r' ? 'trimR' : 'move', type, id, x0: e.clientX, moved: false, dx: 0,
      orig: JSON.parse(JSON.stringify(findItem(type, id))), start0: type === 'main' ? startOfClip(id) : 0,
      el: tlInner.querySelector(`.clip[data-type="${type}"][data-id="${id}"]`)
    };
  } else {
    drag = { mode: 'seek' };
    if (S.playing) pause();
    seek(timeAtX(e.clientX));
    if (!e.target.closest('.ruler') && S.sel) select(null);
  }
  try { tlInner.setPointerCapture(e.pointerId); } catch (err) {}
});
tlInner.addEventListener('pointermove', e => {
  if (!drag) return;
  if (drag.mode === 'seek') { seek(timeAtX(e.clientX)); return; }
  const dxPx = e.clientX - drag.x0;
  if (!drag.moved) { if (Math.abs(dxPx) < 3) return; drag.moved = true; pushUndo(); }
  const dx = dxPx / S.pps, it = findItem(drag.type, drag.id), o = drag.orig;
  if (!it) return;
  const a = it.assetId ? assets.get(it.assetId) : null;
  if (drag.mode === 'move' && LIMITS[drag.type] > 1) it.track = trackAtY(drag.type, e.clientY, it);
  switch (drag.type) {
    case 'main':
      if (drag.mode === 'move') { drag.el.style.transform = `translateX(${dxPx}px)`; drag.el.classList.add('dragging'); drag.dx = dx; return; }
      if (drag.mode === 'trimL') it.in = clamp(o.in + dx * o.speed, 0, o.out - 0.2 * o.speed);
      else it.out = clamp(o.out + dx * o.speed, o.in + 0.2 * o.speed, maxOut(a));
      break;
    case 'over':
      if (drag.mode === 'move') it.start = Math.max(0, o.start + dx);
      else if (drag.mode === 'trimL') {
        const ni = clamp(o.in + dx * o.speed, Math.max(0, o.in - o.start * o.speed), o.out - 0.2 * o.speed);
        it.start = o.start + (ni - o.in) / o.speed; it.in = ni;
      } else it.out = clamp(o.out + dx * o.speed, o.in + 0.2 * o.speed, maxOut(a));
      break;
    case 'text':
      if (drag.mode === 'move') it.start = Math.max(0, o.start + dx);
      else if (drag.mode === 'trimL') { const ns = clamp(o.start + dx, 0, o.start + o.dur - 0.3); it.dur = o.dur - (ns - o.start); it.start = ns; }
      else it.dur = Math.max(0.3, o.dur + dx);
      break;
    case 'cap': {
      let ns = o.start, nd = o.dur;
      if (drag.mode === 'move') ns = Math.max(0, o.start + dx);
      else if (drag.mode === 'trimL') { ns = clamp(o.start + dx, 0, o.start + o.dur - 0.2); nd = o.dur - (ns - o.start); }
      else nd = Math.max(0.2, o.dur + dx);
      it.start = ns; it.dur = nd; it.words = retimeWords(o.words, o.start, o.dur, ns, nd);
      break;
    }
    case 'audio':
      if (drag.mode === 'move') it.start = Math.max(0, o.start + dx);
      else if (drag.mode === 'trimL') { const ni = clamp(o.in + dx, Math.max(0, o.in - o.start), o.out - 0.3); it.start = o.start + (ni - o.in); it.in = ni; }
      else it.out = clamp(o.out + dx, o.in + 0.3, a.duration);
      break;
  }
  renderTimeline(); dirty = true;
});
function endDrag() {
  if (!drag) return;
  if (drag.type === 'main' && drag.mode === 'move' && drag.moved) {
    const c = findItem('main', drag.id);
    if (c) {
      const center = drag.start0 + drag.dx + clipDur(c) / 2, rest = S.clips.filter(x => x !== c);
      let s = 0, ni = 0;
      for (const x of rest) { const d = clipDur(x); if (s + d / 2 < center) ni++; s += d; }
      rest.splice(ni, 0, c); S.clips = rest;
    }
  }
  if (drag.moved && LIMITS[drag.type] > 1) {
    // Clips on one track never overlap: move to a free track, or put it back where it was.
    const it = findItem(drag.type, drag.id);
    if (it) {
      const sp = span(drag.type, it);
      const t = freeTrack(drag.type, sp.start, sp.dur, it, trackOf(it));
      if (t < 0) { Object.assign(it, drag.orig); toast('No hay espacio libre en esas pistas para ese momento'); }
      else it.track = t;
    }
    compactTracks();
  }
  if (drag.moved) { S.t = clamp(S.t, 0, totalDur()); renderTimeline(); renderInspector(); dirty = true; }
  drag = null;
}
tlInner.addEventListener('pointerup', endDrag);
tlInner.addEventListener('pointercancel', endDrag);

/* ---------- Canvas: select, move and resize ---------- */
function toCanvas(e) {
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height };
}
function toLocal(h, p) {
  const a = -h.r * Math.PI / 180, dx = p.x - h.cx, dy = p.y - h.cy;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}
const inside = (h, p) => { const l = toLocal(h, p); return Math.abs(l.x) <= h.w / 2 && Math.abs(l.y) <= h.h / 2; };
const hitAt = p => [...hits].reverse().find(h => inside(h, p));
function cornerAt(p) {
  if (!S.sel) return null;
  const h = hits.find(b => b.type === S.sel.type && b.id === S.sel.id);
  if (!h) return null;
  const l = toLocal(h, p), q = handleSize() * 1.3;
  return corners(h).some(([x, y]) => Math.abs(l.x - x) <= q && Math.abs(l.y - y) <= q) ? h : null;
}
let cdrag = null;
cv.addEventListener('pointerdown', e => {
  if (exporting || e.button !== 0) return;
  const p = toCanvas(e);
  const ch = cornerAt(p);
  if (ch) {
    const it = findItem(ch.type, ch.id);
    cdrag = { mode: 'scale', type: ch.type, id: ch.id, cx: ch.cx, cy: ch.cy, d0: Math.max(4, Math.hypot(p.x - ch.cx, p.y - ch.cy)), s0: scaleGet(ch.type, it), moved: false };
  } else {
    const h = hitAt(p);
    if (!h) { select(null); return; }
    if (!(S.sel && S.sel.type === h.type && S.sel.id === h.id)) select(h.type, h.id);
    const pos = posOf(h.type, findItem(h.type, h.id));
    cdrag = { mode: 'move', type: h.type, id: h.id, ox: p.x - pos.x * cv.width, oy: p.y - pos.y * cv.height, moved: false };
  }
  try { cv.setPointerCapture(e.pointerId); } catch (err) {}
});
cv.addEventListener('pointermove', e => {
  const p = toCanvas(e);
  if (!cdrag) { cv.style.cursor = cornerAt(p) ? 'nwse-resize' : hitAt(p) ? 'move' : 'default'; return; }
  const it = findItem(cdrag.type, cdrag.id);
  if (!it) return;
  if (!cdrag.moved) { cdrag.moved = true; pushUndo(); }
  if (cdrag.mode === 'scale') {
    scaleSet(cdrag.type, it, cdrag.s0 * Math.hypot(p.x - cdrag.cx, p.y - cdrag.cy) / cdrag.d0);
  } else {
    const pos = posOf(cdrag.type, it), snapTo = 0.012;
    let nx = (p.x - cdrag.ox) / cv.width, ny = (p.y - cdrag.oy) / cv.height;
    guides = { v: Math.abs(nx - 0.5) < snapTo, h: Math.abs(ny - 0.5) < snapTo };
    if (guides.v) nx = 0.5;
    if (guides.h) ny = 0.5;
    pos.x = clamp(nx, -0.5, 1.5); pos.y = clamp(ny, -0.5, 1.5);
  }
  dirty = true;
});
function endCanvasDrag() {
  if (cdrag && cdrag.moved) { renderInspector(); syncCapControls(); }
  cdrag = null; guides = null; dirty = true;
}
cv.addEventListener('pointerup', endCanvasDrag);
cv.addEventListener('pointercancel', endCanvasDrag);
cv.addEventListener('wheel', e => {
  const it = getSel();
  if (!it || exporting) return;
  e.preventDefault();
  pushUndo();
  scaleSet(S.sel.type, it, scaleGet(S.sel.type, it) * (e.deltaY < 0 ? 1.06 : 1 / 1.06));
  dirty = true;
  clearTimeout(cv.wheelT); cv.wheelT = setTimeout(() => { renderInspector(); syncCapControls(); }, 200);
}, { passive: false });

/* ---------- Selection & inspector ---------- */
function select(type, id) {
  S.sel = type ? { type, id } : null;
  S.trSel = null;
  renderTimeline(); renderInspector(); dirty = true;
}
// Transitions are selected by the clip they leave from.
function selectTrans(clipId) {
  S.sel = null; S.trSel = clipId;
  renderTimeline(); renderInspector(); dirty = true;
}
const transLabel = type => (FX.TRANS.find(([k]) => k === type) || [, 'Ninguna'])[1];
const fxOf = it => { if (!it.fx) it.fx = FX.empty(); it.anim = 'none'; return it.fx; };
const cloneFx = fx => fx ? JSON.parse(JSON.stringify(fx)) : undefined;
// Entry, exit and continuous effect, each with its own duration.
function fxPanel(it, isText) {
  const fx = it.fx || FX.empty();
  const chips = (k, list) => `<div class="seg wrap fx-seg">${list.filter(([v]) => isText || v !== 'type').map(([v, l]) =>
    `<button type="button" data-fxk="${k}" data-fxv="${v}" class="${fx[k].type === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const dur = (k, label, max) => fx[k].type !== 'none' ? range('fx-' + k, label, 0.1, max, 0.1, fx[k].dur, secs(fx[k].dur)) : '';
  return `<section class="ins-sec"><h4>Animaciones</h4>
    <div class="field"><span class="flabel">Entrada</span>${chips('in', FX.IN)}${dur('in', 'Duración de la entrada', 5)}</div>
    <div class="field"><span class="flabel">Salida</span>${chips('out', FX.OUT)}${dur('out', 'Duración de la salida', 5)}</div>
    <div class="field"><span class="flabel">Efecto continuo</span>${chips('loop', FX.LOOP)}${dur('loop', 'Duración de cada ciclo', 4)}</div>
    ${FX.isTrivial(it.fx) ? '' : `<div class="row"><button type="button" class="btn" data-act="fxPlay">Ver la animación</button><button type="button" class="btn" data-act="fxClear">Quitar animaciones</button></div>`}</section>`;
}
// Volume rising at the start and falling at the end.
function fadePanel(it, dur) {
  const max = Math.max(0.5, Math.min(15, Math.floor(dur * 10) / 10)), lbl = v => v > 0 ? secs(v) : 'No';
  return `<section class="ins-sec"><h4>Volumen gradual</h4>
    ${range('fade-in', 'Subir al empezar', 0, max, 0.1, it.fadeIn || 0, lbl(it.fadeIn))}
    ${range('fade-out', 'Bajar al terminar', 0, max, 0.1, it.fadeOut || 0, lbl(it.fadeOut))}</section>`;
}
function renderTransInspector(el, i) {
  const A = S.clips[i], B = S.clips[i + 1], L = mainLayout(), d = L.ds[i];
  const type = d > 0 ? A.trans.type : 'none', cap = Math.min(clipDur(A), clipDur(B)) / 2;
  el.innerHTML = `<div class="ins-head"><span class="pill pill-vid">Transición</span><h3>Clip ${i + 1} → clip ${i + 2}</h3></div>
    <p class="ins-meta">${d > 0 ? `${transLabel(type)} · ${secs(d)} · desde ${tc(L.starts[i + 1])}` : 'Corte directo, sin transición'}</p>
    <div class="tr-grid">${[['none', 'Ninguna'], ...FX.TRANS].map(([k, l]) => `<button type="button" class="tr-chip${type === k ? ' on' : ''}" data-trans="${k}"><span class="tr-ico tr-i-${k}" aria-hidden="true"></span>${l}</button>`).join('')}</div>
    ${d > 0 ? range('tr-dur', 'Duración', 0.1, 3, 0.1, A.trans.dur, secs(d)) : ''}
    ${d > 0 && A.trans.dur > cap + 1e-6 ? `<p class="ins-note warn">Se acorta a ${secs(cap)}: una transición usa como mucho la mitad de cada clip.</p>` : ''}
    <p class="ins-note">El final del clip ${i + 1} se superpone con el inicio del clip ${i + 2}, así que el video dura lo que dure la transición menos. El audio también se mezcla de uno a otro.</p>
    <div class="actions">${d > 0 ? '<button type="button" data-act="trPlay">Ver la transición</button>' : ''}<button type="button" data-act="trAll" class="wide">${d > 0 ? 'Usar esta transición en todos los cortes' : 'Quitar las transiciones de todos los cortes'}</button></div>`;
}
function transClick(b) {
  const i = S.clips.findIndex(c => c.id === S.trSel);
  if (i < 0 || i + 1 >= S.clips.length) return;
  const A = S.clips[i];
  if (b.dataset.trans) {
    pushUndo();
    A.trans = b.dataset.trans === 'none' ? null : { type: b.dataset.trans, dur: (A.trans && A.trans.dur) || FX.DEFAULTS.trans };
  } else if (b.dataset.act === 'trAll') {
    pushUndo();
    S.clips.forEach((c, j) => { if (j + 1 < S.clips.length) c.trans = A.trans ? { ...A.trans } : null; });
    toast(A.trans ? `«${transLabel(A.trans.type)}» en los ${S.clips.length - 1} cortes` : 'Sin transiciones');
  } else if (b.dataset.act === 'trPlay') {
    const L = mainLayout();
    seek(Math.max(0, L.starts[i + 1] - 0.6)); S.stopAt = L.starts[i + 1] + L.ds[i] + 0.6; play();
    return;
  } else return;
  S.t = clamp(S.t, 0, totalDur());
  renderTimeline(); renderInspector(); dirty = true;
}
const range = (id, label, min, max, step, value, shown) =>
  `<div class="field"><label class="flabel" for="${id}">${label} <output id="o-${id}">${shown}</output></label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}"></div>`;
const actions = extra => `<div class="actions"><button type="button" data-act="split">Dividir</button><button type="button" data-act="dup">Duplicar</button><button type="button" data-act="del" class="danger">Eliminar</button>${extra || ''}</div>`;
function renderInspector() {
  const el = $('#inspector'), it = getSel();
  if (!it && S.trSel) {
    const i = S.clips.findIndex(c => c.id === S.trSel);
    if (i >= 0 && i + 1 < S.clips.length) return renderTransInspector(el, i);
    S.trSel = null;
  }
  if (!it) {
    const [W, H] = DIMS[S.aspect];
    const L = WS ? tplOf(WS).logo : null, logo = L && L.assetId && assets.get(L.assetId);
    el.innerHTML = `<div class="ins-head"><span class="pill">Proyecto</span><h3>Nada seleccionado</h3></div>
      <p class="ins-meta">Haz clic en un clip, un texto o la vista previa para editarlo.</p>
      ${logo ? `<label class="check" for="in-brand"><input type="checkbox" id="in-brand"${S.brand !== false ? ' checked' : ''}> Mostrar el logo del espacio («${esc(logo.name)}»)</label>
      <p class="ins-note">La posición, el tamaño y la opacidad del logo se cambian en la plantilla del espacio, y se aplican a todos sus videos.</p>` : ''}
      <dl class="stats"><div><dt>Duración</dt><dd>${tc(totalDur())}</dd></div><div><dt>Formato</dt><dd>${W}×${H}</dd></div>
      <div><dt>Clips</dt><dd>${S.clips.length + S.overlays.length}</dd></div><div><dt>Subtítulos</dt><dd>${S.captions.length}</dd></div></dl>
      <div class="field"><span class="flabel">Atajos</span><ul class="keys">
        <li><kbd>Espacio</kbd> Reproducir o pausar</li><li><kbd>S</kbd> Dividir en el cabezal</li>
        <li><kbd>Supr</kbd> Eliminar la selección</li><li><kbd>←</kbd><kbd>→</kbd> Un fotograma (Mayús: 1 s)</li>
        <li><kbd>Rueda</kbd> Cambiar el tamaño en la vista previa</li><li><kbd>Ctrl</kbd><kbd>Z</kbd> Deshacer</li></ul></div>
      <p class="ins-note">Para una transición, haz clic en el rombo entre dos clips de la pista de video. Las animaciones de entrada y salida y el volumen gradual están en cada clip, imagen o texto.</p>`;
    return;
  }
  const type = S.sel.type;
  if (isVisual(type)) {
    const c = it, a = assets.get(c.assetId), over = type === 'over';
    const kind = a.kind === 'image' ? 'Imagen' : a.kind === 'gen' ? 'Muestra' : 'Video';
    const sp = span(type, c);
    el.innerHTML = `<div class="ins-head"><span class="pill ${over ? 'pill-ovr' : 'pill-vid'}">${kind}${over ? ' · Encima' : ''}</span><h3>${esc(a.name)}</h3></div>
      <p class="ins-meta">${secs(sp.dur)} · desde ${tc(sp.start)}</p>
      <p class="ins-note">Arrástralo en la vista previa para moverlo. Usa las esquinas o la rueda del ratón para cambiar el tamaño.</p>
      ${range('in-scale', 'Escala', 0.05, 3, 0.01, c.tf.s, pct(c.tf.s))}
      ${range('in-rot', 'Rotación', -180, 180, 1, c.tf.r, c.tf.r + '°')}
      ${over ? range('in-opacity', 'Opacidad', 0, 1, 0.01, c.opacity, pct(c.opacity)) : ''}
      <div class="row"><button type="button" class="btn" data-act="resetTf">Restablecer posición</button></div>
      <div class="field"><span class="flabel">Velocidad</span><div class="seg wrap">${[0.5, 1, 1.5, 2, 3].map(v => `<button type="button" data-speed="${v}" class="${c.speed === v ? 'on' : ''}">${String(v).replace('.', ',')}×</button>`).join('')}</div></div>
      ${a.kind === 'video' ? range('in-vol', 'Volumen', 0, 2, 0.05, c.volume, pct(c.volume)) : ''}
      <div class="field"><span class="flabel">Filtro</span><div class="filters">${Object.entries(FILTERS).map(([k, f]) => `<button type="button" class="fchip${c.filter === k ? ' on' : ''}" data-filter="${k}"><span class="fthumb" style="${a.thumb ? `background-image:url(${a.thumb});` : ''}filter:${f.f || 'none'}"></span>${f.label}</button>`).join('')}</div></div>
      ${range('in-adj-b', 'Brillo', 0.4, 1.6, 0.01, c.adj.b, pct(c.adj.b))}${range('in-adj-c', 'Contraste', 0.4, 1.6, 0.01, c.adj.c, pct(c.adj.c))}${range('in-adj-s', 'Saturación', 0, 2, 0.01, c.adj.s, pct(c.adj.s))}
      ${fxPanel(c, false)}
      ${!over ? '<p class="ins-note">En la pista de video, la animación mueve el cuadro completo sobre negro. Para que un elemento se mueva sobre otro video, pásalo a Encima.</p>' : ''}
      ${a.kind === 'video' ? fadePanel(c, sp.dur) : ''}
      ${actions(`<button type="button" class="wide" data-act="layer">${over ? 'Pasar a la pista de video' : 'Pasar a Encima (sobre otro clip)'}</button>`)}`;
  } else if (type === 'text') {
    const tx = it;
    el.innerHTML = `<div class="ins-head"><span class="pill pill-txt">Texto</span><h3>${esc(tx.text.split('\n')[0] || 'Texto')}</h3></div>
      <div class="field"><label class="flabel" for="in-text">Contenido</label><textarea id="in-text" rows="3">${esc(tx.text)}</textarea></div>
      <div class="field"><span class="flabel">Estilo</span><div class="tstyles">${Object.entries(TSTYLES).map(([k, s]) => `<button type="button" class="tsb${tx.style === k ? ' on' : ''}" data-style="${k}" style="font-family:${s.font.replace(/"/g, "'")};font-weight:${s.weight};color:${s.color}">${s.label}</button>`).join('')}</div></div>
      <div class="field"><span class="flabel">Color</span><div class="swatches">${COLORS.map(c => `<button type="button" class="sw${tx.color.toLowerCase() === c ? ' on' : ''}" data-color="${c}" style="background:${c}" aria-label="Color ${c}"></button>`).join('')}<input type="color" id="in-color" value="${tx.color}" aria-label="Otro color"></div></div>
      ${range('in-size', 'Tamaño', 0.02, 0.3, 0.005, tx.size, Math.round(tx.size * 100))}
      <label class="check" for="in-bg"><input type="checkbox" id="in-bg"${tx.bg ? ' checked' : ''}> Fondo detrás del texto</label>
      <div class="field two"><div><label class="flabel" for="in-start">Inicio (s)</label><input type="number" id="in-start" min="0" step="0.1" value="${tx.start.toFixed(1)}"></div>
      <div><label class="flabel" for="in-dur">Duración (s)</label><input type="number" id="in-dur" min="0.3" step="0.1" value="${tx.dur.toFixed(1)}"></div></div>
      ${fxPanel(tx, true)}
      ${actions()}`;
  } else if (type === 'cap') {
    const cp = it;
    el.innerHTML = `<div class="ins-head"><span class="pill pill-cap">Subtítulo</span><h3>${esc(cp.text)}</h3></div>
      <p class="ins-meta">${tc(cp.start)} → ${tc(cp.start + cp.dur)}</p>
      <div class="field"><label class="flabel" for="in-cap">Texto</label><textarea id="in-cap" rows="3">${esc(cp.text)}</textarea></div>
      <p class="ins-note">Si corriges palabras, sus tiempos se reparten de nuevo dentro del subtítulo. El estilo, el tamaño y la posición se aplican a todos los subtítulos; cámbialos en la pestaña Subtítulos o arrastrando en la vista previa.</p>
      <div class="field two"><div><label class="flabel" for="in-start">Inicio (s)</label><input type="number" id="in-start" min="0" step="0.05" value="${cp.start.toFixed(2)}"></div>
      <div><label class="flabel" for="in-dur">Duración (s)</label><input type="number" id="in-dur" min="0.2" step="0.05" value="${cp.dur.toFixed(2)}"></div></div>
      ${actions()}`;
  } else {
    const au = it, a = assets.get(au.assetId);
    el.innerHTML = `<div class="ins-head"><span class="pill pill-aud">Audio</span><h3>${esc(a.name)}</h3></div>
      <p class="ins-meta">${secs(au.out - au.in)} · empieza en ${tc(au.start)}</p>
      ${range('in-avol', 'Volumen', 0, 2, 0.05, au.volume, pct(au.volume))}
      ${fadePanel(au, au.out - au.in)}
      ${actions()}`;
  }
}
function redistribute(text, start, dur) {
  const toks = text.trim().split(/\s+/).filter(Boolean);
  const weight = toks.reduce((s, w) => s + w.length + 1, 0) || 1;
  let t = start;
  return toks.map(w => { const d = dur * (w.length + 1) / weight; const o = { w, start: t, end: t + d }; t += d; return o; });
}
const insp = $('#inspector');
insp.addEventListener('focusin', () => pushUndo());
insp.addEventListener('change', e => { if (e.target.id === 'in-brand') { S.brand = e.target.checked; dirty = true; } });
insp.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (!S.sel && S.trSel) return transClick(b);
  const it = getSel();
  const act = b.dataset.act;
  if (act === 'fxPlay' && it) {
    const sp = span(S.sel.type, it);
    seek(Math.max(0, sp.start - 0.3)); S.stopAt = sp.start + sp.dur; play();
    return;
  }
  if (act === 'split') return splitAt();
  if (act === 'dup') return duplicateSel();
  if (act === 'del') return deleteSel();
  if (!it) return;
  pushUndo();
  if (act === 'resetTf') it.tf = S.sel.type === 'over' ? TF_OVER() : TF_MAIN();
  else if (act === 'layer') return toggleLayer(it);
  else if (b.dataset.speed) { it.speed = Number(b.dataset.speed); S.t = clamp(S.t, 0, totalDur()); renderTimeline(); }
  else if (b.dataset.filter) it.filter = b.dataset.filter;
  else if (b.dataset.style) { const st = TSTYLES[b.dataset.style]; Object.assign(it, { style: b.dataset.style, color: st.color, size: st.size, bg: st.bg }); }
  else if (b.dataset.color) it.color = b.dataset.color;
  else if (b.dataset.fxk) fxOf(it)[b.dataset.fxk].type = b.dataset.fxv;
  else if (act === 'fxClear') { it.fx = FX.empty(); it.anim = 'none'; }
  else return;
  if (b.dataset.fxk || act === 'fxClear') renderTimeline();
  renderInspector(); dirty = true;
});
insp.addEventListener('input', e => {
  const it = getSel(), t = e.target;
  const v = Number(t.value);
  const out = (id, txt) => { const o = document.getElementById('o-' + id); if (o) o.textContent = txt; };
  if (t.id === 'tr-dur') {
    const i = S.clips.findIndex(c => c.id === S.trSel);
    if (i < 0 || !S.clips[i].trans) return;
    S.clips[i].trans.dur = v;
    out(t.id, secs(mainLayout().ds[i]));
    S.t = clamp(S.t, 0, totalDur()); renderTimeline(); dirty = true;
    return;
  }
  if (!it) return;
  switch (t.id) {
    case 'fx-in': case 'fx-out': case 'fx-loop': fxOf(it)[t.id.slice(3)].dur = v; out(t.id, secs(v)); break;
    case 'fade-in': case 'fade-out': it[t.id === 'fade-in' ? 'fadeIn' : 'fadeOut'] = v; out(t.id, v > 0 ? secs(v) : 'No'); renderTimeline(); break;
    case 'in-scale': it.tf.s = v; out(t.id, pct(v)); break;
    case 'in-rot': it.tf.r = v; out(t.id, v + '°'); break;
    case 'in-opacity': it.opacity = v; out(t.id, pct(v)); break;
    case 'in-vol': case 'in-avol': it.volume = v; out(t.id, pct(v)); break;
    case 'in-adj-b': case 'in-adj-c': case 'in-adj-s': it.adj[t.id.slice(-1)] = v; out(t.id, pct(v)); break;
    case 'in-text': it.text = t.value; renderTimeline(); break;
    case 'in-cap': it.text = t.value.replace(/\s+/g, ' '); it.words = redistribute(it.text, it.start, it.dur); renderTimeline(); break;
    case 'in-size': it.size = v; out(t.id, Math.round(v * 100)); break;
    case 'in-color': it.color = t.value; break;
    case 'in-bg': it.bg = t.checked; break;
    case 'in-start':
      if (t.value === '' || v < 0) return;
      if (S.sel.type === 'cap') it.words = retimeWords(it.words, it.start, it.dur, v, it.dur);
      it.start = v; renderTimeline(); break;
    case 'in-dur':
      if (t.value === '' || v < 0.2) return;
      if (S.sel.type === 'cap') it.words = retimeWords(it.words, it.start, it.dur, it.start, v);
      it.dur = v; renderTimeline(); break;
    default: return;
  }
  dirty = true;
});

/* ---------- Edit actions ---------- */
// After a split the first part keeps the entry (animation, fade-in) and the second the exit.
function splitEnds(first, second) {
  if (first.fx) { first.fx = cloneFx(first.fx); first.fx.out.type = 'none'; }
  if (second.fx) { second.fx = cloneFx(second.fx); second.fx.in.type = 'none'; }
  if ('fadeIn' in first || 'fadeOut' in first) { first.fadeOut = 0; second.fadeIn = 0; }
  if (first.trans) first.trans = null; // the cut between the halves stays a straight cut
}
function splitAt() {
  const it = getSel(), type = S.sel && S.sel.type;
  const within = (s, d) => S.t > s + 0.1 && S.t < s + d - 0.1;
  if (it && type === 'text' && within(it.start, it.dur)) {
    pushUndo();
    const d1 = S.t - it.start, n = { ...it, id: nid('t'), start: S.t, dur: it.dur - d1 };
    it.dur = d1; splitEnds(it, n); S.texts.splice(S.texts.indexOf(it) + 1, 0, n);
    return select('text', n.id);
  }
  if (it && type === 'cap' && within(it.start, it.dur)) {
    const a = it.words.filter(w => w.start < S.t), b = it.words.filter(w => w.start >= S.t);
    if (!a.length || !b.length) return toast('Coloca el cabezal entre dos palabras para dividir');
    pushUndo();
    const n = { id: nid('k'), start: S.t, dur: it.start + it.dur - S.t, words: b, text: b.map(w => w.w).join(' ') };
    it.dur = S.t - it.start; it.words = a; it.text = a.map(w => w.w).join(' ');
    S.captions.splice(S.captions.indexOf(it) + 1, 0, n);
    return select('cap', n.id);
  }
  if (it && type === 'audio' && within(it.start, it.out - it.in)) {
    pushUndo();
    const cut = it.in + (S.t - it.start), n = { ...it, id: nid('s'), start: S.t, in: cut };
    it.out = cut; splitEnds(it, n); S.audio.splice(S.audio.indexOf(it) + 1, 0, n);
    return select('audio', n.id);
  }
  if (it && type === 'over' && within(it.start, clipDur(it))) {
    pushUndo();
    const cut = it.in + (S.t - it.start) * it.speed;
    const n = { ...it, adj: { ...it.adj }, tf: { ...it.tf }, id: nid('o'), start: S.t, in: cut };
    it.out = cut; splitEnds(it, n); S.overlays.splice(S.overlays.indexOf(it) + 1, 0, n);
    return select('over', n.id);
  }
  const m = mainAt(S.t);
  if (!m) return toast('Coloca el cabezal sobre un clip para dividirlo');
  const off = S.t - m.start;
  if (off < 0.1 || off > m.dur - 0.1) return toast('El cabezal está demasiado cerca del borde del clip');
  pushUndo();
  const cut = m.clip.in + off * m.clip.speed;
  const n = { ...m.clip, adj: { ...m.clip.adj }, tf: { ...m.clip.tf }, id: nid('c'), in: cut };
  m.clip.out = cut;
  splitEnds(m.clip, n);
  S.clips.splice(m.index + 1, 0, n);
  select('main', n.id);
  toast('Clip dividido');
}
function duplicateSel() {
  const it = getSel();
  if (!it) return toast('Selecciona algo para duplicarlo');
  const type = S.sel.type, sp = span(type, it);
  const n = JSON.parse(JSON.stringify(it));
  n.id = nid(type[0]);
  if (type !== 'main') {
    n.start = sp.start + sp.dur;
    if (LIMITS[type] > 1) {
      n.track = freeTrack(type, n.start, sp.dur, null, trackOf(it));
      if (n.track < 0) return toast(LIMIT_MSG[type]);
    }
    if (type === 'cap') n.words = retimeWords(it.words, it.start, it.dur, n.start, it.dur);
  }
  pushUndo();
  if (type === 'main') S.clips.splice(S.clips.indexOf(it) + 1, 0, n);
  else listOf(type).push(n);
  select(type, n.id);
}
function deleteSel() {
  const it = getSel();
  if (!it) return toast('Selecciona algo para eliminarlo');
  pushUndo();
  const list = listOf(S.sel.type);
  list.splice(list.indexOf(it), 1);
  S.sel = null;
  compactTracks();
  S.t = clamp(S.t, 0, totalDur());
  renderAll();
}
function toggleLayer(it) {
  if (S.sel.type === 'main') {
    const start = startOfClip(it.id), track = freeTrack('over', start, clipDur(it));
    if (track < 0) return toast(LIMIT_MSG.over);
    S.clips.splice(S.clips.indexOf(it), 1);
    const o = { ...it, id: nid('o'), start, track, tf: TF_OVER(), opacity: 1, trans: null };
    S.overlays.push(o);
    select('over', o.id);
    toast('Ahora está encima de la pista de video');
  } else {
    S.overlays.splice(S.overlays.indexOf(it), 1);
    let s = 0, idx = 0;
    for (const c of S.clips) { if (s + clipDur(c) / 2 <= it.start) idx++; s += clipDur(c); }
    const c = { id: nid('c'), assetId: it.assetId, in: it.in, out: it.out, speed: it.speed, volume: it.volume, filter: it.filter, adj: it.adj, tf: TF_MAIN(), fx: it.fx, fadeIn: it.fadeIn, fadeOut: it.fadeOut };
    S.clips.splice(idx, 0, c);
    compactTracks();
    select('main', c.id);
    toast('Ahora está en la pista de video');
  }
}
function addText(style) {
  const track = freeTrack('text', S.t, 3);
  if (track < 0) return toast(LIMIT_MSG.text);
  pushUndo();
  const st = TSTYLES[style];
  // The workspace template decides the look of texts in its own style.
  const T = WS ? tplOf(WS).text : null, own = T && T.style === style;
  const tx = { id: nid('t'), text: st.sample, start: S.t, dur: 3, track, x: 0.5, y: style === 'subtitulo' ? 0.82 : 0.5, style,
    color: own ? T.color : st.color, size: own ? T.size : st.size, bg: own ? T.bg : st.bg, anim: 'none',
    fx: FX.fromLegacyAnim(T ? T.anim : 'fade') || FX.empty() };
  S.texts.push(tx);
  select('text', tx.id);
}
const visualBase = a => ({ assetId: a.id, in: 0, out: a.kind === 'video' ? a.duration : a.kind === 'gen' ? 5 : 4, speed: 1, volume: 1, filter: 'original', adj: { b: 1, c: 1, s: 1 } });
// Returns false when every track of that kind is busy at that moment.
function addToTimeline(a, layer, silent) {
  let sel = null;
  if (a.kind === 'audio') {
    const room = mainTotal() - S.t, len = room > 1 ? Math.min(a.duration, room) : a.duration;
    const start = room > 1 ? S.t : 0, track = freeTrack('audio', start, len);
    if (track < 0) { toast(LIMIT_MSG.audio); return false; }
    if (!silent) pushUndo();
    const au = { id: nid('s'), assetId: a.id, start, track, in: 0, out: len, volume: 0.8 };
    S.audio.push(au); sel = ['audio', au.id];
  } else if (layer === 'over') {
    const base = visualBase(a), start = S.t >= totalDur() - 0.05 ? 0 : S.t;
    const track = freeTrack('over', start, clipDur({ ...base }));
    if (track < 0) { toast(LIMIT_MSG.over); return false; }
    if (!silent) pushUndo();
    const o = { ...base, id: nid('o'), start, track, tf: TF_OVER(), opacity: 1 };
    S.overlays.push(o); sel = ['over', o.id];
  } else {
    if (!silent) pushUndo();
    const c = { ...visualBase(a), id: nid('c'), tf: TF_MAIN() };
    S.clips.push(c); sel = ['main', c.id];
  }
  if (!silent) { select(...sel); renderAll(); }
  return true;
}

/* ---------- Import ---------- */
function once(el, ev) {
  return new Promise((res, rej) => {
    const ok = () => { done(); res(); }, bad = () => { done(); rej(new Error('media')); };
    const timer = setTimeout(() => { done(); res(); }, 10000);
    const done = () => { clearTimeout(timer); el.removeEventListener(ev, ok); el.removeEventListener('error', bad); };
    el.addEventListener(ev, ok); el.addEventListener('error', bad);
  });
}
function makeThumb(src, sw, sh) {
  const c = document.createElement('canvas'); c.width = 192; c.height = 108;
  const k = Math.max(192 / sw, 108 / sh), x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, 192, 108);
  x.drawImage(src, (192 - sw * k) / 2, (108 - sh * k) / 2, sw * k, sh * k);
  return c.toDataURL('image/jpeg', 0.72);
}
function kindOf(f) {
  for (const k of ['video', 'image', 'audio']) if (f.type.startsWith(k + '/')) return k;
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  if (['mp4', 'mov', 'webm', 'mkv', 'm4v'].includes(ext)) return 'video';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return 'image';
  if (['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) return 'audio';
  return null;
}
// Library items live in the workspace folder and are served at app://tijera/media/<workspace>/<file>.
function assetFromItem(ws, item) {
  const a = { ...item, url: `media/${ws.id}/${encodeURIComponent(item.file)}`, path: ws.libraryDir + '\\' + item.file, gain: null };
  if (a.duration == null) a.duration = Infinity;
  if (a.kind === 'video') {
    const el = document.createElement('video');
    el.preload = 'auto'; el.playsInline = true; el.src = a.url;
    el.addEventListener('seeked', () => { dirty = true; });
    el.addEventListener('loadeddata', () => { dirty = true; });
    mediaBox.appendChild(el);
    a.el = el;
    attachAudio(a);
  } else if (a.kind === 'image') {
    a.img = new Image();
    a.img.onload = () => { dirty = true; };
    a.img.src = a.url;
  }
  return a;
}
// Reads duration, size and a thumbnail from the copied file.
async function probeAsset(a) {
  if (a.kind === 'image') {
    await a.img.decode();
    return { w: a.img.naturalWidth, h: a.img.naturalHeight, duration: null, thumb: makeThumb(a.img, a.img.naturalWidth, a.img.naturalHeight) };
  }
  const el = a.el || Object.assign(document.createElement('audio'), { preload: 'metadata', src: a.url });
  if (el.readyState < 1) await once(el, 'loadedmetadata');
  if (!isFinite(el.duration)) { el.currentTime = 1e7; await once(el, 'seeked'); }
  const meta = { duration: isFinite(el.duration) && el.duration > 0 ? el.duration : 10, thumb: null };
  if (a.kind === 'video') {
    el.currentTime = Math.min(1, meta.duration * 0.25); await once(el, 'seeked');
    meta.w = el.videoWidth; meta.h = el.videoHeight;
    if (el.videoWidth) meta.thumb = makeThumb(el, el.videoWidth, el.videoHeight);
    el.currentTime = 0;
  }
  return meta;
}
// Copies files into the current workspace library; returns the new assets.
async function addToLibrary(files) {
  const added = [];
  for (const f of [...files]) {
    const kind = kindOf(f);
    let src = '';
    try { src = desktop.pathForFile(f); } catch (e) { /* not a file from disk */ }
    if (!kind || !src) { toast(`No se pudo añadir «${f.name}». Prueba con MP4, MOV, WebM, JPG, PNG o MP3.`); continue; }
    toast(`Copiando «${f.name}» a la biblioteca…`);
    try {
      const item = await desktop.ws.libAdd(WS.id, src, { kind, name: f.name.replace(/\.[^.]+$/, '') });
      const a = assetFromItem(WS, item);
      const meta = await probeAsset(a);
      Object.assign(a, meta, { duration: meta.duration == null ? Infinity : meta.duration });
      WS = await desktop.ws.libSetMeta(WS.id, item.id, meta);
      assets.set(a.id, a);
      added.push(a);
    } catch (e) {
      toast(`No se pudo abrir «${f.name}». Prueba con MP4, MOV, WebM, JPG, PNG o MP3.`);
    }
  }
  return added;
}
async function importFiles(files) {
  if (!WS) return;
  const added = await addToLibrary(files);
  if (!added.length) return;
  pushUndo();
  added.forEach(a => addToTimeline(a, 'main', true));
  renderBin(); renderAll();
  toast(added.length === 1 ? 'Guardado en la biblioteca y añadido a la línea de tiempo' : `${added.length} archivos guardados en la biblioteca y añadidos`);
}
$('#file-input').addEventListener('change', e => { importFiles(e.target.files); e.target.value = ''; });
$('#file-audio').addEventListener('change', e => { importFiles(e.target.files); e.target.value = ''; });
document.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); document.body.classList.add('dropping'); } });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
document.addEventListener('drop', e => {
  e.preventDefault(); document.body.classList.remove('dropping');
  if (!e.dataTransfer || !WS) return;
  if (PROJ) importFiles(e.dataTransfer.files);
  else homeImport(e.dataTransfer.files);
});

/* ---------- Bin & presets ---------- */
const WAVE = '<svg width="40" height="22" viewBox="0 0 40 22" aria-hidden="true"><path d="M2 11h2M7 6v10M12 3v16M17 8v6M22 4v14M27 7v8M32 2v18M37 9v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
function binItem(a) {
  const meta = a.kind === 'image' ? 'Imagen' : a.kind === 'gen' ? 'Generado' : tc(a.duration);
  const acts = a.kind === 'audio'
    ? '<button type="button" data-add="main">Añadir</button>'
    : '<button type="button" data-add="main" title="Añadir al final de la pista de video">+ Pista</button><button type="button" data-add="over" title="Poner encima del video en la posición del cabezal">Encima</button>';
  return `<div class="bin-item" data-asset="${a.id}"><span class="bt"${a.thumb ? ` style="background-image:url(${a.thumb})"` : ''}>${a.kind === 'audio' ? WAVE : ''}</span><span class="bn" title="${esc(a.name)}">${esc(a.name)}</span><span class="bm">${meta}</span><div class="bin-acts">${acts}</div></div>`;
}
function renderBin() {
  const all = [...assets.values()];
  const user = all.filter(a => a.kind === 'video' || a.kind === 'image'), aud = all.filter(a => a.kind === 'audio');
  $('#bin-title').textContent = WS ? `Biblioteca de ${WS.name}` : 'Biblioteca del espacio';
  $('#bin-user').innerHTML = user.length ? user.map(binItem).join('') : '<p class="empty">La biblioteca de este espacio está vacía. Importa logos, intros o clips y quedarán disponibles para todos sus videos.</p>';
  $('#bin-gen').innerHTML = all.filter(a => a.kind === 'gen').map(binItem).join('');
  $('#bin-audio').innerHTML = aud.length ? aud.map(binItem).join('') : '<p class="empty">Importa una canción y se coloca en el cabezal, ajustada al largo del video.</p>';
}
document.querySelector('.side-l').addEventListener('click', e => {
  const add = e.target.closest('[data-add]');
  if (add) {
    const a = assets.get(add.closest('[data-asset]').dataset.asset);
    if (addToTimeline(a, add.dataset.add)) toast(add.dataset.add === 'over' ? 'Añadido encima. Muévelo y cambia su tamaño en la vista previa.' : 'Añadido a la línea de tiempo');
    return;
  }
  const tp = e.target.closest('[data-tpreset]');
  if (tp) return addText(tp.dataset.tpreset);
  const cpb = e.target.closest('[data-cpreset]');
  if (cpb) { pushUndo(); S.capStyle.preset = cpb.dataset.cpreset; syncCapControls(); dirty = true; return; }
  const hl = e.target.closest('[data-hl]');
  if (hl) { pushUndo(); S.capStyle.hlColor = hl.dataset.hl; syncCapControls(); dirty = true; return; }
  const tab = e.target.closest('.tab');
  if (tab) {
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t === tab));
    ['media', 'text', 'subs', 'audio'].forEach(k => { $('#tab-' + k).hidden = k !== tab.dataset.tab; });
  }
});
// The template's text style comes first, shown with the workspace colour and marked.
function renderTextPresets() {
  const T = WS ? tplOf(WS).text : null;
  const order = Object.keys(TSTYLES).sort((a, b) => (T && b === T.style) - (T && a === T.style));
  $('#text-presets').innerHTML = order.map(k => {
    const s = TSTYLES[k], own = T && T.style === k;
    return `<button type="button" class="tp${own ? ' tp-tpl' : ''}" data-tpreset="${k}" style="font-family:${s.font.replace(/"/g, "'")};font-weight:${s.weight};color:${own ? T.color : s.color}">${s.label}${own ? '<small>Plantilla del espacio</small>' : ''}</button>`;
  }).join('');
}
renderTextPresets();

/* ---------- Automatic subtitles ---------- */
const pcmCache = new Map();
async function pcm16k(url) {
  if (pcmCache.has(url)) return pcmCache.get(url);
  let out = null;
  try {
    const buf = await (await fetch(url)).arrayBuffer();
    const ab = await new OfflineAudioContext(1, SR, SR).decodeAudioData(buf);
    out = new Float32Array(ab.length);
    for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / ab.numberOfChannels; }
  } catch (e) { out = null; }
  pcmCache.set(url, out);
  return out;
}
async function buildMix(includeMusic) {
  const n = Math.ceil(totalDur() * SR), mix = new Float32Array(n);
  let any = false;
  const add = async (a, srcIn, srcOut, tlStart, speed, vol) => {
    if (!a || !a.url || vol <= 0 || (a.kind !== 'video' && a.kind !== 'audio')) return;
    const pcm = await pcm16k(a.url);
    if (!pcm) return;
    any = true;
    const count = Math.floor((srcOut - srcIn) / speed * SR), s0 = Math.round(tlStart * SR);
    for (let i = 0; i < count; i++) {
      const si = Math.floor((srcIn + i / SR * speed) * SR), di = s0 + i;
      if (si >= pcm.length || di >= n) break;
      if (di >= 0) mix[di] += pcm[si];
    }
  };
  let s = 0;
  for (const c of S.clips) { await add(assets.get(c.assetId), c.in, c.out, s, c.speed, c.volume); s += clipDur(c); }
  for (const o of S.overlays) await add(assets.get(o.assetId), o.in, o.out, o.start, o.speed, o.volume);
  if (includeMusic) for (const au of S.audio) await add(assets.get(au.assetId), au.in, au.out, au.start, 1, au.volume);
  for (let i = 0; i < n; i++) mix[i] = clamp(mix[i], -1, 1);
  return any ? mix : null;
}
function groupWords(words, maxWords) {
  words = window.TijeraSplit.cleanWords(words); // repairs stretched and duplicated Whisper words
  const groups = [];
  let cur = [];
  const flush = () => { if (cur.length) groups.push(cur); cur = []; };
  words.forEach((w, i) => {
    const next = words[i + 1];
    cur.push(w);
    const len = w.end - cur[0].start, gap = next ? next.start - w.end : 0;
    if (cur.length >= maxWords || /[.!?…]$/.test(w.w) || (/[,;:]$/.test(w.w) && cur.length >= 2) || gap > 0.7 || len > 3.2) flush();
  });
  flush();
  return groups.map((g, i) => {
    const start = g[0].start, nextStart = groups[i + 1] ? groups[i + 1][0].start : Infinity;
    let end = Math.max(g[g.length - 1].end, start + 0.5) + 0.25;
    end = Math.max(start + 0.2, Math.min(end, nextStart));
    return { id: nid('k'), start, dur: end - start, words: g.map(w => ({ ...w })), text: g.map(w => w.w).join(' ') };
  });
}
function setSubStatus(text, progress) {
  $('#sub-status').hidden = !text;
  $('#sub-status-text').textContent = text || '';
  const bar = $('#sub-bar').parentElement;
  bar.classList.toggle('indeterminate', progress == null);
  if (progress != null) $('#sub-bar').style.width = clamp(progress, 0, 100).toFixed(0) + '%';
}
if (!desktop) { $('#sub-unavailable').hidden = false; $('#sub-run').disabled = true; }
else {
  const files = {};
  desktop.onAsrProgress(p => {
    if (p.stage === 'transcribe') return setSubStatus('Escuchando y escribiendo los subtítulos… Puede tardar un poco más que la duración del video.', null);
    if (p.status === 'progress' && p.total) {
      files[p.file] = [p.loaded, p.total];
      const [l, t] = Object.values(files).reduce((s, [a, b]) => [s[0] + a, s[1] + b], [0, 0]);
      setSubStatus(`Descargando el modelo de voz (solo la primera vez)… ${Math.round(l / 1048576)} de ${Math.round(t / 1048576)} MB`, l / t * 100);
    } else if (p.status === 'initiate' || p.status === 'ready') setSubStatus('Preparando el modelo de voz…', null);
  });
}
$('#sub-words').addEventListener('input', e => { $('#o-sub-words').textContent = e.target.value; });
$('#sub-run').addEventListener('click', async () => {
  if (!desktop) return;
  if (totalDur() <= 0) return toast('Añade un video con voz primero');
  const btn = $('#sub-run');
  btn.disabled = true;
  try {
    if (S.playing) pause();
    setSubStatus('Extrayendo el audio de tus clips…', null);
    const mix = await buildMix($('#sub-music').checked);
    if (!mix) { setSubStatus(''); return toast('No encontré audio en la línea de tiempo. Importa un video con voz.'); }
    const res = await desktop.transcribe(mix, { model: $('#sub-model').value, language: $('#sub-lang').value });
    if (!res.words.length) { setSubStatus(''); return toast('No se detectó voz en el audio'); }
    pushUndo();
    S.captions = groupWords(res.words, Number($('#sub-words').value));
    setSubStatus(`Listo: ${S.captions.length} subtítulos y ${res.words.length} palabras. Haz clic en uno para corregirlo.`, 100);
    renderAll();
  } catch (err) {
    setSubStatus('');
    toast('No se pudieron generar los subtítulos: ' + String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  } finally {
    btn.disabled = false;
  }
});
$('#cap-presets').innerHTML = Object.entries(CAP_PRESETS).map(([k, s]) => `<button type="button" class="tsb" data-cpreset="${k}" style="font-family:${s.font.replace(/"/g, "'")};font-weight:${s.weight};color:${s.color}">${s.label}</button>`).join('');
$('#cap-hl-colors').innerHTML = HL_COLORS.map(c => `<button type="button" class="sw" data-hl="${c}" style="background:${c}" aria-label="Resaltado ${c}"></button>`).join('');
function syncCapControls() {
  const cs = S.capStyle;
  document.querySelectorAll('[data-cpreset]').forEach(b => b.classList.toggle('on', b.dataset.cpreset === cs.preset));
  document.querySelectorAll('[data-hl]').forEach(b => b.classList.toggle('on', b.dataset.hl === cs.hlColor));
  $('#cap-hl').checked = cs.hl; $('#cap-upper').checked = cs.upper;
  $('#cap-size').value = cs.size; $('#o-cap-size').textContent = Math.round(cs.size * 100);
}
$('#cap-hl').addEventListener('change', e => { pushUndo(); S.capStyle.hl = e.target.checked; dirty = true; });
$('#cap-upper').addEventListener('change', e => { pushUndo(); S.capStyle.upper = e.target.checked; dirty = true; });
$('#cap-size').addEventListener('pointerdown', pushUndo);
$('#cap-size').addEventListener('input', e => { S.capStyle.size = Number(e.target.value); $('#o-cap-size').textContent = Math.round(S.capStyle.size * 100); dirty = true; });
$('#cap-from-tpl').addEventListener('click', () => {
  if (!WS) return;
  pushUndo(); S.capStyle = { ...tplOf(WS).caption }; syncCapControls(); dirty = true;
  toast('Subtítulos con el estilo de la plantilla del espacio');
});
$('#sub-clear').addEventListener('click', () => {
  if (!S.captions.length) return toast('No hay subtítulos para borrar');
  pushUndo(); S.captions = []; if (S.sel && S.sel.type === 'cap') S.sel = null;
  setSubStatus(''); renderAll(); toast('Subtítulos borrados. Ctrl+Z para recuperarlos.');
});
const srtTime = t => { const ms = Math.max(0, Math.round(t * 1000)); return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`; };
$('#sub-srt').addEventListener('click', () => {
  if (!S.captions.length) return toast('Genera los subtítulos primero');
  const srt = [...S.captions].sort((a, b) => a.start - b.start)
    .map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.start + c.dur)}\n${c.text}\n`).join('\n');
  saveBlob(new Blob([srt], { type: 'text/plain' }), baseName() + '.srt', [{ name: 'Subtítulos SRT', extensions: ['srt'] }]);
});

/* ---------- Saving files ---------- */
const baseName = () => ($('#proj-name').value || 'video').trim().replace(/[\\/:*?"<>|]+/g, '').slice(0, 80) || 'video';
let lastSaved = null;
async function saveBlob(blob, filename, filters) {
  if (desktop) {
    try {
      const p = await desktop.saveFile(await blob.arrayBuffer(), filename, filters);
      if (p) { lastSaved = p; toast('Guardado en ' + p); }
      return p;
    } catch (e) { toast('No se pudo guardar el archivo'); return null; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  return null;
}

/* ---------- Export ---------- */
let rec = null, chunks = [], recMime = '', cancelled = false, exportUrl = null, exportBlob = null;
function pickMime() {
  const opts = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  return opts.find(m => { try { return MediaRecorder.isTypeSupported(m); } catch (e) { return false; } }) || '';
}
async function startExport() {
  if (exporting) return;
  if (totalDur() <= 0) return toast('Añade al menos un clip antes de exportar');
  ensureAudio(); pause();
  recMime = pickMime();
  cancelled = false; chunks = [];
  $('#ex-total').textContent = '/ ' + tc(totalDur());
  showExportProgress('Grabando en tiempo real. Deja la ventana abierta hasta que termine.', 0, 0);
  exporting = true;
  S.t = 0; syncMedia();
  await new Promise(r => setTimeout(r, 400));
  if (cancelled) return;
  drawFrame();
  const stream = cv.captureStream(FPS);
  if (exportDest) exportDest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
  try {
    rec = new MediaRecorder(stream, recMime ? { mimeType: recMime, videoBitsPerSecond: 10e6 } : { videoBitsPerSecond: 10e6 });
  } catch (e) {
    exporting = false; $('#export-modal').hidden = true;
    return toast('No se pudo iniciar la grabación');
  }
  recMime = rec.mimeType || recMime || 'video/webm';
  rec.ondataavailable = ev => { if (ev.data && ev.data.size) chunks.push(ev.data); };
  rec.onstop = () => {
    stream.getVideoTracks().forEach(t => t.stop());
    if (cancelled) { $('#export-modal').hidden = true; return; }
    exportBlob = new Blob(chunks, { type: recMime.split(';')[0] });
    if (exportUrl) URL.revokeObjectURL(exportUrl);
    exportUrl = URL.createObjectURL(exportBlob);
    $('#ex-video').src = exportUrl;
    const [W, H] = DIMS[S.aspect];
    $('#ex-info').textContent = `${recMime.includes('mp4') ? 'MP4' : 'WebM'} · ${W}×${H} · ${FPS} fps · ${tc(totalDur())} · ${(exportBlob.size / 1048576).toFixed(1).replace('.', ',')} MB`;
    $('#ex-done-title').textContent = 'Tu video está listo'; $('#ex-err').hidden = true;
    setDoneButtons(false);
    $('#ex-progress').hidden = true; $('#ex-done').hidden = false;
  };
  rec.start(250);
  play();
}
function finishExport() {
  exporting = false;
  if (rec && rec.state !== 'inactive') setTimeout(() => rec.state !== 'inactive' && rec.stop(), 150);
  dirty = true;
}
$('#ex-cancel').addEventListener('click', () => {
  if (ffJob) { ffCancelled = true; desktop.exporter.cancel(ffJob.id); return; }
  cancelled = true; exporting = false; pause();
  if (rec && rec.state !== 'inactive') rec.stop(); else $('#export-modal').hidden = true;
});
$('#ex-close').addEventListener('click', () => { $('#ex-video').pause(); $('#export-modal').hidden = true; });
$('#ex-save').addEventListener('click', async () => {
  if (!exportBlob) return;
  const ext = recMime.includes('mp4') ? 'mp4' : 'webm';
  const p = await saveBlob(exportBlob, `${baseName()}.${ext}`, [{ name: 'Video', extensions: [ext] }]);
  if (p) $('#ex-show').hidden = false;
});
$('#ex-show').addEventListener('click', () => { if (desktop && lastSaved) desktop.showInFolder(lastSaved); });
$('#ex-open').addEventListener('click', () => { if (desktop && lastSaved) desktop.openFile(lastSaved); });

/* ---------- FFmpeg export (desktop) ---------- */
const even = v => Math.max(2, Math.round(v / 2) * 2);
const num = v => Number(Number(v).toFixed(4));
const cleanErr = err => String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const mixer = m => 'colorchannelmixer=' + ['r', 'g', 'b'].map((o, i) => ['r', 'g', 'b'].map((c, j) => `${o}${c}=${num(m[i][j])}`).join(':')).join(':');
// The canvas CSS filter string -> FFmpeg filters, in the same order.
function ffFilters(css) {
  const out = [];
  for (const m of css.matchAll(/([a-z-]+)\(([-\d.]+)(?:deg)?\)/g)) {
    const v = Number(m[2]), k = 1 - v;
    switch (m[1]) {
      case 'brightness': out.push(`colorchannelmixer=rr=${v}:gg=${v}:bb=${v}`); break;
      case 'contrast': out.push(`eq=contrast=${v}`); break;
      case 'saturate': out.push(`eq=saturation=${v}`); break;
      case 'hue-rotate': out.push(`hue=h=${v}`); break;
      case 'grayscale': out.push(mixer([
        [0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k],
        [0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k],
        [0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k]])); break;
      case 'sepia': out.push(mixer([
        [0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k],
        [0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k],
        [0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k]])); break;
    }
  }
  return out;
}
// Moments where the text/caption layer looks different; between them one still image is enough.
function graphicsTimes(total) {
  const set = new Set([0]);
  const add = t => { const q = Math.round(t * FPS) / FPS; if (q >= 0 && q < total) set.add(q); };
  const ramp = (a, b) => { for (let t = a; t < b; t += 1 / FPS) add(t); };
  for (const x of S.texts) {
    add(x.start); add(x.start + x.dur);
    for (const [a0, a1] of FX.animatedRanges(x.fx, x.start, x.dur)) ramp(a0, a1);
    if (!x.anim || x.anim === 'none') continue;
    if (x.anim === 'escribir') ramp(x.start, x.start + 1.2);
    else if (x.anim !== 'none') ramp(x.start, x.start + 0.45);
    if (x.anim === 'fade') ramp(x.start + x.dur - 0.35, x.start + x.dur);
  }
  for (const c of S.captions) { add(c.start); add(c.start + c.dur); ramp(c.start, c.start + 0.12); c.words.forEach(w => add(w.start)); }
  return [...set].sort((a, b) => a - b);
}
const canvasBlob = (c, type, q) => new Promise(r => c.toBlob(r, type, q));
const textBuf = s => new TextEncoder().encode(s).buffer;
let ffJob = null, ffCancelled = false;
function showExportProgress(phase, percent, time) {
  $('#export-modal').hidden = false; $('#ex-progress').hidden = false; $('#ex-done').hidden = true;
  $('#ex-phase').textContent = phase;
  $('#ex-bar').style.width = clamp(percent || 0, 0, 100).toFixed(1) + '%';
  $('#ex-tc').textContent = time == null ? '' : tc(time);
}
async function exportFFmpeg(opts = { res: 1080, enc: 'libx264' }) {
  const ex = desktop.exporter, total = totalDur();
  if (exporting) return;
  if (total <= 0) return toast('Añade al menos un clip antes de exportar');
  const brand = WS && S.brand !== false ? tplOf(WS).logo : null, logoAsset = brand && brand.assetId ? assets.get(brand.assetId) : null;
  const missing = [...S.clips, ...S.overlays, ...S.audio].map(c => assets.get(c.assetId)).concat(logoAsset ? [logoAsset] : []).find(a => a.kind !== 'gen' && !a.path);
  if (missing) return toast(`No encuentro el archivo original de «${missing.name}». Vuelve a importarlo.`);
  // The workspace's default folder saves without asking; otherwise ask where to save.
  let outPath = null;
  if (WS && WS.exportDir) {
    try { outPath = await desktop.ws.exportPath(WS.exportDir, baseName() + '.mp4'); }
    catch (e) { toast('No se puede usar la carpeta del espacio. Elige dónde guardar este video.'); }
  }
  if (!outPath) outPath = await ex.choose(baseName() + '.mp4', [{ name: 'Video MP4', extensions: ['mp4'] }]);
  if (!outPath) return;
  pause();
  const [W, H] = exportDims(S.aspect, opts.res), savedT = S.t;
  exporting = true; rendering = true; ffCancelled = false;
  $('#ex-total').textContent = '/ ' + tc(total);
  showExportProgress('Preparando…', 0);
  const job = ffJob = await ex.begin();
  const stopProgress = ex.onProgress(p => {
    if (!ffCancelled) showExportProgress(`Codificando con FFmpeg · ${p.speed.toFixed(1).replace('.', ',')}× más rápido que el tiempo real`, p.time / total * 100, p.time);
  });
  try {
    const inputs = [], graph = [], audio = [];
    const input = args => { inputs.push(...args.map(String)); return inputs.filter(a => a === '-i').length - 1; };
    const check = () => { if (ffCancelled) throw new Error('cancelled'); };
    const layers = [], ML = mainLayout();
    S.clips.forEach((c, j) => layers.push({ it: c, start: ML.starts[j], dur: clipDur(c), main: true,
      din: j ? ML.ds[j - 1] : 0, dout: ML.ds[j], tr: ML.ds[j] > 0 ? c.trans.type : null }));
    for (const o of byTrack(S.overlays)) layers.push({ it: o, start: o.start, dur: clipDur(o), main: false });
    const videoPaths = [...new Set(layers.map(l => assets.get(l.it.assetId)).filter(a => a.kind === 'video').map(a => a.path))];
    const probe = await ex.probe(videoPaths);
    const genTotal = layers.filter(l => assets.get(l.it.assetId).kind === 'gen').reduce((n, l) => n + Math.ceil(l.dur * FPS), 0);
    let genDone = 0;
    const gc = document.createElement('canvas'); gc.width = W; gc.height = H;
    const g2 = gc.getContext('2d');

    // Main-track clips become full frames joined with concat; overlay layers are composited on top.
    layers.forEach((L, i) => { L.i = i; });
    const mainParts = [], layerOps = [];
    for (const L of layers) {
      check();
      const { it, i } = L, a = assets.get(it.assetId), tf = it.tf, frames = Math.max(1, Math.ceil(L.dur * FPS));
      // Padding with the last frame guarantees exactly `frames` frames, which the transitions' offsets rely on.
      const trim = `fps=${FPS},tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${frames}`;
      let src, sw, sh, prescaled = false;
      if (a.kind === 'video') {
        const idx = input(['-ss', num(it.in), '-t', num(it.out - it.in), '-i', a.path]);
        src = `[${idx}:v]setpts=(PTS-STARTPTS)/${it.speed},${trim}`; sw = a.w; sh = a.h;
        if (probe[a.path] && it.volume > 0) audio.push({ label: `${idx}:a`, speed: it.speed, vol: it.volume, start: L.start, dur: L.dur, fades: FX.audioFades(it, L.dur, L.din || 0, L.dout || 0) });
      } else if (a.kind === 'image') {
        // Decode and scale the still once, then repeat that frame.
        const k0 = Math.min(W / a.w, H / a.h) * tf.s;
        sw = even(a.w * k0); sh = even(a.h * k0); prescaled = true;
        const idx = input(['-i', a.path]);
        src = `[${idx}:v]scale=${sw}:${sh},loop=loop=${frames - 1}:size=1:start=0,setpts=N/${FPS}/TB,${trim}`;
      } else {
        for (let f = 0; f < frames; f++) {
          check();
          GENS[a.gen].draw(g2, W, H, it.in + f / FPS * it.speed);
          await ex.write(job.id, `gen${i}/${pad(f, 5)}.jpg`, await (await canvasBlob(gc, 'image/jpeg', 0.92)).arrayBuffer());
          if (++genDone % 15 === 0) showExportProgress(`Preparando clips generados… ${genDone} de ${genTotal} fotogramas`, genDone / genTotal * 100);
        }
        const idx = input(['-framerate', FPS, '-i', `gen${i}/%05d.jpg`]);
        src = `[${idx}:v]setpts=PTS-STARTPTS,${trim}`; sw = W; sh = H;
      }
      // Colour filters run after resizing (fewer pixels), on the small blur source and on the visible frame.
      const fx = ffFilters(filterOf(it)).map(f => ',' + f).join('');
      const k = prescaled ? 1 : Math.min(W / sw, H / sh) * tf.s, rad = num(tf.r * Math.PI / 180);
      const fg = [`scale=${even(sw * k)}:${even(sh * k)}${fx}`, 'format=yuva420p'];
      if (rad) fg.push(`rotate=${rad}:c=none:ow=rotw(${rad}):oh=roth(${rad})`);
      if (!L.main && it.opacity < 1) fg.push('format=rgba', `colorchannelmixer=aa=${num(it.opacity)}`, 'format=yuva420p');
      const fw = even(sw * k), fh = even(sh * k);
      if (L.main) {
        const fills = Math.abs(W / H - sw / sh) < 0.02 && tf.s >= 1 && tf.r === 0 && tf.x === 0.5 && tf.y === 0.5;
        if (fills) graph.push(`${src},scale=${W}:${H}${fx},setsar=1,format=yuv420p[m${i}]`);
        else {
          const bw = even(W / 8), bh = even(H / 8);
          graph.push(`${src},split[bs${i}][fs${i}]`);
          // Blur and darken at 1/8 size, then upscale: same look, a fraction of the work.
          graph.push(`[bs${i}]scale=${bw}:${bh}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${bw}:${bh}${fx},boxblur=4:2,format=yuv420p,lutyuv=y=16+(val-16)*0.62:u=128+(val-128)*0.62:v=128+(val-128)*0.62,scale=${W}:${H}:flags=fast_bilinear[bg${i}]`);
          graph.push(`[fs${i}]${fg.join(',')}[fg${i}]`);
          graph.push(`[bg${i}][fg${i}]overlay=x=${num(tf.x * W)}-w/2:y=${num(tf.y * H)}-h/2:shortest=1,setsar=1,format=yuv420p[m${i}]`);
        }
        // The clip's own animation moves the whole frame over black, on the clip's local clock.
        let lab = `m${i}`;
        const e = FX.ffmpegExprs(it.fx, 0, L.dur, W / 2, H / 2, W / 2, H / 2, W, H);
        if (e.scale || e.dx || e.dy) {
          const sc = FX.ffmpegScale(e.scale);
          graph.push(`color=c=black:s=${W}x${H}:r=${FPS}:d=${num(frames / FPS + 1)},format=yuv420p[mk${i}]`);
          if (sc) { graph.push(`[${lab}]${sc}[ms${i}]`); lab = `ms${i}`; }
          graph.push(`[mk${i}][${lab}]overlay=x='${W / 2}-w/2+(${e.dx || 0})':y='${H / 2}-h/2+(${e.dy || 0})':shortest=1,setsar=1,format=yuv420p[mx${i}]`);
          lab = `mx${i}`;
        }
        if (e.fades.length) { graph.push(`[${lab}]${e.fades.map(f => `fade=t=${f.type}:st=${num(f.st)}:d=${num(f.d)}`).join(',')}[mf${i}]`); lab = `mf${i}`; }
        mainParts.push({ label: `[${lab}]`, n: frames, tr: L.tr, d: L.dout });
      } else {
        const t0 = num(L.start), cx = tf.x * W, cy = tf.y * H, r = Math.hypot(fw, fh) / 2;
        const e = FX.ffmpegExprs(it.fx, L.start, L.dur, cx, cy, r, r, W, H), sc = FX.ffmpegScale(e.scale);
        const anim = (sc ? ',' + sc : '') + e.fades.map(f => `,fade=t=${f.type}:st=${num(f.st)}:d=${num(f.d)}:alpha=1`).join('');
        graph.push(`${src},${fg.join(',')},setpts=PTS+${t0}/TB${anim}[fg${i}]`);
        const pos = `x='${num(cx)}-w/2+(${e.dx || 0})':y='${num(cy)}-h/2+(${e.dy || 0})'`;
        layerOps.push({ i, op: `overlay=${pos}:eof_action=pass:enable='between(t,${t0},${num(L.start + L.dur)})'` });
      }
    }
    if (mainParts.length) {
      // Clips are joined one by one: xfade where there is a transition (both clips overlap), concat elsewhere.
      let cur = mainParts[0].label, len = mainParts[0].n;
      for (let j = 1; j < mainParts.length; j++) {
        const prev = mainParts[j - 1], p = mainParts[j], out = `[mc${j}]`;
        if (prev.tr) {
          const dF = clamp(Math.round(prev.d * FPS), 1, Math.min(prev.n, p.n) - 1);
          graph.push(`${cur}${p.label}xfade=transition=${prev.tr}:duration=${num(dF / FPS)}:offset=${num((len - dF) / FPS)}${out}`);
          len += p.n - dF;
        } else { graph.push(`${cur}${p.label}concat=n=2:v=1:a=0${out}`); len += p.n; }
        cur = out;
      }
      const tail = total - len / FPS;
      graph.push(`${cur}${tail > 0.5 / FPS ? `tpad=stop_mode=add:stop_duration=${num(tail)}:color=black` : 'null'}[base]`);
    } else graph.push(`color=c=black:s=${W}x${H}:r=${FPS}:d=${num(total)},format=yuv420p[base]`);
    let cur = 'base';
    for (const { i, op } of layerOps) { graph.push(`[${cur}][fg${i}]${op}[o${i}]`); cur = `o${i}`; }

    // Workspace logo, above the clips and below texts and subtitles.
    if (logoAsset && logoAsset.kind === 'image') {
      const r = logoRect(W, H, logoAsset, brand), li = input(['-i', logoAsset.path]);
      graph.push(`[${li}:v]scale=${even(r.w)}:${even(r.h)},format=rgba,colorchannelmixer=aa=${num(brand.opacity)},format=yuva420p,loop=loop=${Math.ceil(total * FPS) - 1}:size=1:start=0,setpts=N/${FPS}/TB[logo]`);
      graph.push(`[${cur}][logo]overlay=x=${Math.round(r.x)}:y=${Math.round(r.y)}:eof_action=pass[olog]`);
      cur = 'olog';
    }
    if (S.texts.length || S.captions.length) {
      const times = graphicsTimes(total), gfx = document.createElement('canvas');
      gfx.width = W; gfx.height = H;
      ctx = gfx.getContext('2d');
      const list = ['ffconcat version 1.0'];
      for (let j = 0; j < times.length; j++) {
        check();
        S.t = times[j] + 1e-4;
        ctx.clearRect(0, 0, W, H);
        drawGraphics(W, H);
        const name = `gfx/${pad(j, 5)}.png`;
        await ex.write(job.id, name, await (await canvasBlob(gfx, 'image/png')).arrayBuffer());
        list.push(`file '${name}'`, `duration ${num((j + 1 < times.length ? times[j + 1] : total) - times[j])}`);
        if (j % 10 === 0) showExportProgress(`Preparando textos y subtítulos… ${j + 1} de ${times.length} imágenes`, j / times.length * 100);
      }
      list.push(`file 'gfx/${pad(times.length - 1, 5)}.png'`);
      ctx = previewCtx;
      await ex.write(job.id, 'gfx.ffconcat', textBuf(list.join('\n') + '\n'));
      const gi = input(['-f', 'concat', '-safe', 0, '-i', 'gfx.ffconcat']);
      // Convert each still once (before fps duplicates it) and only blend while some text is on screen.
      graph.push(`[${gi}:v]setpts=PTS-STARTPTS,format=yuva420p,fps=${FPS}[gfx]`);
      const spans = [...S.texts, ...S.captions].map(x => [x.start, x.start + x.dur]).sort((p, q) => p[0] - q[0]);
      const merged = [];
      for (const [a0, a1] of spans) { const m = merged[merged.length - 1]; if (m && a0 <= m[1] + 0.05) m[1] = Math.max(m[1], a1); else merged.push([a0, a1]); }
      graph.push(`[${cur}][gfx]overlay=0:0:eof_action=pass:enable='${FX.enableExpr(merged)}'[ogfx]`);
      cur = 'ogfx';
    }
    graph.push(`[${cur}]format=yuv420p[vout]`);

    for (const au of S.audio) {
      if (au.volume <= 0) continue;
      const idx = input(['-ss', num(au.in), '-t', num(au.out - au.in), '-i', assets.get(au.assetId).path]);
      const d = au.out - au.in;
      audio.push({ label: `${idx}:a`, speed: 1, vol: au.volume, start: au.start, dur: d, fades: FX.audioFades(au, d) });
    }
    const tempo = v => v === 1 ? [] : v > 2 ? ['atempo=2', `atempo=${num(v / 2)}`] : v < 0.5 ? ['atempo=0.5', `atempo=${num(v / 0.5)}`] : [`atempo=${v}`];
    // Fades run on the clip's own clock (after the speed change), before it is placed on the timeline.
    const afades = x => {
      const f = x.fades || { fi: 0, fo: 0 }, out = [];
      if (f.fi > 0) out.push(`afade=t=in:st=0:d=${num(f.fi)}`);
      if (f.fo > 0) out.push(`afade=t=out:st=${num(x.dur - f.fo)}:d=${num(f.fo)}`);
      return out;
    };
    audio.forEach((x, j) => graph.push(`[${x.label}]` + ['aresample=48000', 'aformat=channel_layouts=stereo', ...tempo(x.speed), 'asetpts=PTS-STARTPTS', ...afades(x), `volume=${num(x.vol)}`, `adelay=${Math.round(x.start * 1000)}:all=1`].join(',') + `[a${j}]`));
    graph.push(audio.length
      ? audio.map((_, j) => `[a${j}]`).join('') + `amix=inputs=${audio.length}:normalize=0:dropout_transition=0,apad,atrim=0:${num(total)}[aout]`
      : `anullsrc=r=48000:cl=stereo,atrim=0:${num(total)}[aout]`);

    check();
    await ex.write(job.id, 'graph.txt', textBuf(graph.join(';\n')));
    const argsFor = encArgs => [...inputs, '-filter_complex_script', 'graph.txt', '-map', '[vout]', '-map', '[aout]',
      ...encArgs, '-r', String(FPS), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-t', String(num(total)), outPath];
    rendering = false; S.t = savedT; dirty = true;
    let enc = opts.enc, res;
    showExportProgress('Codificando con FFmpeg…', 0, 0);
    try {
      res = await ex.run(job.id, argsFor(await ex.encoderArgs(enc)), total);
    } catch (err) {
      // A GPU can refuse a job (busy, old driver, size limits): finish the export on the processor.
      if (enc === 'libx264' || ffCancelled || /cancelled/.test(cleanErr(err))) throw err;
      enc = 'libx264';
      showExportProgress('La tarjeta gráfica no pudo codificar este video. Exportando con el procesador…', 0, 0);
      res = await ex.run(job.id, argsFor(await ex.encoderArgs(enc)), total);
    }
    const encLabel = enc === 'libx264' ? 'procesador' : 'tarjeta gráfica ' + ((encList || []).find(e => e.id === enc) || { label: '' }).label;
    lastSaved = outPath;
    $('#ex-done-title').textContent = 'Tu video está listo';
    $('#ex-info').textContent = `MP4 · ${W}×${H} · ${FPS} fps · ${tc(total)} · con ${encLabel} · exportado en ${secs(res.seconds)} (${(total / res.seconds).toFixed(1).replace('.', ',')}× el tiempo real)\n${outPath}`;
    $('#ex-err').hidden = true;
    setDoneButtons(true);
    $('#ex-progress').hidden = true; $('#ex-done').hidden = false;
  } catch (err) {
    if (ffCancelled || /cancelled/.test(cleanErr(err))) $('#export-modal').hidden = true;
    else {
      $('#ex-done-title').textContent = 'No se pudo exportar';
      $('#ex-info').textContent = 'FFmpeg devolvió este error:';
      $('#ex-err').textContent = cleanErr(err); $('#ex-err').hidden = false;
      setDoneButtons(null);
      $('#ex-progress').hidden = true; $('#ex-done').hidden = false;
    }
  } finally {
    stopProgress(); ctx = previewCtx; rendering = false; exporting = false; S.t = savedT; dirty = true; ffJob = null;
    ex.cleanup(job.id);
  }
}
// true: FFmpeg file on disk; false: in-memory recording; null: error only.
function setDoneButtons(onDisk) {
  $('#ex-video').hidden = onDisk !== false;
  $('#ex-save').hidden = onDisk !== false;
  $('#ex-open').hidden = onDisk !== true;
  $('#ex-show').hidden = onDisk !== true;
}

/* ---------- Wiring ---------- */
function renderAll() {
  document.querySelectorAll('#aspect-seg button').forEach(b => b.classList.toggle('on', b.dataset.aspect === S.aspect));
  fitCanvas(); renderTimeline(); renderInspector(); dirty = true;
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 3200);
}
$('#btn-play').addEventListener('click', toggle);
$('#btn-undo').addEventListener('click', undo);
/* ---------- Export settings ---------- */
const RES = [[720, '720p', 'HD'], [1080, '1080p', 'Full HD'], [2160, '4K', 'Ultra HD']];
// Export size keeps the project's aspect ratio; the short side is the chosen resolution.
function exportDims(aspect, res) { const [w, h] = DIMS[aspect], k = res / Math.min(w, h); return [even(w * k), even(h * k)]; }
let encList = null;
const xs = {}; // last export choices, loaded on first use
async function openExportSetup() {
  if (exporting) return;
  if (totalDur() <= 0) return toast('Añade al menos un clip antes de exportar');
  pause();
  if (!xs.res) { try { Object.assign(xs, JSON.parse(lsGet('tijera.export')) || {}); } catch (e) { /* first export */ } }
  if (!xs.res) xs.res = 1080;
  $('#export-setup').hidden = false;
  renderExportSetup();
  if (!encList) {
    encList = await desktop.exporter.encoders().catch(() => []);
    if (!xs.enc || (xs.enc !== 'libx264' && !encList.some(e => e.id === xs.enc))) xs.enc = encList[0] ? encList[0].id : 'libx264';
    renderExportSetup();
  }
}
function renderExportSetup() {
  $('#xs-res').innerHTML = RES.map(([r, l, d]) => { const [w, h] = exportDims(S.aspect, r); return `<button type="button" class="opt${xs.res === r ? ' on' : ''}" data-res="${r}"><b>${l}</b><span>${d}</span><span class="mono">${w}×${h}</span></button>`; }).join('');
  let html = '<p class="sec-note">Buscando tu tarjeta gráfica…</p>';
  if (encList) {
    html = (encList.length
      ? encList.map(e => `<button type="button" class="opt${xs.enc === e.id ? ' on' : ''}" data-enc="${e.id}"><b>Tarjeta gráfica · ${e.label}</b><span>Más rápida en 4K y en videos largos, y deja libre el procesador mientras exporta.</span></button>`).join('')
      : '<button type="button" class="opt" disabled><b>Tarjeta gráfica</b><span>No se encontró una tarjeta gráfica que pueda codificar video en este equipo.</span></button>')
      + `<button type="button" class="opt${xs.enc === 'libx264' ? ' on' : ''}" data-enc="libx264"><b>Procesador</b><span>Funciona en cualquier equipo y suele dar archivos algo más pequeños.</span></button>`;
  }
  $('#xs-enc').innerHTML = html;
  $('#xs-dest').textContent = WS && WS.exportDir ? `Se guardará en ${WS.exportDir}` : 'Te preguntaremos dónde guardarlo.';
  $('#xs-go').disabled = !encList;
}
$('#export-setup').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  if (b.dataset.res) xs.res = Number(b.dataset.res);
  else if (b.dataset.enc) xs.enc = b.dataset.enc;
  else if (b.id === 'xs-cancel') { $('#export-setup').hidden = true; return; }
  else if (b.id === 'xs-go') {
    $('#export-setup').hidden = true;
    lsSet('tijera.export', JSON.stringify(xs));
    exportFFmpeg({ res: xs.res, enc: xs.enc });
    return;
  } else return;
  renderExportSetup();
});
$('#btn-export').addEventListener('click', () => (desktop && desktop.exporter ? openExportSetup() : startExport()));
$('#tl-split').addEventListener('click', splitAt);
$('#tl-dup').addEventListener('click', duplicateSel);
$('#tl-del').addEventListener('click', deleteSel);
$('#tl-zoom').addEventListener('input', e => { S.pps = Number(e.target.value); renderTimeline(); });
$('#aspect-seg').addEventListener('click', e => {
  const b = e.target.closest('[data-aspect]');
  if (!b || b.dataset.aspect === S.aspect) return;
  pushUndo(); S.aspect = b.dataset.aspect; renderAll();
});
document.addEventListener('keydown', e => {
  if (!PROJ || !$('#confirm-modal').hidden || !$('#export-setup').hidden) return;
  const tag = e.target.tagName, typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(true).then(() => toast('Video guardado')); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { if (!typing) { e.preventDefault(); undo(); } return; }
  if (typing || e.ctrlKey || e.metaKey || e.altKey || exporting) return;
  if (e.code === 'Space') { e.preventDefault(); if (tag === 'BUTTON') e.target.blur(); toggle(); }
  else if (e.key === 's' || e.key === 'S') splitAt();
  else if (e.key === 'Delete' || e.key === 'Backspace') {
    if (S.sel) { e.preventDefault(); deleteSel(); }
    else if (S.trSel) { e.preventDefault(); transClick({ dataset: { trans: 'none' } }); }
  }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); if (S.playing) pause(); seek(S.t - (e.shiftKey ? 1 : 1 / FPS)); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); if (S.playing) pause(); seek(S.t + (e.shiftKey ? 1 : 1 / FPS)); }
  else if (e.key === 'Escape' && S.sel) select(null);
});
new ResizeObserver(() => { fitCanvas(); renderTimeline(); }).observe($('#stage'));

/* ---------- Workspaces (home screen) ---------- */
const DEFAULT_CAP = () => ({ preset: 'karaoke', x: 0.5, y: 0.8, size: 0.065, hl: true, hlColor: '#f2b134', upper: true });
const DEFAULT_TEMPLATE = () => ({
  aspect: '16:9',
  logo: { assetId: null, corner: 'tr', size: 0.16, opacity: 0.9 },
  text: { style: 'titulo', color: '#ffffff', size: 0.11, bg: false, anim: 'fade' },
  caption: DEFAULT_CAP()
});
// A workspace's template with every field filled in (older workspaces have none).
function tplOf(ws) {
  const d = DEFAULT_TEMPLATE(), t = (ws && ws.template) || {};
  return { ...d, ...t, logo: { ...d.logo, ...(t.logo || {}) }, text: { ...d.text, ...(t.text || {}) }, caption: { ...d.caption, ...(t.caption || {}) } };
}
const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } };
function ago(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'hace un momento';
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  if (s < 172800) return 'ayer';
  return 'el ' + new Date(ts).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
}
function confirmBox(title, text, okLabel) {
  return new Promise(res => {
    $('#cf-title').textContent = title; $('#cf-text').textContent = text; $('#cf-ok').textContent = okLabel;
    $('#confirm-modal').hidden = false;
    const done = v => { $('#confirm-modal').hidden = true; $('#cf-ok').onclick = $('#cf-cancel').onclick = null; res(v); };
    $('#cf-ok').onclick = () => done(true);
    $('#cf-cancel').onclick = () => done(false);
    $('#cf-cancel').focus();
  });
}
let workspaces = [], homeFilter = 'all';
async function showHome(selectId) {
  $('#editor').hidden = true; $('#home').hidden = false;
  workspaces = await desktop.ws.list();
  const want = selectId || (WS && WS.id) || lsGet('tijera.ws');
  WS = workspaces.find(w => w.id === want) || workspaces[0] || null;
  renderHome();
}
function syncWorkspace(ws) {
  WS = ws;
  workspaces = workspaces.map(w => (w.id === ws.id ? ws : w));
  renderHome();
}
function renderHome() {
  $('#ws-nav').innerHTML = workspaces.length
    ? workspaces.map(w => `<button type="button" class="ws-item${WS && w.id === WS.id ? ' on' : ''}" data-ws="${w.id}"><i class="ws-dot" style="background:${w.color}"></i><span><b>${esc(w.name)}</b><small>${w.projects.length} ${w.projects.length === 1 ? 'video' : 'videos'} · ${w.library.length} archivos</small></span></button>`).join('')
    : '<p class="nav-empty">Todavía no hay espacios. Crea uno por cada canal.</p>';
  const main = $('#ws-main');
  if (!WS) {
    main.innerHTML = `<div class="home-empty"><h2>Crea un espacio para cada canal</h2>
      <p>Cada espacio tiene su propia biblioteca de logos, intros, imágenes y música, una plantilla con su logo y estilos de texto, y una carpeta donde se guardan los videos al exportar.</p>
      <div class="row"><button type="button" class="btn primary" data-quick="Gaming">Crear «Gaming»</button><button type="button" class="btn" data-quick="Economía">Crear «Economía»</button><button type="button" class="btn ghost" data-quick="">Otro nombre</button></div></div>`;
    return;
  }
  lsSet('tijera.ws', WS.id);
  const cards = [...WS.projects].sort((a, b) => b.updatedAt - a.updatedAt).map(p => `
    <div class="proj-card" data-open="${p.id}" role="button" tabindex="0" aria-label="Abrir ${esc(p.name)}">
      <div class="pthumb"${p.thumb ? ` style="background-image:url(${p.thumb})"` : ''}>${p.thumb ? '' : 'Video vacío'}<span class="pdur">${tc(p.duration || 0)}</span></div>
      <div class="pinfo"><b>${esc(p.name)}</b><span>Editado ${ago(p.updatedAt)}</span></div>
      <div class="pacts"><button type="button" data-open="${p.id}">Abrir</button><button type="button" class="danger" data-delproj="${p.id}">Borrar</button></div>
    </div>`).join('');
  const lib = WS.library.filter(x => homeFilter === 'all' || x.kind === homeFilter);
  const libHtml = lib.map(x => `<div class="lib-item"><span class="bt"${x.thumb ? ` style="background-image:url(${x.thumb})"` : ''}>${x.kind === 'audio' ? WAVE : ''}</span>
      <span class="bn" title="${esc(x.name)}">${esc(x.name)}</span><span class="bm">${x.kind === 'image' ? 'Imagen' : (x.kind === 'audio' ? 'Audio · ' : 'Video · ') + tc(x.duration || 0)}</span>
      <button type="button" class="lib-del" data-dellib="${x.id}" title="Quitar de la biblioteca" aria-label="Quitar ${esc(x.name)}">×</button></div>`).join('');
  const kinds = [['all', 'Todo'], ['video', 'Videos'], ['image', 'Imágenes'], ['audio', 'Audio']];
  main.innerHTML = `
    <div class="ws-head"><i class="ws-dot" style="background:${WS.color}"></i><input id="ws-name" class="ws-name" value="${esc(WS.name)}" aria-label="Nombre del espacio"></div>
    <section>
      <div class="sec-head"><h3>Videos <span class="count">${WS.projects.length}</span></h3></div>
      <div class="proj-grid">${cards}<button type="button" class="proj-new" id="proj-new"><strong>+ Nuevo video</strong><span>Con la plantilla y la biblioteca de este espacio</span></button></div>
    </section>
    <section>
      <div class="sec-head"><h3>Clips de videos largos <span class="count">${(WS.clipJobs || []).length}</span></h3><span class="spacer"></span><button type="button" class="btn primary small-btn" id="cj-new">Dividir un video en clips</button></div>
      <p class="sec-note">Convierte una clase, un directo o un gameplay largo en varios clips o shorts, cada uno con su título y subtítulos.</p>
      ${(WS.clipJobs || []).length ? `<div class="proj-grid">${[...WS.clipJobs].sort((a, b) => b.updatedAt - a.updatedAt).map(j => `
        <div class="proj-card" data-cj-open="${j.id}" role="button" tabindex="0" aria-label="Abrir ${esc(j.name)}">
          <div class="pthumb"${j.thumb ? ` style="background-image:url(${j.thumb})"` : ''}><span class="pdur">${tc(j.duration || 0).slice(0, 5)} min</span></div>
          <div class="pinfo"><b>${esc(j.name)}</b><span>${j.clipCount ? `${j.clipCount} clips` : 'Sin generar'} · editado ${ago(j.updatedAt)}</span></div>
          <div class="pacts"><button type="button" data-cj-open="${j.id}">Abrir</button><button type="button" class="danger" data-cj-del="${j.id}">Borrar</button></div>
        </div>`).join('')}</div>` : ''}
    </section>
    <section>
      <div class="sec-head"><h3>Carpeta de exportación</h3></div>
      <div class="export-row"><div><b>Los videos de este espacio se guardan en</b><span class="path${WS.exportDir ? ' set' : ''}">${WS.exportDir ? esc(WS.exportDir) : 'Sin carpeta: Tijera preguntará dónde guardar cada video.'}</span></div>
        <button type="button" class="btn" id="ws-folder">${WS.exportDir ? 'Cambiar carpeta' : 'Elegir carpeta'}</button>
        ${WS.exportDir ? '<button type="button" class="btn ghost" id="ws-folder-open">Abrir</button><button type="button" class="btn ghost" id="ws-folder-clear">Quitar</button>' : ''}</div>
    </section>
    ${templateHtml()}
    <section>
      <div class="sec-head"><h3>Biblioteca <span class="count">${WS.library.length}</span></h3>
        <div class="seg">${kinds.map(([k, l]) => `<button type="button" data-filter-kind="${k}" class="${homeFilter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="spacer"></span><label class="btn primary small-btn" for="home-file-input">Añadir archivos</label></div>
      <p class="sec-note">Logos, intros, fondos y música de este canal. Se copian dentro del espacio y puedes usarlos en cualquiera de sus videos. También puedes arrastrarlos a esta ventana.</p>
      <div class="lib-grid">${libHtml || '<p class="empty">No hay archivos de este tipo todavía.</p>'}</div>
    </section>
    <section class="danger-zone"><button type="button" class="btn ghost danger-text" id="ws-delete">Eliminar este espacio</button></section>`;
  ensureLibraryImages();
  renderTplPreview();
}
// Library images of the selected workspace, loaded for the template preview on the home screen.
function ensureLibraryImages() {
  for (const item of WS.library) {
    if (item.kind !== 'image' || assets.has(item.id)) continue;
    const a = assetFromItem(WS, item);
    a.img.addEventListener('load', renderTplPreview);
    assets.set(item.id, a);
  }
}
/* ---------- Workspace template ---------- */
const CORNERS = [['tl', 'Arriba izquierda'], ['tr', 'Arriba derecha'], ['c', 'Centro'], ['bl', 'Abajo izquierda'], ['br', 'Abajo derecha']];
function templateHtml() {
  const T = tplOf(WS), images = WS.library.filter(x => x.kind === 'image');
  const on = (a, b) => (a === b ? ' on' : '');
  const styleBtns = (attr, styles, cur, colorOf) => Object.entries(styles).map(([k, s]) =>
    `<button type="button" class="tsb${on(k, cur)}" ${attr}="${k}" style="font-family:${s.font.replace(/"/g, "'")};font-weight:${s.weight};color:${colorOf ? colorOf(k, s) : s.color}">${s.label}</button>`).join('');
  return `<section>
    <div class="sec-head"><h3>Plantilla del espacio</h3></div>
    <p class="sec-note">Lo que configures aquí se aplica a los videos de este espacio: el logo aparece en todos en el mismo lugar, y los videos, textos y subtítulos nuevos empiezan con estos estilos.</p>
    <div class="tpl">
      <div class="tpl-preview"><canvas id="tpl-canvas" aria-label="Vista previa de la plantilla"></canvas><span class="tpl-tag">Vista previa</span></div>
      <div class="tpl-form">
        <div class="tpl-group"><h4>Formato de los videos nuevos</h4>
          <div class="seg seg-left">${['16:9', '9:16', '1:1'].map(a => `<button type="button" data-tpl-aspect="${a}" class="${T.aspect === a ? 'on' : ''}">${a}</button>`).join('')}</div></div>
        <div class="tpl-group"><h4>Logo</h4>
          ${images.length ? `<select id="tpl-logo" aria-label="Imagen del logo"><option value="">Sin logo</option>${images.map(x => `<option value="${x.id}"${x.id === T.logo.assetId ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`
            : '<p class="sec-note">Añade el logo del canal a la biblioteca (mejor un PNG con fondo transparente) y elígelo aquí.</p>'}
          ${T.logo.assetId ? `<div class="corner-grid" role="group" aria-label="Posición del logo">${CORNERS.map(([k, l]) => `<button type="button" data-tpl-corner="${k}" class="c-${k}${on(k, T.logo.corner)}" title="${l}" aria-label="${l}"></button>`).join('')}</div>
          ${range('tpl-logo-size', 'Tamaño', 0.06, 0.4, 0.01, T.logo.size, pct(T.logo.size))}
          ${range('tpl-logo-opacity', 'Opacidad', 0.2, 1, 0.01, T.logo.opacity, pct(T.logo.opacity))}` : ''}
        </div>
        <div class="tpl-group"><h4>Textos nuevos</h4>
          <div class="tstyles">${styleBtns('data-tpl-tstyle', TSTYLES, T.text.style, k => (k === T.text.style ? T.text.color : TSTYLES[k].color))}</div>
          <div class="swatches">${COLORS.map(c => `<button type="button" class="sw${T.text.color.toLowerCase() === c ? ' on' : ''}" data-tpl-tcolor="${c}" style="background:${c}" aria-label="Color ${c}"></button>`).join('')}<input type="color" id="tpl-tcolor" value="${T.text.color}" aria-label="Otro color"></div>
          ${range('tpl-tsize', 'Tamaño', 0.03, 0.2, 0.005, T.text.size, Math.round(T.text.size * 100))}
          <label class="check" for="tpl-tbg"><input type="checkbox" id="tpl-tbg"${T.text.bg ? ' checked' : ''}> Fondo detrás del texto</label>
          <div class="seg seg-left wrap">${ANIMS.map(([k, l]) => `<button type="button" data-tpl-tanim="${k}" class="${T.text.anim === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        </div>
        <div class="tpl-group"><h4>Subtítulos</h4>
          <div class="tstyles">${styleBtns('data-tpl-cpreset', CAP_PRESETS, T.caption.preset)}</div>
          <div class="swatches">${HL_COLORS.map(c => `<button type="button" class="sw${T.caption.hlColor === c ? ' on' : ''}" data-tpl-hl="${c}" style="background:${c}" aria-label="Resaltado ${c}"></button>`).join('')}</div>
          ${range('tpl-csize', 'Tamaño', 0.03, 0.14, 0.002, T.caption.size, Math.round(T.caption.size * 100))}
          <label class="check" for="tpl-chl"><input type="checkbox" id="tpl-chl"${T.caption.hl ? ' checked' : ''}> Resaltar la palabra que se dice</label>
          <label class="check" for="tpl-cupper"><input type="checkbox" id="tpl-cupper"${T.caption.upper ? ' checked' : ''}> Todo en mayúsculas</label>
        </div>
      </div>
    </div>
  </section>`;
}
// Draws a sample frame with the template's logo, text and caption styles.
function renderTplPreview() {
  const c = document.getElementById('tpl-canvas');
  if (!c || !WS) return;
  const T = tplOf(WS), [W, H] = DIMS[T.aspect];
  c.width = W; c.height = H;
  const saved = { ctx, cap: S.capStyle, t: S.t, hits };
  ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#24345a'); g.addColorStop(1, '#4a2443');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  drawLogo(W, H, T.logo);
  S.t = 100;
  drawText({ id: 'tpl-t', text: 'Texto de ejemplo', start: 0, dur: 1000, x: 0.5, y: 0.45, style: T.text.style, color: T.text.color, size: T.text.size, bg: T.text.bg, anim: 'none' }, W, H);
  S.capStyle = T.caption;
  drawCaption({ id: 'tpl-c', start: 99, dur: 3, words: redistribute('Así se verán tus subtítulos', 99.4, 1.4) }, W, H);
  ctx = saved.ctx; S.capStyle = saved.cap; S.t = saved.t; hits = saved.hits;
}
let tplTimer = null;
// The local copy is the source of truth while editing; disk writes are debounced.
function saveTemplate(T, rerender) {
  WS.template = T;
  workspaces = workspaces.map(w => (w.id === WS.id ? WS : w));
  clearTimeout(tplTimer);
  const id = WS.id;
  tplTimer = setTimeout(() => desktop.ws.setTemplate(id, T).catch(() => toast('No se pudo guardar la plantilla')), 300);
  if (rerender) { const m = $('#ws-main'), top = m.scrollTop; renderHome(); m.scrollTop = top; }
  else renderTplPreview();
}
function templateClick(t) {
  const T = tplOf(WS), d = t.dataset;
  if (d.tplAspect) T.aspect = d.tplAspect;
  else if (d.tplCorner) T.logo.corner = d.tplCorner;
  else if (d.tplTstyle) { const st = TSTYLES[d.tplTstyle]; Object.assign(T.text, { style: d.tplTstyle, color: st.color, size: st.size, bg: st.bg }); }
  else if (d.tplTcolor) T.text.color = d.tplTcolor;
  else if (d.tplTanim) T.text.anim = d.tplTanim;
  else if (d.tplCpreset) T.caption.preset = d.tplCpreset;
  else if (d.tplHl) T.caption.hlColor = d.tplHl;
  else return false;
  saveTemplate(T, true);
  return true;
}
function templateInput(t) {
  if (!t.id || !t.id.startsWith('tpl-')) return false;
  const T = tplOf(WS), v = Number(t.value);
  const out = txt => { const o = document.getElementById('o-' + t.id); if (o) o.textContent = txt; };
  switch (t.id) {
    case 'tpl-logo': T.logo.assetId = t.value || null; saveTemplate(T, true); return true;
    case 'tpl-logo-size': T.logo.size = v; out(pct(v)); break;
    case 'tpl-logo-opacity': T.logo.opacity = v; out(pct(v)); break;
    case 'tpl-tcolor': T.text.color = t.value; break;
    case 'tpl-tsize': T.text.size = v; out(Math.round(v * 100)); break;
    case 'tpl-tbg': T.text.bg = t.checked; break;
    case 'tpl-csize': T.caption.size = v; out(Math.round(v * 100)); break;
    case 'tpl-chl': T.caption.hl = t.checked; break;
    case 'tpl-cupper': T.caption.upper = t.checked; break;
    default: return false;
  }
  saveTemplate(T, false);
  return true;
}
async function createWorkspace(name) {
  const generic = !name;
  const ws = await desktop.ws.create(name || `Espacio ${workspaces.length + 1}`);
  workspaces.push(ws); WS = ws; homeFilter = 'all';
  renderHome();
  if (generic) { const n = $('#ws-name'); n.focus(); n.select(); }
}
async function homeImport(files) {
  if (!WS) return;
  const added = await addToLibrary(files);
  if (added.length) { syncWorkspace(WS); toast(added.length === 1 ? 'Archivo añadido a la biblioteca' : `${added.length} archivos añadidos a la biblioteca`); }
}
async function newProject() {
  try {
    const p = await desktop.ws.projCreate(WS.id, `Video ${WS.projects.length + 1}`);
    const T = tplOf(WS);
    const empty = { version: 1, aspect: T.aspect, brand: true, clips: [], overlays: [], texts: [], captions: [], audio: [], capStyle: { ...T.caption } };
    WS = await desktop.ws.projWrite(WS.id, p.id, empty, { name: p.name, duration: 0, thumb: null });
    await openProject(p.id);
  } catch (e) { toast(cleanErr(e)); }
}
function loadWorkspaceAssets() {
  for (const [id, a] of assets) if (a.kind !== 'gen') { if (a.el) { a.el.pause(); a.el.remove(); } assets.delete(id); }
  clipMedia.forEach(h => { h.el.pause(); h.el.remove(); });
  clipMedia.clear();
  for (const item of WS.library) assets.set(item.id, assetFromItem(WS, item));
}
async function openProject(pid) {
  const p = WS.projects.find(x => x.id === pid);
  if (!p) return;
  const data = (await desktop.ws.projRead(WS.id, pid)) || {};
  loadWorkspaceAssets();
  const lost = [];
  const keep = list => (list || []).filter(x => (assets.has(x.assetId) ? true : (lost.push(x), false)));
  Object.assign(S, {
    aspect: data.aspect || '16:9', clips: keep(data.clips), overlays: keep(data.overlays), audio: keep(data.audio),
    // Texts saved before animations had durations carry a fixed entry animation in `anim`.
    texts: (data.texts || []).map(x => x.fx || !x.anim || x.anim === 'none' ? x : { ...x, fx: FX.fromLegacyAnim(x.anim) || FX.empty(), anim: 'none' }),
    trSel: null, stopAt: null, sharp: data.sharp || null, captions: data.captions || [], capStyle: { ...DEFAULT_CAP(), ...(data.capStyle || {}) }, brand: data.brand !== false,
    t: 0, sel: null, playing: false
  });
  undoStack.length = 0;
  PROJ = { id: pid };
  $('#proj-name').value = p.name;
  $('#ws-chip span').textContent = WS.name;
  $('#ws-chip .ws-dot').style.background = WS.color;
  $('#home').hidden = true; $('#editor').hidden = false;
  setSubStatus('');
  lastSavedKey = saveKey(); setSaveStatus('Guardado');
  renderBin(); renderTextPresets(); syncCapControls(); updatePlayBtn(); renderAll();
  if (lost.length) toast(`${lost.length} clips usaban archivos que ya no están en la biblioteca y se quitaron.`);
  if (window.TijeraSharp) window.TijeraSharp.projectOpened();
}
$('#home').addEventListener('click', async e => {
  const t = e.target.closest('button, [data-open], [data-cj-open]');
  if (!t) return;
  try {
    if (WS && templateClick(t)) return;
    if (t.id === 'home-ai') return window.TijeraClips.openAISettings();
    if (t.id === 'cj-new') return window.TijeraClips.startNew(WS);
    if (t.dataset.cjOpen) return window.TijeraClips.open(WS, t.dataset.cjOpen);
    if (t.dataset.cjDel) {
      const j = WS.clipJobs.find(x => x.id === t.dataset.cjDel);
      if (await confirmBox(`¿Borrar «${j.name}»?`, 'Se borran sus clips, ediciones y transcripción. El video original y los clips ya exportados no se tocan.', 'Borrar')) syncWorkspace(await desktop.clips.remove(WS.id, j.id));
      return;
    }
    if (t.dataset.ws) { WS = workspaces.find(w => w.id === t.dataset.ws); homeFilter = 'all'; renderHome(); }
    else if (t.id === 'ws-new') await createWorkspace('');
    else if (t.dataset.quick !== undefined) await createWorkspace(t.dataset.quick);
    else if (t.dataset.delproj) {
      const p = WS.projects.find(x => x.id === t.dataset.delproj);
      if (await confirmBox(`¿Borrar «${p.name}»?`, 'Se borra este video del espacio. Los archivos de la biblioteca y los videos ya exportados no se tocan.', 'Borrar video')) syncWorkspace(await desktop.ws.projDelete(WS.id, p.id));
    }
    else if (t.dataset.open) await openProject(t.dataset.open);
    else if (t.id === 'proj-new') await newProject();
    else if (t.id === 'ws-folder') {
      const dir = await desktop.ws.chooseFolder(WS.exportDir);
      if (dir) { syncWorkspace(await desktop.ws.setExportDir(WS.id, dir)); toast('Los videos de este espacio se guardarán en ' + dir); }
    }
    else if (t.id === 'ws-folder-open') desktop.ws.openFolder(WS.exportDir);
    else if (t.id === 'ws-folder-clear') syncWorkspace(await desktop.ws.setExportDir(WS.id, null));
    else if (t.dataset.filterKind) { homeFilter = t.dataset.filterKind; renderHome(); }
    else if (t.dataset.dellib) {
      const item = WS.library.find(x => x.id === t.dataset.dellib);
      const used = await desktop.ws.libUsage(WS.id, item.id);
      if (used.length) return toast(`«${item.name}» se usa en: ${used.join(', ')}. Quítalo de esos videos primero.`);
      if (await confirmBox(`¿Quitar «${item.name}»?`, 'Se borra la copia guardada en la biblioteca de este espacio. El archivo original no se toca.', 'Quitar archivo')) {
        const a = assets.get(item.id);
        if (a && a.el) { a.el.pause(); a.el.remove(); }
        assets.delete(item.id);
        syncWorkspace(await desktop.ws.libRemove(WS.id, item.id));
      }
    }
    else if (t.id === 'ws-delete') {
      if (await confirmBox(`¿Eliminar «${WS.name}»?`, `Se borran sus ${WS.projects.length} videos y los ${WS.library.length} archivos de su biblioteca. Los videos ya exportados no se tocan.`, 'Eliminar espacio')) {
        await desktop.ws.remove(WS.id);
        WS = null; lsSet('tijera.ws', '');
        await showHome();
      }
    }
  } catch (err) { toast(cleanErr(err)); }
});
$('#home').addEventListener('keydown', e => {
  const card = e.target.closest && e.target.closest('.proj-card');
  if (card && e.target === card && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    if (card.dataset.cjOpen) window.TijeraClips.open(WS, card.dataset.cjOpen); else openProject(card.dataset.open);
  }
});
$('#home').addEventListener('input', e => { if (WS) templateInput(e.target); });
$('#home').addEventListener('change', async e => {
  if (e.target.id === 'ws-name' && WS) syncWorkspace(await desktop.ws.rename(WS.id, e.target.value.trim() || WS.name));
});
$('#home-file-input').addEventListener('change', e => { homeImport(e.target.files); e.target.value = ''; });

/* ---------- Saving ---------- */
let lastSavedKey = '', saving = false;
// While Sharp previews a proposal, the saved project is the one from before it (only approved changes are kept).
const projData = () => {
  const p = { version: 1, aspect: S.aspect, brand: S.brand !== false, clips: S.clips, overlays: S.overlays, texts: S.texts, captions: S.captions, audio: S.audio, capStyle: S.capStyle, sharp: S.sharp || null };
  const before = window.TijeraSharp && window.TijeraSharp.pendingSnapshot();
  return before ? { ...p, ...JSON.parse(before) } : p;
};
const projName = () => ($('#proj-name').value || '').trim() || 'Video sin título';
const saveKey = () => JSON.stringify(projData()) + '|' + projName();
function setSaveStatus(text, pending) { const s = $('#save-status'); s.textContent = text; s.classList.toggle('pending', !!pending); }
function previewThumb() {
  if (totalDur() <= 0) return null;
  try { return makeThumb(cv, cv.width, cv.height); } catch (e) { return null; }
}
async function saveProject(force) {
  if (!PROJ || !WS || rendering || saving) return;
  const key = saveKey();
  if (!force && key === lastSavedKey) return;
  saving = true; setSaveStatus('Guardando…', true);
  try {
    WS = await desktop.ws.projWrite(WS.id, PROJ.id, projData(), { name: projName(), duration: totalDur(), thumb: previewThumb() });
    lastSavedKey = key; setSaveStatus('Guardado');
  } catch (e) { setSaveStatus('No se pudo guardar', true); }
  finally { saving = false; }
}
// Autosave a moment after any change.
setInterval(() => { if (PROJ && !exporting) saveProject(false); }, 2500);
window.addEventListener('beforeunload', () => {
  if (PROJ && WS && saveKey() !== lastSavedKey) desktop.ws.projWriteSync(WS.id, PROJ.id, projData(), { name: projName(), duration: totalDur() });
});
$('#btn-save').addEventListener('click', () => saveProject(true).then(() => toast('Video guardado')));
$('#btn-home').addEventListener('click', async () => {
  if (exporting) return;
  pause();
  if (window.TijeraSharp) await window.TijeraSharp.projectClosing();
  await saveProject(true);
  PROJ = null; S.sel = null;
  await showHome(WS.id);
});

/* ---------- Start ---------- */
function renderGenThumbs() {
  const c = document.createElement('canvas'); c.width = 320; c.height = 180;
  const x = c.getContext('2d');
  for (const a of assets.values()) if (a.kind === 'gen') { GENS[a.gen].draw(x, 320, 180, 1.3); a.thumb = makeThumb(c, 320, 180); }
  renderBin(); renderTimeline();
  if (S.sel) renderInspector();
}
for (const k of ['cuenta', 'aurora', 'atardecer']) assets.set('g-' + k, { id: 'g-' + k, kind: 'gen', gen: k, name: GENS[k].name, duration: Infinity, thumb: null });
renderGenThumbs();
syncCapControls();
updatePlayBtn();
window.TijeraApp = { tplOf, toast, confirmBox, showHome: id => showHome(id) };
// What Sharp (sharp.js) needs from the editor. Sharp edits a copy of the state and swaps it in, so a
// rejected proposal is undone by restoring the snapshot, and an approved one is a single undo step.
async function frameAt(t, maxW = 512) {
  pause();
  const sel = S.sel, trSel = S.trSel, tick = () => new Promise(r => requestAnimationFrame(r));
  S.sel = null; S.trSel = null;
  seek(t);
  const settle = async () => { const t0 = performance.now(); do { await tick(); } while (dirty && performance.now() - t0 < 4000); };
  await settle(); await new Promise(r => setTimeout(r, 200)); dirty = true; await settle();
  const k = Math.min(1, maxW / cv.width), c = document.createElement('canvas');
  c.width = Math.round(cv.width * k); c.height = Math.round(cv.height * k);
  c.getContext('2d').drawImage(cv, 0, 0, c.width, c.height);
  S.sel = sel; S.trSel = trSel; dirty = true;
  return c.toDataURL('image/jpeg', 0.72).split(',')[1];
}
function applyState(st) {
  Object.assign(S, st);
  compactTracks();
  S.t = clamp(S.t, 0, totalDur());
  getSel(); renderAll(); syncCapControls();
}
window.TijeraEditor = {
  get S() { return S; }, get WS() { return WS; }, get PROJ() { return PROJ; }, assets,
  snapshot: snap, restore: s => applyState(JSON.parse(s)), applyState,
  pushUndoSnapshot: s => { undoStack.push(s); if (undoStack.length > 100) undoStack.shift(); },
  visualBase, nid, groupWords, pcm16k, frameAt, seek, pause, toast, totalDur, renderAll,
  thumbOf: a => a.thumb || null,
};
// Used by the end-to-end checks in scripts/ to build a project and drive the editor.
window.__tijeraDebug = { S, assets, visualBase, nid, TF_MAIN, renderAll, mainLayout, totalDur, seek, play, pause, select, exportFFmpeg, isDirty: () => dirty, canvas: cv };
showHome();
if (document.fonts) document.fonts.ready.then(() => { dirty = true; renderGenThumbs(); });
requestAnimationFrame(frame);
})();
