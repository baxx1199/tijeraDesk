// Workspaces on disk: <userData>/workspaces/<id>/{workspace.json, library/, projects/<pid>.json}.
// The main process owns every write so concurrent saves never overwrite each other.
const { app, ipcMain, dialog, shell, BrowserWindow } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');

const COLORS = ['#f2b134', '#3fb8c4', '#d4668e', '#9a7ef0', '#4caf8a', '#5b84d9', '#ef6a57'];
const ID = /^[a-z0-9]{6,24}$/;
const root = () => path.join(app.getPath('userData'), 'workspaces');
const wsDir = id => { if (!ID.test(id)) throw new Error('Identificador inválido'); return path.join(root(), id); };
const libDir = id => path.join(wsDir(id), 'library');
const projFile = (id, pid) => { if (!ID.test(pid)) throw new Error('Identificador inválido'); return path.join(wsDir(id), 'projects', pid + '.json'); };
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

async function readJson(file) { return JSON.parse(await fsp.readFile(file, 'utf8')); }
async function writeJson(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(data));
  await fsp.rename(tmp, file);
}
function writeJsonSync(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data));
  fs.renameSync(file + '.tmp', file);
}

// One queue per workspace: read-modify-write of workspace.json never interleaves.
const queues = new Map();
function mutate(id, fn) {
  const prev = queues.get(id) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const file = path.join(wsDir(id), 'workspace.json');
    const ws = await readJson(file);
    const result = await fn(ws);
    await writeJson(file, ws);
    return result === undefined ? view(ws) : result;
  });
  queues.set(id, next);
  return next;
}
const view = ws => ({ ...ws, dir: wsDir(ws.id), libraryDir: libDir(ws.id) });

async function list() {
  await fsp.mkdir(root(), { recursive: true });
  const out = [];
  for (const d of await fsp.readdir(root(), { withFileTypes: true })) {
    if (!d.isDirectory() || !ID.test(d.name)) continue;
    try { out.push(view(await readJson(path.join(root(), d.name, 'workspace.json')))); } catch (e) { /* skip broken folder */ }
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

async function uniqueName(dir, base) {
  const ext = path.extname(base), stem = path.basename(base, ext).replace(/[\\/:*?"<>|]+/g, '').slice(0, 80) || 'archivo';
  for (let n = 1; ; n++) {
    const name = n === 1 ? stem + ext : `${stem} (${n})${ext}`;
    try { await fsp.access(path.join(dir, name)); } catch { return name; }
  }
}

const MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac' };

// Serves app://tijera/media/<workspace>/<file> with byte ranges so videos can seek.
async function serveMedia(pathname, req) {
  const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent); // ['media', id, file]
  if (parts.length !== 3) return new Response('Not found', { status: 404 });
  const dir = libDir(parts[1]), file = path.join(dir, parts[2]);
  if (path.dirname(file) !== dir) return new Response('Not found', { status: 404 });
  return serveFile(file, req);
}

// Streams a file with HTTP byte ranges (videos need them to seek).
async function serveFile(file, req) {
  let size;
  try { size = (await fsp.stat(file)).size; } catch { return new Response('Not found', { status: 404 }); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
      status: 206,
      headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), {
    headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
  });
}

function register() {
  const h = (ch, fn) => ipcMain.handle(ch, (_e, ...args) => fn(...args));

  h('ws:list', list);
  h('ws:create', async name => {
    const all = await list();
    const ws = { id: newId(), name: String(name || 'Nuevo espacio').slice(0, 60), color: COLORS[all.length % COLORS.length],
      exportDir: null, createdAt: Date.now(), library: [], projects: [] };
    await fsp.mkdir(path.join(wsDir(ws.id), 'library'), { recursive: true });
    await fsp.mkdir(path.join(wsDir(ws.id), 'projects'), { recursive: true });
    await writeJson(path.join(wsDir(ws.id), 'workspace.json'), ws);
    return view(ws);
  });
  h('ws:rename', (id, name) => mutate(id, ws => { ws.name = String(name).slice(0, 60) || ws.name; }));
  h('ws:setExportDir', (id, dir) => mutate(id, ws => { ws.exportDir = dir || null; }));
  h('ws:setTemplate', (id, template) => mutate(id, ws => { ws.template = template; }));
  h('ws:delete', async id => { await fsp.rm(wsDir(id), { recursive: true, force: true }); queues.delete(id); });

  ipcMain.handle('ws:chooseFolder', async (event, current) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const r = await dialog.showOpenDialog(win, { title: 'Carpeta para guardar los videos', defaultPath: current || app.getPath('videos'), properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  h('ws:openFolder', dir => shell.openPath(dir));

  // Copies a file into the workspace library and records it.
  h('lib:add', async (id, src, meta) => {
    const dir = libDir(id);
    await fsp.mkdir(dir, { recursive: true });
    const file = await uniqueName(dir, path.basename(src));
    await fsp.copyFile(src, path.join(dir, file));
    const item = { id: newId(), file, addedAt: Date.now(), ...meta };
    await mutate(id, ws => { ws.library.push(item); });
    return item;
  });
  h('lib:setMeta', (id, itemId, meta) => mutate(id, ws => { const it = ws.library.find(x => x.id === itemId); if (it) Object.assign(it, meta); }));
  h('lib:usage', async (id, itemId) => {
    const ws = await readJson(path.join(wsDir(id), 'workspace.json'));
    const names = [];
    if (ws.template && ws.template.logo && ws.template.logo.assetId === itemId) names.push('la plantilla del espacio');
    for (const p of ws.projects) {
      try { if ((await fsp.readFile(projFile(id, p.id), 'utf8')).includes(`"assetId":"${itemId}"`)) names.push(p.name); } catch { /* missing project file */ }
    }
    return names;
  });
  h('lib:remove', async (id, itemId) => {
    let file = null;
    const ws = await mutate(id, w => { const it = w.library.find(x => x.id === itemId); file = it && it.file; w.library = w.library.filter(x => x.id !== itemId); });
    if (file) await fsp.rm(path.join(libDir(id), file), { force: true });
    return ws;
  });

  h('proj:create', (id, name) => mutate(id, ws => {
    const p = { id: newId(), name: String(name).slice(0, 80), createdAt: Date.now(), updatedAt: Date.now(), duration: 0, thumb: null };
    ws.projects.push(p);
    return p;
  }));
  h('proj:read', async (id, pid) => { try { return await readJson(projFile(id, pid)); } catch { return null; } });
  h('proj:write', async (id, pid, data, meta) => {
    await writeJson(projFile(id, pid), data);
    return mutate(id, ws => { const p = ws.projects.find(x => x.id === pid); if (p) Object.assign(p, meta, { updatedAt: Date.now() }); });
  });
  h('proj:delete', async (id, pid) => {
    await fsp.rm(projFile(id, pid), { force: true });
    return mutate(id, ws => { ws.projects = ws.projects.filter(x => x.id !== pid); });
  });
  // Last-chance save while the window closes.
  ipcMain.on('proj:writeSync', (event, id, pid, data, meta) => {
    try {
      writeJsonSync(projFile(id, pid), data);
      const file = path.join(wsDir(id), 'workspace.json'), ws = JSON.parse(fs.readFileSync(file, 'utf8'));
      const p = ws.projects.find(x => x.id === pid);
      if (p) Object.assign(p, meta, { updatedAt: Date.now() });
      writeJsonSync(file, ws);
      event.returnValue = true;
    } catch (e) { event.returnValue = false; }
  });

  // Default export folder: <dir>/<name>.mp4, adding (2), (3)… instead of overwriting.
  h('export:autoPath', async (dir, name) => {
    await fsp.mkdir(dir, { recursive: true });
    return path.join(dir, await uniqueName(dir, name));
  });
}

module.exports = { register, serveMedia, serveFile, wsDir, mutate, readJson, writeJson, newId, MIME };
