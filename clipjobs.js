// "Dividir en clips" jobs, stored per workspace:
//   <workspace>/clipjobs/<id>.json            settings, cut points, titles, edits
//   <workspace>/clipjobs/<id>.transcript.json  words of the source, with the time ranges already covered
//   <workspace>/clipjobs/<id>.tracks.json      face samples per clip range (speaker tracking cache)
// Long work (transcription, face tracking) runs in a utility process so the window never freezes.
const { ipcMain, dialog, utilityProcess, BrowserWindow, app } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const W = require('./workspaces.js');
const Split = require('./renderer/lib/splitting.js');

const FFMPEG = require('ffmpeg-static').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const ID = /^[a-z0-9]{6,24}$/;
const dir = wid => path.join(W.wsDir(wid), 'clipjobs');
const file = (wid, jid, suffix = '') => { if (!ID.test(jid)) throw new Error('Identificador inválido'); return path.join(dir(wid), jid + suffix + '.json'); };
const readOr = async (f, fallback) => { try { return await W.readJson(f); } catch { return fallback; } };

/* ---------- Worker ---------- */
let worker = null, seq = 0;
const pending = new Map();
function getWorker() {
  if (!worker) {
    worker = utilityProcess.fork(path.join(__dirname, 'worker', 'jobs.mjs'), [], { serviceName: 'Tijera: trabajos largos' });
    worker.on('message', m => {
      const p = pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress' || m.type === 'language') return p.onEvent(m);
      pending.delete(m.id);
      if (m.type === 'result') p.resolve(m.result); else p.reject(new Error(m.message));
    });
    worker.on('exit', () => {
      worker = null;
      for (const p of pending.values()) p.reject(new Error('cancelled'));
      pending.clear();
    });
  }
  return worker;
}
function runWorker(msg, onEvent) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject, onEvent: onEvent || (() => {}) });
    getWorker().postMessage({ ...msg, id, ffmpeg: FFMPEG });
  });
}

/* ---------- Source probing ---------- */
function probe(src) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-i', src], { windowsHide: true });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', () => {
      const d = /Duration: (\d+):(\d+):(\d+\.?\d*)/.exec(err);
      const v = /Stream #\d+:\d+.*: Video: .*?(\d{2,5})x(\d{2,5})/.exec(err);
      if (!d || !v) return reject(new Error('No se reconoce el archivo como video.'));
      const rot = /rotate\s*:\s*(-?\d+)|rotation of (-?\d+)/.exec(err);
      const turned = rot && Math.abs(Number(rot[1] || rot[2])) % 180 === 90;
      resolve({
        duration: Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]),
        w: Number(turned ? v[2] : v[1]), h: Number(turned ? v[1] : v[2]),
        hasAudio: /Stream #\d+:\d+.*: Audio:/.test(err),
      });
    });
  });
}

function thumb(src, t) {
  return new Promise(resolve => {
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, t)), '-i', src, '-frames:v', '1', '-vf', 'scale=320:-2', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '6', 'pipe:1'], { windowsHide: true });
    const chunks = [];
    p.stdout.on('data', c => chunks.push(c));
    p.on('error', () => resolve(null));
    p.on('close', code => resolve(code === 0 && chunks.length ? 'data:image/jpeg;base64,' + Buffer.concat(chunks).toString('base64') : null));
  });
}

async function saveJob(wid, job) {
  job.updatedAt = Date.now();
  await W.writeJson(file(wid, job.id), job);
  await W.mutate(wid, ws => {
    ws.clipJobs = ws.clipJobs || [];
    const meta = { id: job.id, name: job.name, sourceName: job.source.name, duration: job.source.duration, clipCount: (job.clips || []).length, updatedAt: job.updatedAt, thumb: job.thumb || null };
    const i = ws.clipJobs.findIndex(x => x.id === job.id);
    if (i >= 0) ws.clipJobs[i] = meta; else ws.clipJobs.push(meta);
  });
}

// Serves app://tijera/source/<workspace>/<job>: the long video, wherever it lives on disk.
async function serveSource(pathname, req) {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length !== 3) return new Response('Not found', { status: 404 });
  const job = await readOr(file(parts[1], parts[2]), null);
  if (!job) return new Response('Not found', { status: 404 });
  return W.serveFile(job.source.path, req);
}

function register() {
  const h = (ch, fn) => ipcMain.handle(ch, (_e, ...a) => fn(...a));
  const progress = (event, jid) => m => { if (!event.sender.isDestroyed()) event.sender.send('cj:progress', { jid, ...m }); };

  ipcMain.handle('cj:chooseFile', async event => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: 'Video largo para dividir en clips', defaultPath: app.getPath('videos'), properties: ['openFile'],
      filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi'] }],
    });
    return r.canceled ? null : r.filePaths[0];
  });

  // source: { kind: 'library', itemId, path, name } | { kind: 'file', path }
  h('cj:create', async (wid, { name, source, settings }) => {
    const info = await probe(source.path);
    const job = {
      id: W.newId(), name: name || path.basename(source.path).replace(/\.[^.]+$/, ''), createdAt: Date.now(),
      source: { ...source, name: source.name || path.basename(source.path).replace(/\.[^.]+$/, ''), ...info },
      settings: settings || null, clips: [], stage: 'setup',
    };
    job.thumb = await thumb(source.path, Math.min(5, info.duration / 3));
    await fs.mkdir(dir(wid), { recursive: true });
    await saveJob(wid, job);
    return job;
  });
  h('cj:read', (wid, jid) => readOr(file(wid, jid), null));
  h('cj:write', async (wid, job) => { await saveJob(wid, job); return job.updatedAt; });
  h('cj:delete', async (wid, jid) => {
    for (const s of ['', '.transcript', '.tracks']) await fs.rm(file(wid, jid, s), { force: true });
    return W.mutate(wid, ws => { ws.clipJobs = (ws.clipJobs || []).filter(x => x.id !== jid); });
  });
  h('cj:transcript', (wid, jid) => readOr(file(wid, jid, '.transcript'), null));
  h('cj:thumbs', async (wid, jid, times) => {
    const job = await W.readJson(file(wid, jid));
    const out = [];
    for (const t of times) out.push(await thumb(job.source.path, t));
    return out;
  });

  // Transcribes only the parts of `ranges` not transcribed before (or all of them with force).
  ipcMain.handle('cj:transcribe', async (event, wid, jid, { ranges, model, language, force }) => {
    const job = await W.readJson(file(wid, jid));
    if (!job.source.hasAudio) throw new Error('El video no tiene audio: no se pueden generar subtítulos ni títulos a partir de la voz.');
    const tf = file(wid, jid, '.transcript');
    const tr = await readOr(tf, { language: null, model, covered: [], words: [] });
    const want = Split.mergeRanges(ranges);
    if (force) {
      tr.words = tr.words.filter(w => !want.some(r => w.start >= r.start && w.start < r.end));
      tr.covered = Split.subtractRanges(tr.covered, want);
    }
    const missing = Split.subtractRanges(want, tr.covered);
    if (missing.length) {
      const lang = language === 'auto' ? (tr.language || 'auto') : language;
      const res = await runWorker({ type: 'transcribe', src: job.source.path, ranges: missing, model, language: lang,
        cacheDir: path.join(app.getPath('appData'), 'Tijera', 'models') }, progress(event, jid));
      tr.words = [...tr.words, ...res.words].sort((a, b) => a.start - b.start);
      tr.covered = Split.mergeRanges([...tr.covered, ...missing]);
      if (res.language) tr.language = res.language;
      tr.model = model;
      await W.writeJson(tf, tr);
    }
    return tr;
  });

  // Face samples for one clip range, cached by range.
  ipcMain.handle('cj:track', async (event, wid, jid, { start, end }) => {
    const job = await W.readJson(file(wid, jid));
    const tf = file(wid, jid, '.tracks');
    const cache = await readOr(tf, {});
    const key = `${start.toFixed(2)}-${end.toFixed(2)}`;
    if (!cache[key]) {
      const res = await runWorker({ type: 'track', src: job.source.path, start, end, fps: 2, srcW: job.source.w, srcH: job.source.h }, progress(event, jid));
      cache[key] = res.samples;
      await W.writeJson(tf, cache);
    }
    return cache[key];
  });

  ipcMain.handle('cj:cancel', () => { if (worker) worker.kill(); });
}

module.exports = { register, serveSource, probe };
