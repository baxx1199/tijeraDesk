// "Dividir en clips": turn a long video into many short clips with a title and subtitles,
// review and edit each one, then export them in batch. Cut-point and reframing math live in
// lib/splitting.js and lib/reframe.js (unit-tested); drawing is shared with the editor (lib/textdraw.js).
(() => {
'use strict';
const $ = s => document.querySelector(s);
const desktop = window.tijera;
const Split = window.TijeraSplit, RF = window.TijeraReframe, D = window.TijeraDraw;
const App = () => window.TijeraApp;
const FPS = 30;
const FMT_LABEL = { '9:16': 'Vertical 9:16', '16:9': 'Horizontal 16:9', '1:1': 'Cuadrado 1:1' };
const MODE_LABEL = { fit: 'Ajustar', center: 'Recorte centrado', track: 'Seguir al hablante' };
const LANGS = [['auto', 'Detectar automáticamente'], ['es', 'Español'], ['en', 'Inglés'], ['pt', 'Portugués']];
const TONES = [['', 'Sin preferencia'], ['informativo', 'Informativo'], ['curioso', 'Curioso'], ['directo', 'Directo'], ['divertido', 'Divertido']];
const HL = ['#f2b134', '#9be37a', '#7ef2e4', '#ff6b8b', '#b99cff'];
const COLORS = ['#ffffff', '#111111', '#f2b134', '#7ef2e4', '#ff6b8b', '#9be37a'];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (t, tenths) => Split.formatTime(t, tenths);
const dur = c => c.end - c.start;
const secs = t => (Math.round(t * 10) / 10).toFixed(1).replace('.', ',') + ' s';
const nid = () => Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 7);
const toast = m => App().toast(m);
const cleanErr = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

let WS = null, JOB = null, TR = null; // workspace, job, transcript
let step = 'setup', selId = null, pf = '9:16'; // pf: preview format
let playing = false, dirty = true, cancelled = false, busy = false;
const samples = new Map(); // "start-end" -> face samples
const video = $('#cj-video'), cv = $('#cj-cv'), g = cv.getContext('2d');
const blur = document.createElement('canvas'), bg2 = blur.getContext('2d');
let bgImg = null;

/* ---------- Settings ---------- */
function defaults(ws, source) {
  const T = App().tplOf(ws);
  return {
    formats: ['9:16'], language: 'auto', model: 'rapido',
    reframe: { mode: 'fit', bg: 'blur', bgColor: '#111318', bgImage: null, valign: 'center', target: 'largest' },
    split: { mode: 'range', useRange: false, range: { start: 0, end: source.duration }, parts: [{ start: 0, end: Math.min(source.duration, 600) }],
      count: 5, min: 30, max: 60, fixed: 45, keepPartial: true },
    title: { enabled: true, ai: true, lang: 'same', maxChars: 60, tone: 'curioso', instruction: '', pos: 'top', style: T.text.style,
      color: T.text.color, size: 0.07, bg: true, duration: 'all', firstSecs: 5 },
    captions: { enabled: true, wordsPerLine: 4, preset: T.caption.preset, size: T.caption.size, hl: T.caption.hl, hlColor: T.caption.hlColor, upper: T.caption.upper }
  };
}
const S = () => JOB.settings;
const sel = () => JOB && JOB.clips.find(c => c.id === selId) || null;
const rfOf = clip => ({ ...S().reframe, offset: 0, ...((clip && clip.reframe) || {}) });
const titleStyleOf = clip => ({ ...S().title, ...((clip && clip.titleStyle) || {}) });
function getPath(obj, p) { return p.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); }
function setPath(obj, p, v) { const ks = p.split('.'); const last = ks.pop(); ks.reduce((o, k) => (o[k] = o[k] || {}), obj)[last] = v; }

/* ---------- Persistence ---------- */
let saveTimer = null;
function save() {
  if (!JOB) return;
  $('#cj-save').textContent = 'Cambios sin guardar'; $('#cj-save').classList.add('pending');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 700);
}
async function flush() {
  clearTimeout(saveTimer);
  if (!JOB) return;
  JOB.name = ($('#cj-name').value || '').trim() || JOB.source.name;
  try { await desktop.clips.write(WS.id, JOB); $('#cj-save').textContent = 'Guardado'; $('#cj-save').classList.remove('pending'); }
  catch (e) { $('#cj-save').textContent = 'No se pudo guardar'; }
}

/* ---------- Opening ---------- */
async function open(ws, jid) {
  WS = ws;
  JOB = await desktop.clips.read(ws.id, jid);
  if (!JOB) return toast('No se encontró ese trabajo de clips.');
  if (!JOB.settings) JOB.settings = defaults(ws, JOB.source);
  TR = await desktop.clips.transcript(ws.id, jid);
  // Jobs made before v0.9 may have a subtitle word stuck on screen for many seconds (bad Whisper
  // timings): rebuild unedited subtitles from the transcript, and repair the timing of edited ones.
  if ((JOB.capsVersion || 1) < 2 && JOB.clips.length) {
    for (const c of JOB.clips) {
      if (!c.captionsEdited) { c.captions = captionsFor(c); continue; }
      c.captions = c.captions.map(l => {
        const words = Split.cleanWords(l.words);
        if (!words.length) return l;
        return { ...l, words, start: words[0].start, end: Math.min(l.end, words[words.length - 1].end + 0.6) };
      });
    }
    JOB.capsVersion = 2;
    desktop.clips.write(ws.id, JOB);
  }
  samples.clear();
  step = JOB.clips.length ? 'review' : 'setup';
  selId = JOB.clips[0] ? JOB.clips[0].id : null;
  pf = S().formats[0];
  playing = false;
  video.src = `source/${ws.id}/${jid}`;
  loadBgImage();
  $('#cj-name').value = JOB.name;
  $('#cj-chip span').textContent = ws.name;
  $('#cj-chip .ws-dot').style.background = ws.color;
  $('#cj-save').textContent = 'Guardado'; $('#cj-save').classList.remove('pending');
  $('#home').hidden = true; $('#editor').hidden = true; $('#clips').hidden = false;
  renderAll();
  if (step === 'review' && rfOf(sel()).mode === 'track') ensureTrack(sel());
}
function loadBgImage() {
  const id = S().reframe.bgImage, item = id && WS.library.find(x => x.id === id);
  bgImg = null;
  if (item) { bgImg = new Image(); bgImg.onload = () => { dirty = true; }; bgImg.src = `media/${WS.id}/${encodeURIComponent(item.file)}`; }
}
async function back() {
  if (busy) return;
  video.pause(); playing = false;
  await flush();
  $('#clips').hidden = true;
  const id = WS.id;
  JOB = null; TR = null;
  App().showHome(id);
}

/* ---------- Start: pick the long video ---------- */
function startNew(ws) {
  WS = ws;
  const vids = ws.library.filter(x => x.kind === 'video');
  modal(`<h3 id="cj-modal-title">Dividir un video en clips</h3>
    <p class="muted">Elige el video largo. Puede ser de la biblioteca del espacio o cualquier archivo del equipo; los archivos del equipo no se copian, así que un video de 3 horas no ocupa espacio extra.</p>
    <button type="button" class="opt" data-src="file"><b>Elegir un archivo del equipo…</b><span>MP4, MOV, MKV o WebM. Se usa desde donde está.</span></button>
    ${vids.length ? `<span class="flabel">O de la biblioteca de ${esc(ws.name)}</span><div class="cj-pick">${vids.map(v => `<button type="button" class="cj-pick-item" data-src="lib" data-item="${v.id}"><span class="bt" style="${v.thumb ? `background-image:url(${v.thumb})` : ''}"></span><b>${esc(v.name)}</b><span class="bm">${fmt(v.duration || 0)}</span></button>`).join('')}</div>` : ''}
    <div class="row"><button type="button" class="btn ghost" data-close>Cancelar</button></div>`, async b => {
    let source = null;
    if (b.dataset.src === 'file') {
      const p = await desktop.clips.chooseFile();
      if (!p) return false;
      source = { kind: 'file', path: p };
    } else if (b.dataset.src === 'lib') {
      const item = ws.library.find(x => x.id === b.dataset.item);
      source = { kind: 'library', itemId: item.id, path: ws.libraryDir + '\\' + item.file, name: item.name };
    } else return false;
    $('#cj-modal-body').innerHTML = '<h3>Leyendo el video…</h3><div class="bar indeterminate"><span></span></div>';
    try {
      const job = await desktop.clips.create(ws.id, { source });
      job.settings = defaults(ws, job.source);
      await desktop.clips.write(ws.id, job);
      closeModal();
      await open(ws, job.id);
    } catch (e) { closeModal(); toast('No se pudo abrir el video: ' + cleanErr(e)); }
    return true;
  });
}

/* ---------- Modal helper ---------- */
let modalHandler = null;
function modal(html, onClick) {
  $('#cj-modal-body').innerHTML = html;
  $('#cj-modal').hidden = false;
  modalHandler = onClick || null;
}
function closeModal() { $('#cj-modal').hidden = true; modalHandler = null; }
$('#cj-modal').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.hasAttribute('data-close')) return closeModal();
  if (modalHandler) await modalHandler(b, e);
});

/* ---------- Rendering: frame ---------- */
const keyOf = clip => `${clip.start.toFixed(2)}-${clip.end.toFixed(2)}`;
const kfCache = new Map();
function keyframes(clip, format, rf) {
  const sm = samples.get(keyOf(clip));
  if (!sm) return null;
  const [W, H] = RF.FORMATS[format], k = `${keyOf(clip)}|${format}|${rf.target}`;
  if (!kfCache.has(k)) kfCache.set(k, RF.smoothTrack(sm, { ...RF.cropLimits(JOB.source.w, JOB.source.h, W, H), target: rf.target }));
  return kfCache.get(k);
}
// Crop centre (0..1) for a clip at source time t in a format, including the manual correction.
function cropCenter(clip, format, rf, t) {
  const [W, H] = RF.FORMATS[format];
  const lim = RF.cropLimits(JOB.source.w, JOB.source.h, W, H);
  let cx = 0.5;
  if (rf.mode === 'track' && clip) { const kf = keyframes(clip, format, rf); if (kf) cx = RF.centerAt(kf, t); }
  return clamp(cx + (rf.offset || 0), lim.min, lim.max);
}
function drawVideoLayer(c, W, H, format, rf, clip, t) {
  const sw = JOB.source.w, sh = JOB.source.h;
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
  if (video.readyState < 2) return;
  if (rf.mode === 'fit') {
    if (rf.bg === 'color') { c.fillStyle = rf.bgColor; c.fillRect(0, 0, W, H); }
    else if (rf.bg === 'image' && bgImg && bgImg.naturalWidth) {
      const k = Math.max(W / bgImg.naturalWidth, H / bgImg.naturalHeight);
      c.drawImage(bgImg, (W - bgImg.naturalWidth * k) / 2, (H - bgImg.naturalHeight * k) / 2, bgImg.naturalWidth * k, bgImg.naturalHeight * k);
    } else {
      const bw = 48, bh = Math.max(1, Math.round(48 * H / W));
      if (blur.width !== bw || blur.height !== bh) { blur.width = bw; blur.height = bh; }
      const k = Math.max(bw / sw, bh / sh);
      bg2.drawImage(video, (bw - sw * k) / 2, (bh - sh * k) / 2, sw * k, sh * k);
      c.imageSmoothingEnabled = true; c.drawImage(blur, 0, 0, W, H);
      c.fillStyle = 'rgba(0,0,0,0.38)'; c.fillRect(0, 0, W, H);
    }
    const p = RF.fitPlacement(sw, sh, W, H, rf.valign);
    c.drawImage(video, p.x, p.y, p.w, p.h);
  } else {
    const win = RF.cropWindow(sw, sh, W, H, cropCenter(clip, format, rf, t), 0.5);
    c.drawImage(video, win.x, win.y, win.w, win.h, 0, 0, W, H);
  }
}
const capStyle = (format, ts) => ({ ...S().captions, x: 0.5, y: RF.layoutFor(format, ts.pos).capY });
// Title and subtitles exactly as exported.
// only: 'title' | 'cap' to draw one layer. Returns the boxes drawn ({ title, cap }, null when absent).
function drawGraphics(c, W, H, format, clip, t, sample, only) {
  const s = S(), ts = titleStyleOf(clip), out = { title: null, cap: null };
  const lay = RF.layoutFor(format, ts.pos);
  const title = clip ? clip.title : sample && sample.title;
  if (only !== 'cap' && s.title.enabled && title && (ts.duration === 'all' || !clip || t - clip.start < ts.firstSecs)) {
    out.title = D.drawTextOn(c, { text: title, start: -1e9, dur: 2e9, x: 0.5, y: lay.titleY, style: ts.style, color: ts.color, size: ts.size, bg: ts.bg, anim: 'none', wrap: 0.86 }, W, H, t);
  }
  if (only !== 'title' && s.captions.enabled) {
    const lines = clip ? clip.captions : sample && sample.captions;
    const line = (lines || []).find(l => t >= l.start && t < l.end);
    if (line) out.cap = D.drawCaptionOn(c, { start: line.start, words: line.words }, W, H, t, capStyle(format, ts));
  }
  return out;
}
function previewDims(format) { const [W, H] = RF.FORMATS[format]; return [W / 2, H / 2]; }
function fitCanvas() {
  const [W, H] = previewDims(pf);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const r = $('#cj-stage').getBoundingClientRect(), k = Math.min((r.width - 20) / W, (r.height - 20) / H);
  cv.style.width = Math.max(10, W * k) + 'px'; cv.style.height = Math.max(10, H * k) + 'px';
}
// In "Ajustes", the preview shows the reframe plus a sample title and the real subtitles nearby.
function setupSample(t) {
  const words = (TR && TR.words || []).filter(w => w.start >= t - 1 && w.start < t + 8);
  return { title: 'Así se verá el título de cada clip', captions: Split.groupCaptions(words, S().captions.wordsPerLine) };
}
function draw() {
  if (!JOB) return;
  fitCanvas();
  const [W, H] = previewDims(pf), t = video.currentTime || 0, clip = step === 'review' ? sel() : null;
  const rf = rfOf(clip);
  drawVideoLayer(g, W, H, pf, rf, clip, t);
  drawGraphics(g, W, H, pf, clip, t, clip ? null : setupSample(t));
}
function loop() {
  if (JOB && !$('#clips').hidden) {
    const c = step === 'review' ? sel() : null;
    if (playing && c && video.currentTime >= c.end - 0.03) { video.pause(); playing = false; video.currentTime = c.start; renderTransport(); }
    if (playing || dirty) { draw(); dirty = false; }
    renderPlayhead();
  }
  requestAnimationFrame(loop);
}
video.addEventListener('seeked', () => { dirty = true; });
video.addEventListener('loadeddata', () => { dirty = true; });
new ResizeObserver(() => { dirty = true; }).observe($('#cj-stage'));

/* ---------- Transport & scrubber ---------- */
const ICON_PLAY = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>';
function seek(t) { video.currentTime = clamp(t, 0, JOB.source.duration); dirty = true; }
function togglePlay() {
  if (!JOB) return;
  const c = step === 'review' ? sel() : null;
  if (playing) { video.pause(); playing = false; }
  else {
    if (c && (video.currentTime < c.start || video.currentTime >= c.end - 0.05)) video.currentTime = c.start;
    video.play().then(() => { playing = true; }).catch(() => toast('No se pudo reproducir el video.'));
    playing = true;
  }
  renderTransport();
}
function renderTransport() {
  $('#cj-play').innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  $('#cj-fmt-tabs').innerHTML = S().formats.map(f => `<button type="button" data-pf="${f}" class="${f === pf ? 'on' : ''}">${f}</button>`).join('');
  const c = step === 'review' ? sel() : null;
  $('#cj-tc-total').textContent = c ? `· clip ${fmt(c.start)} → ${fmt(c.end)} (${secs(dur(c))})` : `/ ${fmt(JOB.source.duration)}`;
}
function renderPlayhead() {
  const t = video.currentTime || 0, d = JOB.source.duration;
  $('#cj-tc').textContent = fmt(t, true);
  const ph = document.getElementById('cj-ph');
  if (ph) ph.style.left = (t / d * 100) + '%';
}
function predicted() {
  const words = TR ? TR.words : [];
  return Split.split(S().split, JOB.source.duration, words);
}
function renderScrub() {
  const d = JOB.source.duration, s = S().split, pct = t => (t / d * 100).toFixed(4) + '%';
  const block = (c, cls, label, attrs = '') => `<div class="sb ${cls}" style="left:${pct(c.start)};width:calc(${pct(c.end - c.start)} - 1px)" ${attrs} title="${fmt(c.start)} → ${fmt(c.end)}">${label || ''}</div>`;
  let html = '';
  if (step === 'setup') {
    if (s.mode !== 'manual' && s.useRange) html += block(s.range, 'sb-range', '');
    if (s.mode === 'manual') html += s.parts.map((p, i) => isFinite(p.start) && isFinite(p.end) && p.end > p.start ? block(p, 'sb-part', `<span>${i + 1}</span>`) : '').join('');
    else html += predicted().clips.map(c => block(c, 'sb-pred', '')).join('');
  } else {
    html += JOB.clips.map((c, i) => block(c, `sb-clip${c.id === selId ? ' on' : ''}${c.selected ? '' : ' off'}`, `<span>${i + 1}</span>`, `data-clip="${c.id}"`)).join('');
  }
  const covered = TR ? Split.mergeRanges(TR.covered).map(r => `<div class="sb-tr" style="left:${pct(r.start)};width:${pct(r.end - r.start)}"></div>`).join('') : '';
  const ticks = [];
  const stepT = d > 7200 ? 1800 : d > 1800 ? 600 : d > 600 ? 120 : d > 120 ? 30 : 10;
  for (let t = 0; t <= d; t += stepT) ticks.push(`<span class="st" style="left:${pct(t)}">${fmt(t)}</span>`);
  $('#cj-scrub').innerHTML = `<div class="sb-ticks">${ticks.join('')}</div><div class="sb-track">${covered}${html}<div class="sb-ph" id="cj-ph"></div></div>`;
  const acts = [];
  if (step === 'setup') {
    if (s.mode === 'manual') acts.push('<button type="button" class="tbtn" data-act="part-here">Nueva parte desde el cabezal</button>', '<button type="button" class="tbtn" data-act="part-end-here">Terminar la última parte aquí</button>');
    else if (s.useRange) acts.push('<button type="button" class="tbtn" data-act="range-start">Inicio del rango = cabezal</button>', '<button type="button" class="tbtn" data-act="range-end">Fin del rango = cabezal</button>');
    acts.push(`<span class="hint">${TR && TR.covered.length ? 'La franja verde ya está transcrita.' : 'Haz clic en la barra para moverte por el video.'}</span>`);
  } else acts.push('<span class="hint">Haz clic en un clip de la barra para seleccionarlo. Los grises no se exportarán.</span>');
  $('#cj-scrub-actions').innerHTML = acts.join('');
  renderPlayhead();
}
$('#cj-scrub').addEventListener('pointerdown', e => {
  const track = e.target.closest('.sb-track') || $('#cj-scrub .sb-track');
  if (!track) return;
  const r = track.getBoundingClientRect(), t = clamp((e.clientX - r.left) / r.width, 0, 1) * JOB.source.duration;
  const hit = e.target.closest('[data-clip]');
  if (hit && step === 'review') selectClip(hit.dataset.clip, t);
  else seek(t);
});
$('#cj-scrub-actions').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const t = Math.round((video.currentTime || 0) * 10) / 10, s = S().split;
  if (b.dataset.act === 'range-start') s.range.start = Math.min(t, s.range.end - 1);
  else if (b.dataset.act === 'range-end') s.range.end = Math.max(t, s.range.start + 1);
  else if (b.dataset.act === 'part-here') s.parts.push({ start: t, end: Math.min(JOB.source.duration, t + 60) });
  else if (b.dataset.act === 'part-end-here' && s.parts.length) s.parts[s.parts.length - 1].end = t;
  save(); renderAll();
});
$('#cj-fmt-tabs').addEventListener('click', e => { const b = e.target.closest('[data-pf]'); if (b) { pf = b.dataset.pf; renderTransport(); dirty = true; if (step === 'review') renderInspector(); } });
$('#cj-play').addEventListener('click', togglePlay);

/* ---------- Panels ---------- */
function renderAll() {
  if (!S().formats.includes(pf)) pf = S().formats[0];
  document.querySelectorAll('.cj-steps button').forEach(b => {
    b.classList.toggle('on', b.dataset.step === step);
    b.disabled = b.dataset.step === 'review' && !JOB.clips.length;
  });
  $('#cj-go').textContent = step === 'setup' ? (JOB.clips.length ? 'Volver a generar clips' : 'Generar clips') : `Exportar seleccionados (${JOB.clips.filter(c => c.selected).length})`;
  if (step === 'setup') { renderSettings(); renderPredicted(); } else { renderList(); renderInspector(); }
  renderScrub(); renderTransport();
  $('#cj-stage-note').hidden = JOB.source.hasAudio;
  $('#cj-stage-note').textContent = 'Este video no tiene audio: no habrá subtítulos ni títulos a partir de la voz.';
  dirty = true;
}
const seg = (path, opts, cur) => `<div class="seg seg-left wrap">${opts.map(([v, l]) => `<button type="button" data-set="${path}" data-val="${esc(v)}" class="${String(cur) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
const field = (label, inner, forId) => `<div class="field">${forId ? `<label class="flabel" for="${forId}">${label}</label>` : `<span class="flabel">${label}</span>`}${inner}</div>`;
const num = (id, path, val, min, max, step) => `<input type="number" id="${id}" data-k="${path}" data-type="num" min="${min}" max="${max}" step="${step}" value="${val}">`;
const timeIn = (id, path, val) => `<input type="text" class="time-in" id="${id}" data-k="${path}" data-type="time" value="${fmt(val, true)}" inputmode="numeric" spellcheck="false">`;
const check = (id, path, val, label) => `<label class="check" for="${id}"><input type="checkbox" id="${id}" data-k="${path}" data-type="bool"${val ? ' checked' : ''}> ${label}</label>`;
const range = (id, path, label, min, max, stepv, val, shown) => `<div class="field"><label class="flabel" for="${id}">${label} <output id="o-${id}">${shown}</output></label><input type="range" id="${id}" data-k="${path}" data-type="num" min="${min}" max="${max}" step="${stepv}" value="${val}"></div>`;

function renderSettings() {
  const s = S(), src = JOB.source, sp = s.split, rf = s.reframe, ti = s.title, ca = s.captions;
  const images = WS.library.filter(x => x.kind === 'image');
  const errs = sp.mode === 'manual' ? Split.validateManual(sp.parts, src.duration) : [];
  const partErr = i => errs.filter(e => e.index === i).map(e => e.message).join(' ');
  $('#cj-side').innerHTML = `
    <div class="cj-src"><b>${esc(src.name)}</b><span>${fmt(src.duration)} · ${src.w}×${src.h}${src.hasAudio ? '' : ' · sin audio'}${src.kind === 'file' ? ' · archivo del equipo' : ' · biblioteca'}</span></div>
    <section class="cj-sec"><h4>Formato de salida</h4>
      <div class="seg seg-left wrap">${Object.keys(FMT_LABEL).map(f => `<button type="button" data-fmt="${f}" class="${s.formats.includes(f) ? 'on' : ''}">${FMT_LABEL[f]}</button>`).join('')}</div>
      <p class="hint">Puedes marcar varios: cada clip se exporta en todos los formatos marcados.</p></section>
    <section class="cj-sec"><h4>Reencuadre</h4>
      ${seg('reframe.mode', [['fit', 'Ajustar (sin recorte)'], ['center', 'Recorte centrado'], ['track', 'Seguir al hablante']], rf.mode)}
      <p class="hint">${rf.mode === 'fit' ? 'Se ve el cuadro completo; el espacio libre se rellena. Ideal para gameplay.' : rf.mode === 'center' ? 'Recorta el centro del cuadro. Ideal si quien habla está centrado.' : 'El recorte sigue el rostro del hablante; si no encuentra a nadie, recorta el centro.'}</p>
      ${rf.mode === 'fit' ? field('Fondo', seg('reframe.bg', [['blur', 'Video desenfocado'], ['color', 'Color'], ['image', 'Imagen']], rf.bg))
        + (rf.bg === 'color' ? `<div class="swatches"><input type="color" id="cj-bgc" data-k="reframe.bgColor" data-type="str" value="${rf.bgColor}" aria-label="Color de fondo"></div>` : '')
        + (rf.bg === 'image' ? (images.length ? `<select id="cj-bgi" data-k="reframe.bgImage" data-type="str" aria-label="Imagen de fondo"><option value="">Elige una imagen…</option>${images.map(x => `<option value="${x.id}"${x.id === rf.bgImage ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : '<p class="hint">Añade una imagen a la biblioteca del espacio para usarla de fondo.</p>') : '')
        + field('Posición del video', seg('reframe.valign', [['top', 'Arriba'], ['center', 'Centro'], ['bottom', 'Abajo']], rf.valign)) : ''}
      ${rf.mode === 'track' ? field('A quién seguir si hay varios', seg('reframe.target', [['largest', 'El rostro más grande'], ['left', 'El de la izquierda'], ['right', 'El de la derecha']], rf.target)) : ''}
    </section>
    <section class="cj-sec"><h4>División</h4>
      ${seg('split.mode', [['range', 'Rango de duración'], ['fixed', 'Duración fija'], ['count', 'Número de partes'], ['manual', 'Cortes manuales']], sp.mode)}
      ${sp.mode === 'range' ? `<div class="field two"><div><label class="flabel" for="cj-min">Mínimo (s)</label>${num('cj-min', 'split.min', sp.min, 1, 3600, 1)}</div><div><label class="flabel" for="cj-max">Máximo (s)</label>${num('cj-max', 'split.max', sp.max, 1, 7200, 1)}</div></div><p class="hint">Corta en pausas y finales de frase usando la transcripción, nunca a mitad de palabra.</p>` : ''}
      ${sp.mode === 'fixed' ? field('Duración de cada clip (s)', num('cj-fixed', 'split.fixed', sp.fixed, 1, 7200, 1), 'cj-fixed') + check('cj-keep', 'split.keepPartial', sp.keepPartial, 'Conservar el último aunque sea más corto') : ''}
      ${sp.mode === 'count' ? field('Número de partes iguales', num('cj-count', 'split.count', sp.count, 1, 500, 1), 'cj-count') : ''}
      ${sp.mode === 'manual' ? `<div class="parts">${sp.parts.map((p, i) => `<div class="part${partErr(i) ? ' bad' : ''}"><span class="pn">${i + 1}</span>${timeIn('cj-ps' + i, `split.parts.${i}.start`, p.start)}<span>→</span>${timeIn('cj-pe' + i, `split.parts.${i}.end`, p.end)}
          <button type="button" class="icon-btn" data-part-up="${i}" title="Subir" aria-label="Subir parte ${i + 1}"${i ? '' : ' disabled'}>↑</button><button type="button" class="icon-btn" data-part-del="${i}" title="Quitar" aria-label="Quitar parte ${i + 1}">×</button>
          ${partErr(i) ? `<p class="err">${esc(partErr(i))}</p>` : ''}</div>`).join('')}</div>
          <button type="button" class="btn small-btn" data-act="part-add">+ Añadir parte</button><p class="hint">Escribe HH:MM:SS. También puedes usar los botones bajo la barra de tiempo.</p>` : ''}
      ${sp.mode !== 'manual' ? check('cj-userange', 'split.useRange', sp.useRange, 'Solo una parte del video')
        + (sp.useRange ? `<div class="field two"><div><label class="flabel" for="cj-rs">Desde</label>${timeIn('cj-rs', 'split.range.start', sp.range.start)}</div><div><label class="flabel" for="cj-re">Hasta</label>${timeIn('cj-re', 'split.range.end', sp.range.end)}</div></div>` : '') : ''}
    </section>
    <section class="cj-sec"><h4>Transcripción</h4>
      ${field('Idioma del audio', `<select id="cj-lang" data-k="language" data-type="str">${LANGS.map(([v, l]) => `<option value="${v}"${s.language === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`, 'cj-lang')}
      ${field('Calidad', `<select id="cj-model" data-k="model" data-type="str"><option value="rapido"${s.model === 'rapido' ? ' selected' : ''}>Rápida (recomendada en videos largos)</option><option value="preciso"${s.model === 'preciso' ? ' selected' : ''}>Precisa (unas 2 veces más lenta)</option></select>`, 'cj-model')}
      <p class="hint">${TR && TR.covered.length ? `Ya hay ${fmt(TR.covered.reduce((n, r) => n + r.end - r.start, 0))} transcritos${TR.language ? ` (idioma: ${TR.language})` : ''}; solo se transcribe lo que falte.` : 'Se transcribe una sola vez y se reutiliza para todos los clips. En tu equipo, una hora de audio tarda unos 15 minutos en calidad rápida.'}</p>
    </section>
    <section class="cj-sec"><h4>Título en pantalla</h4>
      ${check('cj-ten', 'title.enabled', ti.enabled, 'Mostrar un título en cada clip')}
      ${ti.enabled ? `${check('cj-tai', 'title.ai', ti.ai, 'Escribirlo con IA a partir de lo que se dice')}
        ${ti.ai ? `${field('Idioma del título', `<select id="cj-tlang" data-k="title.lang" data-type="str"><option value="same"${ti.lang === 'same' ? ' selected' : ''}>El mismo de la transcripción</option>${LANGS.slice(1).map(([v, l]) => `<option value="${v}"${ti.lang === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`, 'cj-tlang')}
          ${field('Tono', `<select id="cj-tone" data-k="title.tone" data-type="str">${TONES.map(([v, l]) => `<option value="${v}"${ti.tone === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`, 'cj-tone')}
          ${field('Longitud máxima (caracteres)', num('cj-tmax', 'title.maxChars', ti.maxChars, 15, 120, 1), 'cj-tmax')}
          ${field('Indicación extra (opcional)', `<input type="text" id="cj-tins" data-k="title.instruction" data-type="str" value="${esc(ti.instruction)}" placeholder="Ej.: empieza siempre con una pregunta">`, 'cj-tins')}` : '<p class="hint">Sin IA, el título es la primera frase del clip. Puedes editarlo después.</p>'}
        ${titleStyleControls('title', ti)}` : ''}
    </section>
    <section class="cj-sec"><h4>Subtítulos</h4>
      ${check('cj-cen', 'captions.enabled', ca.enabled, 'Subtítulos automáticos')}
      ${ca.enabled ? captionStyleControls() : ''}
    </section>`;
}
function titleStyleControls(base, ts) {
  return `${field('Posición', seg(base + '.pos', [['top', 'Arriba'], ['center', 'Centro'], ['bottom', 'Abajo']], ts.pos))}
    <div class="tstyles">${Object.entries(D.TSTYLES).map(([k, st]) => `<button type="button" class="tsb${ts.style === k ? ' on' : ''}" data-set="${base}.style" data-val="${k}" style="font-family:${st.font.replace(/"/g, "'")};font-weight:${st.weight};color:${ts.style === k ? ts.color : st.color}">${st.label}</button>`).join('')}</div>
    <div class="swatches">${COLORS.map(c => `<button type="button" class="sw${ts.color.toLowerCase() === c ? ' on' : ''}" data-set="${base}.color" data-val="${c}" style="background:${c}" aria-label="Color ${c}"></button>`).join('')}<input type="color" id="cj-${base}-color" data-k="${base}.color" data-type="str" value="${ts.color}" aria-label="Otro color"></div>
    ${range(`cj-${base}-size`, base + '.size', 'Tamaño', 0.03, 0.14, 0.002, ts.size, Math.round(ts.size * 100))}
    ${check(`cj-${base}-bg`, base + '.bg', ts.bg, 'Fondo detrás del título')}
    ${field('Duración en pantalla', seg(base + '.duration', [['all', 'Todo el clip'], ['first', 'Solo al principio']], ts.duration))}
    ${ts.duration === 'first' ? field('Segundos', num(`cj-${base}-first`, base + '.firstSecs', ts.firstSecs, 1, 60, 1)) : ''}`;
}
function captionStyleControls() {
  const ca = S().captions;
  return `<div class="tstyles">${Object.entries(D.CAP_PRESETS).map(([k, st]) => `<button type="button" class="tsb${ca.preset === k ? ' on' : ''}" data-set="captions.preset" data-val="${k}" style="font-family:${st.font.replace(/"/g, "'")};font-weight:${st.weight};color:${st.color}">${st.label}</button>`).join('')}</div>
    ${check('cj-chl', 'captions.hl', ca.hl, 'Resaltar la palabra que se dice')}
    ${ca.hl ? `<div class="swatches">${HL.map(c => `<button type="button" class="sw${ca.hlColor === c ? ' on' : ''}" data-set="captions.hlColor" data-val="${c}" style="background:${c}" aria-label="Resaltado ${c}"></button>`).join('')}</div>` : ''}
    ${check('cj-cup', 'captions.upper', ca.upper, 'Todo en mayúsculas')}
    ${range('cj-csize', 'captions.size', 'Tamaño', 0.03, 0.12, 0.002, ca.size, Math.round(ca.size * 100))}
    ${range('cj-cwpl', 'captions.wordsPerLine', 'Palabras por línea', 1, 8, 1, ca.wordsPerLine, ca.wordsPerLine)}
    <p class="hint">Se colocan dentro de la zona segura de cada formato y nunca encima del título.</p>`;
}
function renderPredicted() {
  const r = predicted(), s = S().split, words = TR ? TR.words : [];
  const pauses = s.mode === 'range' && !words.length;
  $('#cj-insp').innerHTML = `<div class="ins-head"><span class="pill pill-cap">Resultado</span><h3>${r.errors.length ? 'Revisa los cortes' : `Se crearán ${r.clips.length} ${r.clips.length === 1 ? 'clip' : 'clips'}`}</h3></div>
    ${r.errors.length ? `<ul class="errs">${r.errors.map(e => `<li>${esc(e.index >= 0 ? `Parte ${e.index + 1}: ` : '')}${esc(e.message)}</li>`).join('')}</ul>` : ''}
    ${pauses ? '<p class="ins-note">Vista aproximada: al generar se transcribe el audio y los cortes se mueven a las pausas más cercanas.</p>' : ''}
    ${(r.warnings || []).filter(w => !(pauses && /Sin transcripción/.test(w))).map(w => `<p class="ins-note warn">${esc(w)}</p>`).join('')}
    ${r.droppedPartial ? `<p class="ins-note warn">El último trozo (${secs(r.droppedPartial.end - r.droppedPartial.start)}) es más corto y no se incluirá. Marca «Conservar el último» para incluirlo.</p>` : ''}
    <ol class="pred">${r.clips.slice(0, 200).map(c => `<li${c.partial || c.short ? ' class="short"' : ''}><span>${fmt(c.start)} → ${fmt(c.end)}</span><b>${secs(dur(c))}</b>${c.partial ? '<em>más corto</em>' : c.short ? '<em>bajo el mínimo</em>' : ''}</li>`).join('')}</ol>
    ${r.clips.length > 200 ? `<p class="ins-note">…y ${r.clips.length - 200} más.</p>` : ''}
    <p class="ins-note">Formatos: ${S().formats.join(', ')} · ${r.clips.length * S().formats.length} videos al exportar.</p>`;
}

// Generic bindings: data-k + data-type inputs, data-set buttons, format toggles.
function onSettingChanged(path) {
  if (path.startsWith('reframe.bgImage')) loadBgImage();
  if (/^split\.|^language|^model/.test(path)) renderPredicted();
  kfCache.clear();
  save(); dirty = true;
}
function readInput(el) {
  const ty = el.dataset.type;
  if (ty === 'bool') return el.checked;
  if (ty === 'num') return Number(el.value);
  if (ty === 'time') return Split.parseTime(el.value);
  return el.value;
}
$('#cj-side').addEventListener('input', e => {
  const el = e.target;
  if (!el.dataset.k || step !== 'setup') return;
  const v = readInput(el);
  if (el.dataset.type === 'time' && Number.isNaN(v)) { el.classList.add('bad'); return; }
  el.classList.remove('bad');
  if (el.dataset.type === 'num' && el.type === 'number' && !(v >= Number(el.min || -Infinity))) return;
  setPath(S(), el.dataset.k, v);
  const o = document.getElementById('o-' + el.id);
  if (o) o.textContent = el.dataset.k.endsWith('wordsPerLine') ? v : Math.round(v * 100);
  onSettingChanged(el.dataset.k);
  if (el.type === 'checkbox' || el.tagName === 'SELECT' || el.dataset.type === 'time') { renderSettings(); renderScrub(); }
});
$('#cj-side').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || step !== 'setup') return;
  const s = S();
  if (b.dataset.set) { setPath(s, b.dataset.set, b.dataset.val); onSettingChanged(b.dataset.set); }
  else if (b.dataset.fmt) {
    const f = b.dataset.fmt, has = s.formats.includes(f);
    if (has && s.formats.length === 1) return toast('Deja al menos un formato marcado.');
    s.formats = has ? s.formats.filter(x => x !== f) : [...s.formats, f].sort((a, b2) => Object.keys(FMT_LABEL).indexOf(a) - Object.keys(FMT_LABEL).indexOf(b2));
    save();
  } else if (b.dataset.act === 'part-add') {
    const last = s.split.parts[s.split.parts.length - 1], st = last && isFinite(last.end) ? last.end : 0;
    s.split.parts.push({ start: st, end: Math.min(JOB.source.duration, st + 600) }); save();
  } else if (b.dataset.partDel != null) { s.split.parts.splice(Number(b.dataset.partDel), 1); save(); }
  else if (b.dataset.partUp != null) { const i = Number(b.dataset.partUp); [s.split.parts[i - 1], s.split.parts[i]] = [s.split.parts[i], s.split.parts[i - 1]]; save(); }
  else return;
  const top = $('#cj-side').scrollTop;
  renderAll();
  $('#cj-side').scrollTop = top;
});

/* ---------- Generation ---------- */
function progressModal(stages) {
  modal(`<h3 id="cj-modal-title">Generando clips…</h3><ol class="stages">${stages.map(([k, l]) => `<li data-stage="${k}"><span class="st-dot"></span><b>${l}</b><em></em><div class="bar"><span></span></div></li>`).join('')}</ol>
    <p class="muted small">Puedes dejar la ventana abierta y seguir usando el equipo. Si cancelas, lo ya transcrito se guarda y no se repite.</p>
    <div class="row"><button type="button" class="btn ghost" data-cancel>Cancelar</button></div>`, async b => {
    if (b.hasAttribute('data-cancel')) { cancelled = true; desktop.clips.cancel(); b.disabled = true; b.textContent = 'Cancelando…'; }
  });
}
function stage(k, state, text, pct) {
  const li = document.querySelector(`.stages [data-stage="${k}"]`);
  if (!li) return;
  li.className = state;
  if (text != null) li.querySelector('em').textContent = text;
  const bar = li.querySelector('.bar');
  bar.classList.toggle('indeterminate', pct == null && state === 'run');
  if (pct != null) bar.querySelector('span').style.width = clamp(pct, 0, 100) + '%';
}
const stopIfCancelled = () => { if (cancelled) throw new Error('cancelled'); };
const firstSentenceTitle = (text, max) => {
  const s = (String(text).match(/[^.!?…]+[.!?…]?/) || [''])[0].trim();
  const t = s.charAt(0).toUpperCase() + s.slice(1);
  return t.length > max ? t.slice(0, t.lastIndexOf(' ', max) > max * 0.6 ? t.lastIndexOf(' ', max) : max) : t;
};
const clipText = (words, c) => words.filter(w => w.start >= c.start && w.start < c.end).map(w => w.w).join(' ');
async function transcribeRanges(ranges, force) {
  const s = S();
  const off = desktop.clips.onProgress(p => {
    if (p.jid !== JOB.id) return;
    if (p.stage === 'download') stage('transcribe', 'run', `Descargando el modelo de voz (solo la primera vez): ${Math.round(p.done / 1048576)} de ${Math.round(p.total / 1048576)} MB`, p.done / p.total * 100);
    else if (p.stage === 'transcribe') stage('transcribe', 'run', `${fmt(p.done)} de ${fmt(p.total)} de audio`, p.done / p.total * 100);
    else if (p.type === 'language') stage('transcribe', 'run', `Idioma detectado: ${p.language}`);
  });
  try { TR = await desktop.clips.transcribe(WS.id, JOB.id, { ranges, model: s.model, language: s.language, force }); }
  finally { off(); }
}
async function makeTitles(clips, stageKey) {
  const s = S(), words = TR ? TR.words : [], ti = s.title;
  const lang = ti.lang === 'same' ? (TR && TR.language) || (s.language !== 'auto' ? s.language : 'es') : ti.lang;
  let done = 0, failed = [];
  const one = async c => {
    stopIfCancelled();
    const text = clipText(words, c);
    if (!ti.ai || !text) { c.title = text ? firstSentenceTitle(text, ti.maxChars) : `Clip ${c.n}`; c.titleSource = 'local'; }
    else {
      const r = await desktop.ai.title({ transcript: text, language: lang, maxChars: ti.maxChars, tone: ti.tone, instruction: c.titleInstruction || ti.instruction });
      if (r.error) { c.title = firstSentenceTitle(text, ti.maxChars) || `Clip ${c.n}`; c.titleSource = 'local'; c.titleError = r.error; failed.push(r.error); }
      else { c.title = r.title; c.titleSource = r.source; c.titleError = null; }
    }
    done++;
    if (stageKey) stage(stageKey, 'run', `${done} de ${clips.length}`, done / clips.length * 100);
  };
  const queue = [...clips];
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => { while (queue.length) await one(queue.shift()); }));
  return failed;
}
async function ensureTrack(clip, stageCb) {
  const k = keyOf(clip);
  if (samples.has(k)) return;
  const off = desktop.clips.onProgress(p => { if (p.jid === JOB.id && p.stage === 'track' && stageCb) stageCb(p); });
  try { samples.set(k, await desktop.clips.track(WS.id, JOB.id, { start: clip.start, end: clip.end })); kfCache.clear(); dirty = true; }
  finally { off(); }
}
function captionsFor(c) {
  const words = (TR ? TR.words : []).filter(w => w.start >= c.start && w.start < c.end);
  return Split.groupCaptions(words, S().captions.wordsPerLine).map(l => ({ ...l, end: Math.min(l.end, c.end) }));
}

async function generate() {
  const s = S(), src = JOB.source;
  const needWords = src.hasAudio && (s.title.enabled || s.captions.enabled || s.split.mode === 'range');
  const pre = s.split.mode === 'manual' ? Split.split(s.split, src.duration, []) : null;
  if (pre && pre.errors.length) return toast('Revisa los cortes manuales: ' + pre.errors[0].message);
  if (s.split.useRange && s.split.mode !== 'manual') { const er = Split.validateRange(s.split.range, src.duration); if (er) return toast(er); }
  if (JOB.clips.length) {
    const ok = await App().confirmBox('¿Volver a generar los clips?', 'Se reemplazan los clips actuales y sus ediciones. La transcripción ya hecha se reutiliza.', 'Volver a generar');
    if (!ok) return;
  }
  const stages = [];
  if (needWords) stages.push(['transcribe', 'Transcribiendo el audio']);
  stages.push(['split', 'Dividiendo']);
  if (s.reframe.mode === 'track') stages.push(['track', 'Siguiendo al hablante']);
  if (s.title.enabled) stages.push(['titles', s.title.ai ? 'Generando títulos con IA' : 'Preparando títulos']);
  stages.push(['thumbs', 'Creando miniaturas']);
  busy = true; cancelled = false;
  video.pause(); playing = false;
  progressModal(stages);
  const notes = [];
  try {
    // 1. Transcribe once (only what is missing), the split range first so cuts can use pauses.
    const area = s.split.mode === 'manual' ? Split.mergeRanges(s.split.parts) : [s.split.useRange ? s.split.range : { start: 0, end: src.duration }];
    if (needWords) {
      stage('transcribe', 'run', 'Preparando…');
      await transcribeRanges(area, false);
      stopIfCancelled();
      stage('transcribe', 'done', `${TR.words.length} palabras${TR.language ? ` · idioma ${TR.language}` : ''}`, 100);
      if (!TR.words.length) notes.push('No se detectó voz en el audio: los clips no tendrán subtítulos y los títulos serán genéricos.');
    } else if (!src.hasAudio) notes.push('El video no tiene audio: se generaron clips sin subtítulos ni títulos de IA.');
    // 2. Cut points.
    stage('split', 'run');
    const r = Split.split(s.split, src.duration, TR ? TR.words : []);
    if (r.errors.length) throw new Error(r.errors[0].message);
    if (!r.clips.length) throw new Error('Con estos ajustes no sale ningún clip.');
    notes.push(...(r.warnings || []).filter(w => !/Sin transcripción/.test(w) || !needWords));
    const clips = r.clips.map((c, i) => ({ id: nid(), n: i + 1, start: c.start, end: c.end, partial: !!c.partial, short: !!c.short, selected: true,
      title: '', titleSource: null, titleError: null, titleStyle: null, reframe: null, captions: [], captionsEdited: false, thumb: null }));
    clips.forEach(c => { c.captions = captionsFor(c); });
    stage('split', 'done', `${clips.length} clips`, 100);
    stopIfCancelled();
    // 3. Speaker tracking per clip (cached by range).
    if (s.reframe.mode === 'track') {
      let found = 0;
      for (let i = 0; i < clips.length; i++) {
        stopIfCancelled();
        stage('track', 'run', `Clip ${i + 1} de ${clips.length}`, i / clips.length * 100);
        await ensureTrack(clips[i], p => stage('track', 'run', `Clip ${i + 1} de ${clips.length}`, (i + p.done / p.total) / clips.length * 100));
        if ((samples.get(keyOf(clips[i])) || []).some(x => x.faces.length)) found++;
      }
      stage('track', 'done', `${found} de ${clips.length} clips con rostro`, 100);
      if (found < clips.length) notes.push(`En ${clips.length - found} clips no se encontró ningún rostro: se usa el recorte centrado.`);
    }
    // 4. Titles.
    if (s.title.enabled) {
      stage('titles', 'run', `0 de ${clips.length}`, 0);
      const failed = await makeTitles(clips, 'titles');
      stopIfCancelled();
      stage('titles', failed.length ? 'warn' : 'done', failed.length ? `${failed.length} con error` : 'Listo', 100);
      if (failed.length) notes.push(`${failed.length} títulos no se pudieron generar con IA (${failed[0]}). Se usó la primera frase del clip; puedes regenerarlos en la revisión.`);
    }
    // 5. Thumbnails.
    stage('thumbs', 'run');
    const th = await desktop.clips.thumbs(WS.id, JOB.id, clips.map(c => c.start + Math.min(1, dur(c) / 2)));
    clips.forEach((c, i) => { c.thumb = th[i]; });
    stage('thumbs', 'done', '', 100);
    JOB.clips = clips; JOB.stage = 'review'; JOB.notes = notes;
    selId = clips[0].id; step = 'review';
    await flush();
    closeModal();
    renderAll();
    seek(clips[0].start);
    toast(`${clips.length} clips listos para revisar`);
    if (notes.length) setTimeout(() => modal(`<h3 id="cj-modal-title">Clips generados, con avisos</h3><ul class="errs">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul><div class="row"><button type="button" class="btn primary" data-close>Entendido</button></div>`), 300);
  } catch (e) {
    const msg = cleanErr(e);
    closeModal();
    if (cancelled || /cancelled/.test(msg)) toast('Generación cancelada. Lo transcrito queda guardado.');
    else modal(`<h3 id="cj-modal-title">No se pudieron generar los clips</h3><p class="ex-err">${esc(msg)}</p><div class="row"><button type="button" class="btn primary" data-close>Cerrar</button></div>`);
    renderAll();
  } finally { busy = false; cancelled = false; }
}

/* ---------- Review: list ---------- */
function renderList() {
  const n = JOB.clips.length, on = JOB.clips.filter(c => c.selected).length;
  $('#cj-side').innerHTML = `<div class="list-head"><b>${n} clips</b><span>${on} para exportar</span>
      <button type="button" class="tbtn" data-all="1">Todos</button><button type="button" class="tbtn" data-all="0">Ninguno</button></div>
    <div class="clip-list">${JOB.clips.map((c, i) => {
      const rf = rfOf(c);
      return `<div class="clip-card${c.id === selId ? ' on' : ''}${c.selected ? '' : ' off'}" data-sel="${c.id}" tabindex="0">
        <label class="cc-check" title="Exportar este clip"><input type="checkbox" data-pick="${c.id}"${c.selected ? ' checked' : ''} aria-label="Exportar el clip ${i + 1}"></label>
        <span class="cc-thumb"${c.thumb ? ` style="background-image:url(${c.thumb})"` : ''}><i>${i + 1}</i></span>
        <span class="cc-body"><b>${esc(c.title || 'Sin título')}</b>
          <small>${fmt(c.start)} → ${fmt(c.end)} · ${secs(dur(c))}</small>
          <small>${MODE_LABEL[rf.mode]} · ${S().formats.join(' ')}${c.titleError ? ' · <em class="e">título sin IA</em>' : ''}${c.partial || c.short ? ' · <em class="e">corto</em>' : ''}</small></span>
      </div>`;
    }).join('')}</div>`;
}
function selectClip(id, t) {
  selId = id;
  const c = sel();
  video.pause(); playing = false;
  seek(t != null && t >= c.start && t < c.end ? t : c.start);
  renderList(); renderInspector(); renderScrub(); renderTransport();
  const card = document.querySelector(`.clip-card[data-sel="${id}"]`);
  if (card) card.scrollIntoView({ block: 'nearest' });
  if (rfOf(c).mode === 'track') ensureTrack(c).catch(() => {});
}
$('#cj-side').addEventListener('click', e => {
  if (step !== 'review') return;
  const all = e.target.closest('[data-all]');
  if (all) { JOB.clips.forEach(c => { c.selected = all.dataset.all === '1'; }); save(); return renderAll(); }
  if (e.target.closest('[data-pick]')) return;
  const card = e.target.closest('[data-sel]');
  if (card) selectClip(card.dataset.sel);
});
$('#cj-side').addEventListener('change', e => {
  const p = e.target.closest('[data-pick]');
  if (!p || step !== 'review') return;
  JOB.clips.find(c => c.id === p.dataset.pick).selected = p.checked;
  save(); renderAll();
});
$('#cj-side').addEventListener('keydown', e => {
  const card = e.target.closest && e.target.closest('.clip-card');
  if (card && e.target === card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectClip(card.dataset.sel); }
});

/* ---------- Review: inspector ---------- */
function renderInspector() {
  const c = sel();
  if (!c) { $('#cj-insp').innerHTML = '<p class="ins-note">Elige un clip de la lista.</p>'; return; }
  const i = JOB.clips.indexOf(c), rf = rfOf(c), ts = titleStyleOf(c), own = c.reframe || {};
  const [W, H] = RF.FORMATS[pf], lim = RF.cropLimits(JOB.source.w, JOB.source.h, W, H);
  const sm = samples.get(keyOf(c));
  $('#cj-insp').innerHTML = `
    <div class="ins-head"><span class="pill pill-cap">Clip ${i + 1} de ${JOB.clips.length}</span><h3>${esc(c.title || 'Sin título')}</h3></div>
    <section class="cj-sec"><h4>Título</h4>
      <textarea id="ci-title" rows="2" aria-label="Título del clip">${esc(c.title)}</textarea>
      ${c.titleError ? `<p class="ins-note warn">No se generó con IA: ${esc(c.titleError)}</p>` : ''}
      <div class="row"><input type="text" id="ci-tins" value="${esc(c.titleInstruction || '')}" placeholder="Indicación para la IA (opcional)" aria-label="Indicación para regenerar el título"><button type="button" class="btn small-btn" data-ci="regen-title">Regenerar con IA</button></div>
      <details${c.titleStyle ? ' open' : ''}><summary>Estilo y posición de este título${c.titleStyle ? ' (personalizado)' : ''}</summary>
        <div class="ci-style">${titleStyleControls('cts', ts).replace(/data-set="cts\./g, 'data-cts="').replace(/data-k="cts\./g, 'data-ctk="')}</div>
        ${c.titleStyle ? '<div class="row"><button type="button" class="btn small-btn" data-ci="title-all">Aplicar a todos los clips</button><button type="button" class="btn ghost small-btn" data-ci="title-reset">Usar el estilo general</button></div>' : ''}
      </details>
    </section>
    <section class="cj-sec"><h4>Recorte en el tiempo</h4>
      <div class="field two"><div><label class="flabel" for="ci-start">Inicio</label><input type="text" class="time-in" id="ci-start" value="${fmt(c.start, true)}" spellcheck="false"></div>
      <div><label class="flabel" for="ci-end">Fin</label><input type="text" class="time-in" id="ci-end" value="${fmt(c.end, true)}" spellcheck="false"></div></div>
      <div class="row"><button type="button" class="btn small-btn" data-ci="start-here">Inicio = cabezal</button><button type="button" class="btn small-btn" data-ci="end-here">Fin = cabezal</button></div>
      <p class="hint">Duración: ${secs(dur(c))}. Los subtítulos se recalculan al cambiar los límites.</p>
    </section>
    <section class="cj-sec"><h4>Reencuadre ${c.reframe ? '(personalizado)' : ''}</h4>
      <div class="seg seg-left wrap">${[['', 'General'], ['fit', 'Ajustar'], ['center', 'Centrado'], ['track', 'Seguir']].map(([v, l]) => `<button type="button" data-crf="${v}" class="${(own.mode || '') === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${rf.mode === 'fit' ? field('Posición del video', `<div class="seg seg-left">${[['top', 'Arriba'], ['center', 'Centro'], ['bottom', 'Abajo']].map(([v, l]) => `<button type="button" data-cva="${v}" class="${rf.valign === v ? 'on' : ''}">${l}</button>`).join('')}</div>`) : ''}
      ${rf.mode !== 'fit' ? range('ci-offset', '', 'Desplazamiento horizontal', -(lim.max - lim.min) / 2, (lim.max - lim.min) / 2, 0.005, rf.offset || 0, `${Math.round((rf.offset || 0) * 100)}%`).replace('data-k="" data-type="num"', '') + `<p class="hint">${rf.mode === 'track' ? 'Corrige la posición calculada por el seguimiento.' : 'Mueve el recorte a la izquierda o a la derecha.'}</p>` : ''}
      ${rf.mode === 'track' ? `${field('A quién seguir', `<div class="seg seg-left wrap">${[['largest', 'Más grande'], ['left', 'Izquierda'], ['right', 'Derecha']].map(([v, l]) => `<button type="button" data-ctg="${v}" class="${rf.target === v ? 'on' : ''}">${l}</button>`).join('')}</div>`)}
        <p class="hint">${sm ? `${sm.filter(x => x.faces.length).length} de ${sm.length} muestras con rostro.` : 'Analizando rostros…'}</p>` : ''}
    </section>
    <section class="cj-sec"><h4>Subtítulos ${c.captionsEdited ? '(editados)' : ''}</h4>
      <div class="cap-lines">${c.captions.length ? c.captions.map((l, k) => `<div class="cap-line"><button type="button" class="tc-link" data-seek="${l.start}" title="Ir a esta línea">${fmt(l.start - c.start, true).slice(3)}</button><input type="text" data-line="${k}" value="${esc(l.words.map(w => w.w).join(' '))}" aria-label="Línea ${k + 1}"></div>`).join('') : '<p class="hint">Este clip no tiene subtítulos.</p>'}</div>
      <div class="row"><button type="button" class="btn small-btn" data-ci="regen-caps">Volver a transcribir este clip</button></div>
    </section>
    <div class="actions">
      <button type="button" data-ci="split">Dividir en el cabezal</button>
      <button type="button" data-ci="merge"${i < JOB.clips.length - 1 ? '' : ' disabled'}>Unir con el siguiente</button>
      <button type="button" data-ci="dup">Duplicar</button>
      <button type="button" data-ci="del" class="danger">Eliminar</button>
    </div>`;
}
function editClip(fn, rerender = true) {
  const c = sel();
  if (!c) return;
  fn(c);
  save(); dirty = true;
  if (rerender) { const top = $('#cj-insp').scrollTop; renderInspector(); $('#cj-insp').scrollTop = top; renderList(); renderScrub(); }
}
// Moving a clip's limits keeps edited subtitle lines inside it; untouched ones are recalculated.
function setLimits(c, start, end) {
  if (!(end - start >= 1)) return toast('El clip debe durar al menos 1 segundo.');
  if (start < 0 || end > JOB.source.duration) return toast('Los límites deben estar dentro del video.');
  c.start = start; c.end = end;
  c.captions = c.captionsEdited ? c.captions.filter(l => l.start >= start && l.start < end) : captionsFor(c);
  kfCache.clear();
  if (rfOf(c).mode === 'track') ensureTrack(c).then(() => renderInspector()).catch(() => {});
  return true;
}
$('#cj-insp').addEventListener('click', async e => {
  if (step !== 'review') return;
  const b = e.target.closest('button');
  if (!b) return;
  const c = sel(), t = video.currentTime || 0;
  if (b.dataset.seek) { seek(Number(b.dataset.seek)); return; }
  if (b.dataset.cts) return editClip(cl => { cl.titleStyle = { ...titleStyleOf(cl), [b.dataset.cts]: b.dataset.val }; });
  if (b.dataset.crf != null) return editClip(cl => { cl.reframe = b.dataset.crf ? { ...(cl.reframe || {}), mode: b.dataset.crf } : null; if (rfOf(cl).mode === 'track') ensureTrack(cl).then(renderInspector).catch(err => toast(cleanErr(err))); });
  if (b.dataset.cva) return editClip(cl => { cl.reframe = { ...(cl.reframe || {}), valign: b.dataset.cva }; });
  if (b.dataset.ctg) return editClip(cl => { cl.reframe = { ...(cl.reframe || {}), target: b.dataset.ctg }; kfCache.clear(); });
  switch (b.dataset.ci) {
    case 'regen-title': {
      b.disabled = true; b.textContent = 'Generando…';
      c.titleInstruction = $('#ci-tins').value.trim();
      const prevAi = S().title.ai;
      S().title.ai = true;
      try { await makeTitles([c]); } finally { S().title.ai = prevAi; }
      if (c.titleError) toast(c.titleError); else toast('Título nuevo');
      return editClip(() => {});
    }
    case 'title-all': { const st = c.titleStyle; Object.assign(S().title, st); JOB.clips.forEach(x => { x.titleStyle = null; }); return editClip(() => {}); }
    case 'title-reset': return editClip(cl => { cl.titleStyle = null; });
    case 'start-here': return editClip(cl => setLimits(cl, t, cl.end));
    case 'end-here': return editClip(cl => setLimits(cl, cl.start, t));
    case 'regen-caps': {
      if (!JOB.source.hasAudio) return toast('El video no tiene audio.');
      busy = true; progressModal([['transcribe', 'Transcribiendo este clip']]);
      try { await transcribeRanges([{ start: c.start, end: c.end }], true); c.captionsEdited = false; c.captions = captionsFor(c); closeModal(); toast('Subtítulos del clip actualizados'); }
      catch (err) { closeModal(); if (!/cancelled/.test(cleanErr(err))) toast('No se pudo transcribir: ' + cleanErr(err)); }
      finally { busy = false; cancelled = false; }
      return editClip(() => {});
    }
    case 'split': {
      if (!(t > c.start + 1 && t < c.end - 1)) return toast('Coloca el cabezal dentro del clip, a más de 1 s de sus bordes.');
      const i = JOB.clips.indexOf(c);
      const b2 = { ...JSON.parse(JSON.stringify(c)), id: nid(), start: t, thumb: c.thumb };
      c.end = t;
      c.captions = c.captions.filter(l => l.start < t); b2.captions = b2.captions.filter(l => l.start >= t);
      JOB.clips.splice(i + 1, 0, b2); renumber(); save(); renderAll(); return;
    }
    case 'merge': {
      const i = JOB.clips.indexOf(c), nx = JOB.clips[i + 1];
      if (!nx) return;
      c.end = Math.max(c.end, nx.end); c.captions = [...c.captions, ...nx.captions];
      c.captionsEdited = c.captionsEdited || nx.captionsEdited;
      JOB.clips.splice(i + 1, 1); renumber(); kfCache.clear(); save(); renderAll(); return;
    }
    case 'dup': {
      const i = JOB.clips.indexOf(c), d2 = { ...JSON.parse(JSON.stringify(c)), id: nid(), thumb: c.thumb };
      JOB.clips.splice(i + 1, 0, d2); renumber(); selId = d2.id; save(); renderAll(); return;
    }
    case 'del': {
      if (JOB.clips.length === 1) return toast('Debe quedar al menos un clip. Vuelve a Ajustes para generar otros.');
      const i = JOB.clips.indexOf(c);
      JOB.clips.splice(i, 1); renumber();
      selId = (JOB.clips[i] || JOB.clips[i - 1]).id;
      save(); renderAll(); seek(sel().start); return;
    }
  }
});
function renumber() { JOB.clips.forEach((c, i) => { c.n = i + 1; }); }
$('#cj-insp').addEventListener('input', e => {
  if (step !== 'review') return;
  const c = sel(), el = e.target;
  if (!c) return;
  if (el.id === 'ci-title') {
    c.title = el.value; c.titleSource = 'manual'; c.titleError = null; save(); dirty = true;
    for (const n of [document.querySelector('.clip-card.on .cc-body b'), document.querySelector('#cj-insp .ins-head h3')]) if (n) n.textContent = c.title || 'Sin título';
    return;
  }
  if (el.id === 'ci-offset') { c.reframe = { ...(c.reframe || {}), offset: Number(el.value) }; $('#o-ci-offset').textContent = Math.round(Number(el.value) * 100) + '%'; save(); dirty = true; return; }
  if (el.dataset.ctk) {
    const v = el.type === 'checkbox' ? el.checked : el.type === 'range' || el.type === 'number' ? Number(el.value) : el.value;
    c.titleStyle = { ...titleStyleOf(c), [el.dataset.ctk]: v };
    const o = document.getElementById('o-' + el.id); if (o) o.textContent = Math.round(v * 100);
    save(); dirty = true; return;
  }
  if (el.dataset.line != null) {
    const l = c.captions[Number(el.dataset.line)];
    l.words = Split.retimeWords(el.value, l.start, l.end); l.text = el.value; c.captionsEdited = true;
    save(); dirty = true;
  }
});
$('#cj-insp').addEventListener('change', e => {
  const c = sel(), el = e.target;
  if (!c || step !== 'review') return;
  if (el.id === 'ci-start' || el.id === 'ci-end') {
    const v = Split.parseTime(el.value);
    if (Number.isNaN(v)) { el.classList.add('bad'); return toast('Usa el formato HH:MM:SS.'); }
    editClip(cl => (el.id === 'ci-start' ? setLimits(cl, v, cl.end) : setLimits(cl, cl.start, v)));
  }
  if (el.dataset.ctk && (el.type === 'checkbox')) editClip(() => {});
});

/* ---------- Export ---------- */
const xopts = { res: 1080, enc: null, formats: null };
let currentExportJob = null;
async function openExport() {
  const picked = JOB.clips.filter(c => c.selected);
  if (!picked.length) return toast('Marca al menos un clip para exportar.');
  if (!xopts.formats) xopts.formats = [...S().formats];
  xopts.formats = xopts.formats.filter(f => S().formats.includes(f));
  if (!xopts.formats.length) xopts.formats = [...S().formats];
  const encs = await desktop.exporter.encoders().catch(() => []);
  if (!xopts.enc) xopts.enc = encs[0] ? encs[0].id : 'libx264';
  const draw2 = () => {
    const total = picked.length * xopts.formats.length;
    modal(`<h3 id="cj-modal-title">Exportar ${picked.length} ${picked.length === 1 ? 'clip' : 'clips'}</h3>
      <div class="field"><span class="flabel">Formatos</span><div class="seg seg-left wrap">${S().formats.map(f => `<button type="button" data-xf="${f}" class="${xopts.formats.includes(f) ? 'on' : ''}">${FMT_LABEL[f]}</button>`).join('')}</div></div>
      <div class="field"><span class="flabel">Resolución</span><div class="opt-grid">${[[720, '720p', 'HD'], [1080, '1080p', 'Full HD (recomendada)']].map(([r, l, d]) => `<button type="button" class="opt${xopts.res === r ? ' on' : ''}" data-xr="${r}"><b>${l}</b><span>${d}</span></button>`).join('')}</div></div>
      <div class="field"><span class="flabel">Codificación</span><div class="enc-list">${encs.map(e => `<button type="button" class="opt${xopts.enc === e.id ? ' on' : ''}" data-xe="${e.id}"><b>Tarjeta gráfica · ${esc(e.label)}</b></button>`).join('')}<button type="button" class="opt${xopts.enc === 'libx264' ? ' on' : ''}" data-xe="libx264"><b>Procesador</b></button></div></div>
      <p class="xs-dest">${WS.exportDir ? `Se guardarán en ${esc(WS.exportDir)}` : 'Te preguntaremos en qué carpeta guardarlos.'} Nombre: <code>${esc(Split.clipFileName(JOB.source.name, picked[0].n, picked[0].title, xopts.formats[0]))}</code></p>
      <div class="row"><button type="button" class="btn primary" data-xgo>Exportar ${total} ${total === 1 ? 'video' : 'videos'}</button><button type="button" class="btn ghost" data-close>Cancelar</button></div>`, async b => {
      if (b.dataset.xf) { const f = b.dataset.xf; if (xopts.formats.includes(f) && xopts.formats.length === 1) return; xopts.formats = xopts.formats.includes(f) ? xopts.formats.filter(x => x !== f) : [...xopts.formats, f]; draw2(); }
      else if (b.dataset.xr) { xopts.res = Number(b.dataset.xr); draw2(); }
      else if (b.dataset.xe) { xopts.enc = b.dataset.xe; draw2(); }
      else if (b.hasAttribute('data-xgo')) {
        let dirOut = WS.exportDir;
        if (!dirOut) { dirOut = await desktop.ws.chooseFolder(null); if (!dirOut) return; }
        runQueue(picked, [...xopts.formats], dirOut);
      }
    });
  };
  draw2();
}
// Moments when a graphics layer ('title' or 'cap') changes; one still image covers each stretch.
function gfxTimes(c, layer) {
  const s = S(), ts = titleStyleOf(c), set = new Set([0]), d = dur(c);
  const add = t => { const q = Math.round((t - c.start) * FPS) / FPS; if (q > 0 && q < d) set.add(q); };
  if (layer === 'title') { if (s.title.enabled && ts.duration === 'first') add(c.start + ts.firstSecs); }
  else if (s.captions.enabled) for (const l of c.captions) {
    add(l.start); add(l.end);
    for (let t = l.start; t < l.start + 0.12; t += 1 / FPS) add(t);
    if (s.captions.hl) l.words.forEach(w => add(w.start));
  }
  return [...set].sort((a, b) => a - b);
}
// PNG encoding runs in a small pool of workers (lib/png-worker.js), several images at a time.
const pngPool = (() => {
  let workers = null, seq = 0;
  const waiting = new Map();
  const size = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));
  const start = () => {
    workers = Array.from({ length: size }, () => {
      const w = new Worker('lib/png-worker.js');
      w.onmessage = e => { const p = waiting.get(e.data.id); waiting.delete(e.data.id); if (e.data.error) p.reject(new Error(e.data.error)); else p.resolve(e.data.out); };
      return w;
    });
  };
  return {
    size,
    encode(img) {
      if (!workers) start();
      const id = ++seq;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        workers[id % size].postMessage({ id, w: img.width, h: img.height, buf: img.data.buffer }, [img.data.buffer]);
      });
    },
  };
})();
// One graphics layer as still images cropped to the strip its text ever covers (blending a full
// 1080×1920 transparent frame cost more than the rest of the graph). Stretches with nothing on
// screen share one empty image, and the layer is only blended while something shows.
// Returns null when the layer never shows, else { file, y, spans }.
async function gfxLayer(job, c, W, H, format, layer) {
  const times = gfxTimes(c, layer), d = dur(c), at = j => c.start + times[j] + 1e-4;
  const probe = document.createElement('canvas'); probe.width = 4; probe.height = 4;
  const pg = probe.getContext('2d'), boxes = times.map((_, j) => drawGraphics(pg, W, H, format, c, at(j), null, layer)[layer]);
  if (!boxes.some(Boolean)) return null;
  const m = Math.ceil(0.05 * Math.min(W, H)); // stroke, glow and shadows reach past the box
  let top = H, bottom = 0;
  for (const b of boxes) if (b) { top = Math.min(top, b.cy - b.h / 2 - m); bottom = Math.max(bottom, b.cy + b.h / 2 + m); }
  const y = Math.max(0, Math.floor(top / 2) * 2), h = Math.min(H - y, evenN(bottom - y + 1));
  const strip = document.createElement('canvas'); strip.width = W; strip.height = h;
  const g = strip.getContext('2d', { willReadFrequently: true }), list = ['ffconcat version 1.0'], spans = [];
  let emptyFile = null;
  // Up to two images per worker in flight; each is written to disk as soon as it is encoded.
  const inFlight = new Set();
  const put = async file => {
    while (inFlight.size >= pngPool.size * 2) await Promise.race(inFlight);
    const p = pngPool.encode(g.getImageData(0, 0, W, h)).then(buf => desktop.exporter.write(job.id, file, buf));
    inFlight.add(p); p.then(() => inFlight.delete(p), () => inFlight.delete(p));
  };
  for (let j = 0; j < times.length; j++) {
    if (cancelled) throw new Error('cancelled');
    const len = (j + 1 < times.length ? times[j + 1] : d) - times[j];
    let file;
    if (!boxes[j]) {
      if (!emptyFile) { emptyFile = layer + '/empty.png'; g.clearRect(0, 0, W, h); await put(emptyFile); }
      file = emptyFile;
    } else {
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, h); g.setTransform(1, 0, 0, 1, 0, -y);
      drawGraphics(g, W, H, format, c, at(j), null, layer);
      g.setTransform(1, 0, 0, 1, 0, 0);
      file = layer + '/' + String(j).padStart(5, '0') + '.png';
      await put(file);
      const last = spans[spans.length - 1];
      if (last && times[j] - last[1] < 1.5 / FPS) last[1] = times[j] + len; else spans.push([times[j], times[j] + len]);
    }
    list.push("file '" + file + "'", 'duration ' + len.toFixed(4));
    if (j + 1 === times.length) list.push("file '" + file + "'");
  }
  await Promise.all(inFlight);
  await desktop.exporter.write(job.id, layer + '.ffconcat', new TextEncoder().encode(list.join('\n') + '\n').buffer);
  return { file: layer + '.ffconcat', y, spans };
}
const evenN = v => Math.max(2, Math.round(v / 2) * 2);
// Writes everything an export needs (graphics stills, graph) and returns how to run it; the
// queue prepares the next clip while FFmpeg encodes the current one.
async function prepareOne(c, format, dirOut) {
  const ex = desktop.exporter, base = RF.FORMATS[format], k = xopts.res / Math.min(...base);
  const W = evenN(base[0] * k), H = evenN(base[1] * k), d = dur(c), rf = rfOf(c), sw = JOB.source.w, sh = JOB.source.h;
  const outPath = await desktop.ws.exportPath(dirOut, Split.clipFileName(JOB.source.name, c.n, c.title, format));
  const job = await ex.begin();
  try {
    const inputs = ['-ss', c.start.toFixed(3), '-t', d.toFixed(3), '-i', JOB.source.path];
    let nIn = 1;
    const graph = [], head = `[0:v]setpts=PTS-STARTPTS,fps=${FPS}`;
    if (rf.mode === 'fit') {
      const p = RF.fitPlacement(sw, sh, W, H, rf.valign), fw = evenN(p.w), fh = evenN(p.h);
      const x = Math.round((W - fw) / 2), y = rf.valign === 'top' ? 0 : rf.valign === 'bottom' ? H - fh : Math.round((H - fh) / 2);
      if (rf.bg === 'color') graph.push(`color=c=0x${rf.bgColor.replace('#', '')}:s=${W}x${H}:r=${FPS}:d=${d.toFixed(3)}[bg]`, `${head},scale=${fw}:${fh}[fg]`);
      else if (rf.bg === 'image' && bgImg && rf.bgImage) {
        const item = WS.library.find(i2 => i2.id === rf.bgImage);
        inputs.push('-i', WS.libraryDir + '\\' + item.file); nIn++;
        graph.push(`[1:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},loop=loop=${Math.ceil(d * FPS)}:size=1:start=0,setpts=N/${FPS}/TB[bg]`, `${head},scale=${fw}:${fh}[fg]`);
      } else {
        // Blur and darken at 1/8 size (darkening in YUV avoids an RGB round trip), then enlarge.
        const bw = evenN(W / 8), bh = evenN(H / 8);
        graph.push(`${head},split[bs][fs]`,
          `[bs]scale=${bw}:${bh}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${bw}:${bh},boxblur=4:2,format=yuv420p,lutyuv=y=16+(val-16)*0.62:u=128+(val-128)*0.62:v=128+(val-128)*0.62,scale=${W}:${H}:flags=fast_bilinear[bg]`,
          `[fs]scale=${fw}:${fh}[fg]`);
        // When the video spans the full width (or height), only the strips around it need the
        // background: stacking them is much cheaper than blending onto a whole frame.
        // (Offsets must be even: 4:2:0 video cannot be cut at odd rows or columns.)
        const bands = fw === W && y % 2 === 0 && y + fh < H ? [[0, y, W, y], [y + fh, H - y - fh, W, H - y - fh]]
          : fh === H && x % 2 === 0 && x + fw < W ? [[0, x, x, H], [x + fw, W - x - fw, W - x - fw, H]] : null;
        if (bands) {
          const vert = fw === W, parts = [];
          bands.forEach(([at, len, bwid, bhgt], i) => {
            if (len < 2) return;
            graph.push(vert ? `[bg${i}]crop=${W}:${bhgt}:0:${at}[band${i}]` : `[bg${i}]crop=${bwid}:${H}:${at}:0[band${i}]`);
            parts.push(i);
          });
          graph.splice(graph.length - parts.length, 0, `[bg]split=${parts.length}${parts.map(i => `[bg${i}]`).join('')}`);
          const order = [...(parts.includes(0) ? ['[band0]'] : []), '[fg]', ...(parts.includes(1) ? ['[band1]'] : [])];
          graph.push(order.length > 1 ? `${order.join('')}${vert ? 'vstack' : 'hstack'}=inputs=${order.length},setsar=1,format=yuv420p[base]` : '[fg]setsar=1,format=yuv420p[base]');
        } else graph.push(`[bg][fg]overlay=x=${x}:y=${y}:shortest=1,setsar=1,format=yuv420p[base]`);
      }
      if (rf.bg === 'color' || (rf.bg === 'image' && bgImg && rf.bgImage)) graph.push(`[bg][fg]overlay=x=${x}:y=${y}:shortest=1,setsar=1,format=yuv420p[base]`);
    } else {
      const win = RF.cropWindow(sw, sh, W, H, cropCenter(c, format, rf, c.start), 0.5);
      const cw = evenN(win.w), ch = evenN(win.h), cy = Math.round(win.y);
      if (rf.mode === 'track' && keyframes(c, format, rf)) {
        const kf = keyframes(c, format, rf).map(p => ({ t: p.t, cx: cropCenter(c, format, rf, p.t) }));
        await ex.write(job.id, 'track.txt', new TextEncoder().encode(RF.cropCommands(kf, c.start, d, sw, sh, W, H, 10)).buffer);
        graph.push(`${head},sendcmd=f=track.txt,crop@trk=w=${cw}:h=${ch}:x=${Math.round(win.x)}:y=${cy},scale=${W}:${H},setsar=1,format=yuv420p[base]`);
      } else graph.push(`${head},crop=${cw}:${ch}:${Math.round(win.x)}:${cy},scale=${W}:${H},setsar=1,format=yuv420p[base]`);
    }
    // Title and subtitles: drawn with the same code as the preview, each as its own thin strip.
    let cur = 'base';
    for (const layer of ['title', 'cap']) {
      const L = await gfxLayer(job, c, W, H, format, layer);
      if (!L) continue;
      inputs.push('-f', 'concat', '-safe', '0', '-i', L.file);
      const always = L.spans.length === 1 && L.spans[0][0] <= 1e-6 && L.spans[0][1] >= d - 1e-3;
      const enable = always ? '' : ":enable='" + window.TijeraFX.enableExpr(L.spans) + "'";
      graph.push('[' + nIn + ':v]setpts=PTS-STARTPTS,format=yuva420p,fps=' + FPS + '[g' + layer + ']', '[' + cur + '][g' + layer + ']overlay=0:' + L.y + ':eof_action=pass' + enable + '[o' + layer + ']');
      cur = 'o' + layer; nIn++;
    }
    graph.push('[' + cur + ']format=yuv420p[vout]');
    await ex.write(job.id, 'graph.txt', new TextEncoder().encode(graph.join(';\n')).buffer);
    const argsFor = enc => [...inputs, '-filter_complex_script', 'graph.txt', '-map', '[vout]', ...(JOB.source.hasAudio ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', '192k'] : []),
      ...enc, '-r', String(FPS), '-movflags', '+faststart', '-t', d.toFixed(3), outPath];
    return { job, argsFor, d, outPath };
  } catch (err) { ex.cleanup(job.id); throw err; }
}
async function runOne(p, onProgress) {
  const ex = desktop.exporter;
  currentExportJob = p.job.id; // so "Cancelar" can stop the running FFmpeg
  const off = ex.onProgress(q => onProgress(q.time / p.d));
  try {
    try { await ex.run(p.job.id, p.argsFor(await ex.encoderArgs(xopts.enc)), p.d); }
    catch (err) {
      if (xopts.enc === 'libx264' || cancelled || /cancelled/.test(cleanErr(err))) throw err;
      await ex.run(p.job.id, p.argsFor(await ex.encoderArgs('libx264')), p.d); // GPU refused: finish on the CPU
    }
    return p.outPath;
  } finally { off(); ex.cleanup(p.job.id); }
}
async function runQueue(picked, formats, dirOut) {
  const items = picked.flatMap(c => formats.map(f => ({ c, f, state: 'queued', pct: 0, msg: '' })));
  busy = true; cancelled = false;
  video.pause(); playing = false;
  const paint = () => {
    const done = items.filter(i => i.state === 'done').length, bad = items.filter(i => i.state === 'error').length;
    const finished = items.every(i => i.state === 'done' || i.state === 'error' || i.state === 'skipped');
    modal(`<h3 id="cj-modal-title">${finished ? (bad ? `Exportación terminada con ${bad} ${bad === 1 ? 'error' : 'errores'}` : 'Clips exportados') : `Exportando ${done + 1} de ${items.length}…`}</h3>
      <ol class="queue">${items.map(i => `<li class="${i.state}"><span class="qn">${i.c.n}</span><b>${esc(i.c.title || 'Sin título')}</b><span class="qf">${i.f}</span>
        <span class="qs">${i.state === 'queued' ? 'En cola' : i.state === 'run' ? Math.round(i.pct * 100) + '%' : i.state === 'done' ? 'Listo' : i.state === 'skipped' ? 'Cancelado' : 'Error'}</span>
        ${i.state === 'run' ? `<div class="bar"><span style="width:${(i.pct * 100).toFixed(1)}%"></span></div>` : ''}${i.state === 'error' ? `<p class="err">${esc(i.msg)}</p>` : ''}</li>`).join('')}</ol>
      <p class="muted small">Carpeta: ${esc(dirOut)}</p>
      <div class="row">${finished ? `<button type="button" class="btn primary" data-xopen>Abrir la carpeta</button><button type="button" class="btn ghost" data-close>Cerrar</button>` : '<button type="button" class="btn ghost" data-xcancel>Cancelar lo que falta</button>'}</div>`, async b => {
      if (b.hasAttribute('data-xopen')) desktop.ws.openFolder(dirOut);
      if (b.hasAttribute('data-xcancel')) { cancelled = true; b.disabled = true; b.textContent = 'Cancelando…'; if (currentExportJob) desktop.exporter.cancel(currentExportJob); }
    });
  };
  let lastPaint = 0;
  paint();
  // While FFmpeg encodes one clip, the next one's subtitle images are already being drawn.
  const prep = it => {
    const t0 = performance.now();
    return prepareOne(it.c, it.f, dirOut).then(p => { console.info(`[timing] preparar ${it.c.n} ${it.f}: ${((performance.now() - t0) / 1000).toFixed(1)} s`); return { p }; }, e => ({ e }));
  };
  let next = items.length ? prep(items[0]) : null;
  for (let i = 0; i < items.length; i++) {
    const it = items[i], ready = await next;
    next = i + 1 < items.length && !cancelled ? prep(items[i + 1]) : null;
    if (cancelled) { it.state = 'skipped'; if (ready.p) desktop.exporter.cleanup(ready.p.job.id); continue; }
    it.state = 'run'; paint();
    try {
      if (ready.e) throw ready.e;
      const t1 = performance.now();
      await runOne(ready.p, p => { it.pct = clamp(p, 0, 1); if (Date.now() - lastPaint > 400) { lastPaint = Date.now(); paint(); } });
      it.state = 'done';
      console.info(`[timing] codificar ${it.c.n} ${it.f}: ${((performance.now() - t1) / 1000).toFixed(1)} s`);
    } catch (e) {
      const m = cleanErr(e);
      if (cancelled || /cancelled/.test(m)) it.state = 'skipped';
      else { it.state = 'error'; it.msg = m.split('\n').slice(-2).join(' '); }
    }
    paint();
  }
  if (next) { const r = await next; if (r.p) desktop.exporter.cleanup(r.p.job.id); }
  busy = false; cancelled = false;
  paint();
}

/* ---------- AI settings ---------- */
async function openAISettings() {
  let s = await desktop.ai.getSettings(), testMsg = '';
  const draw2 = () => {
    modal(`<h3 id="cj-modal-title">Ajustes de IA</h3>
      <p class="muted small">Se usa para Sharp, el asistente de edición, y para los títulos de los clips. La clave se guarda cifrada en este equipo y solo se envía al proveedor que elijas.</p>
      <div class="field"><span class="flabel">Proveedor</span><div class="enc-list">
        <button type="button" class="opt${s.provider === 'anthropic' ? ' on' : ''}" data-prov="anthropic"><b>Claude (Anthropic)</b><span>Recomendado. Necesita una clave de console.anthropic.com.</span></button>
        <button type="button" class="opt${s.provider === 'openrouter' ? ' on' : ''}" data-prov="openrouter"><b>OpenRouter</b><span>Cientos de modelos con una sola clave de openrouter.ai. Para Sharp, elige uno que admita herramientas.</span></button>
        <button type="button" class="opt${s.provider === 'openai' ? ' on' : ''}" data-prov="openai"><b>Compatible con OpenAI</b><span>OpenAI, Groq, o modelos locales con Ollama o LM Studio.</span></button>
        <button type="button" class="opt${s.provider === 'none' ? ' on' : ''}" data-prov="none"><b>Sin IA</b><span>El título es la primera frase del clip. Gratis y sin conexión.</span></button>
      </div></div>
      ${s.provider !== 'none' ? `<div class="field"><label class="flabel" for="ai-model">Modelo</label><input type="text" id="ai-model" value="${esc(s.model)}" spellcheck="false" placeholder="${s.provider === 'openrouter' ? 'proveedor/modelo, como aparece en openrouter.ai/models' : s.provider === 'openai' ? 'por ejemplo, el nombre del modelo en tu servicio' : ''}"></div>
        ${s.provider === 'openai' ? `<div class="field"><label class="flabel" for="ai-url">URL base</label><input type="text" id="ai-url" value="${esc(s.baseUrl)}" spellcheck="false"><p class="hint">Ollama: http://localhost:11434/v1 · LM Studio: http://localhost:1234/v1</p></div>` : ''}
        <div class="field"><label class="flabel" for="ai-key">Clave API ${s.hasKey ? '<output>guardada</output>' : ''}</label><input type="password" id="ai-key" placeholder="${s.hasKey ? 'Déjalo vacío para conservar la clave guardada' : 'Pega aquí tu clave'}" autocomplete="off"></div>
        ${s.provider === 'anthropic' ? '<p class="hint">El modelo predeterminado es claude-opus-5-5, el mejor para Sharp. Para títulos de miles de clips, claude-haiku-5-5 cuesta mucho menos.</p>' : ''}
        ${s.provider === 'openrouter' ? '<p class="hint">Copia el nombre exacto del modelo desde openrouter.ai/models. Sharp necesita que el modelo admita herramientas (tools) e imágenes.</p>' : ''}` : ''}
      ${testMsg ? `<p class="${/^Funciona/.test(testMsg) ? 'ok-msg' : 'ex-err'}">${esc(testMsg)}</p>` : ''}
      <div class="row"><button type="button" class="btn primary" data-ai-save>Guardar</button>${s.provider !== 'none' ? '<button type="button" class="btn" data-ai-test>Guardar y probar</button>' : ''}${s.hasKey ? '<button type="button" class="btn ghost danger-text" data-ai-forget>Borrar la clave</button>' : ''}<button type="button" class="btn ghost" data-close>Cerrar</button></div>`, async b => {
      const collect = () => ({ provider: s.provider, model: $('#ai-model') ? $('#ai-model').value : undefined, baseUrl: $('#ai-url') ? $('#ai-url').value : undefined, ...($('#ai-key') && $('#ai-key').value.trim() ? { apiKey: $('#ai-key').value.trim() } : {}) });
      try {
        if (b.dataset.prov) { s = await desktop.ai.setSettings({ provider: b.dataset.prov }); testMsg = ''; return draw2(); }
        if (b.hasAttribute('data-ai-forget')) { s = await desktop.ai.setSettings({ provider: s.provider, apiKey: '' }); testMsg = ''; return draw2(); }
        if (b.hasAttribute('data-ai-save')) { s = await desktop.ai.setSettings(collect()); toast('Ajustes de IA guardados'); return closeModal(); }
        if (b.hasAttribute('data-ai-test')) {
          s = await desktop.ai.setSettings(collect());
          b.disabled = true; b.textContent = 'Probando…';
          const r = await desktop.ai.test();
          testMsg = r.ok ? `Funciona. Título de prueba: «${r.title}»` : r.error;
          return draw2();
        }
      } catch (e) { testMsg = cleanErr(e); draw2(); }
    });
  };
  draw2();
}

/* ---------- Header ---------- */
document.querySelector('.cj-steps').addEventListener('click', e => {
  const b = e.target.closest('[data-step]');
  if (!b || b.disabled || busy) return;
  step = b.dataset.step;
  if (step === 'review' && !sel() && JOB.clips[0]) selId = JOB.clips[0].id;
  video.pause(); playing = false;
  renderAll();
  if (step === 'review' && sel()) seek(sel().start);
});
$('#cj-go').addEventListener('click', () => { if (busy) return; if (step === 'setup') generate(); else openExport(); });
$('#cj-back').addEventListener('click', back);
$('#cj-ai').addEventListener('click', openAISettings);
$('#cj-name').addEventListener('input', save);
document.addEventListener('keydown', e => {
  if ($('#clips').hidden || !$('#cj-modal').hidden) return;
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.code === 'Space') { e.preventDefault(); if (tag === 'BUTTON') e.target.blur(); togglePlay(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); seek((video.currentTime || 0) - (e.shiftKey ? 5 : 1 / FPS)); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); seek((video.currentTime || 0) + (e.shiftKey ? 5 : 1 / FPS)); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); flush().then(() => toast('Guardado')); }
});
window.addEventListener('beforeunload', () => { if (JOB) flush(); });

requestAnimationFrame(loop);
window.TijeraClips = { open, startNew, openAISettings };
})();
