// Narrow bridge between the editor page and the desktop shell.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listen = channel => cb => {
  const fn = (_e, p) => cb(p);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('tijera', {
  desktop: true,
  pathForFile: file => webUtils.getPathForFile(file),
  transcribe: (audio, opts) => ipcRenderer.invoke('asr:transcribe', { audio, ...opts }),
  onAsrProgress: listen('asr:progress'),
  saveFile: (data, defaultName, filters) => ipcRenderer.invoke('file:save', { data, defaultName, filters }),
  showInFolder: filePath => ipcRenderer.invoke('file:show', filePath),
  openFile: filePath => ipcRenderer.invoke('file:open', filePath),
  ws: {
    list: () => ipcRenderer.invoke('ws:list'),
    create: name => ipcRenderer.invoke('ws:create', name),
    rename: (id, name) => ipcRenderer.invoke('ws:rename', id, name),
    setExportDir: (id, dir) => ipcRenderer.invoke('ws:setExportDir', id, dir),
    setTemplate: (id, template) => ipcRenderer.invoke('ws:setTemplate', id, template),
    remove: id => ipcRenderer.invoke('ws:delete', id),
    chooseFolder: current => ipcRenderer.invoke('ws:chooseFolder', current),
    openFolder: dir => ipcRenderer.invoke('ws:openFolder', dir),
    libAdd: (id, src, meta) => ipcRenderer.invoke('lib:add', id, src, meta),
    libSetMeta: (id, itemId, meta) => ipcRenderer.invoke('lib:setMeta', id, itemId, meta),
    libUsage: (id, itemId) => ipcRenderer.invoke('lib:usage', id, itemId),
    libRemove: (id, itemId) => ipcRenderer.invoke('lib:remove', id, itemId),
    projCreate: (id, name) => ipcRenderer.invoke('proj:create', id, name),
    projRead: (id, pid) => ipcRenderer.invoke('proj:read', id, pid),
    projWrite: (id, pid, data, meta) => ipcRenderer.invoke('proj:write', id, pid, data, meta),
    projWriteSync: (id, pid, data, meta) => ipcRenderer.sendSync('proj:writeSync', id, pid, data, meta),
    projDelete: (id, pid) => ipcRenderer.invoke('proj:delete', id, pid),
    exportPath: (dir, name) => ipcRenderer.invoke('export:autoPath', dir, name),
  },
  ai: {
    getSettings: () => ipcRenderer.invoke('ai:getSettings'),
    setSettings: s => ipcRenderer.invoke('ai:setSettings', s),
    test: () => ipcRenderer.invoke('ai:test'),
    title: req => ipcRenderer.invoke('ai:title', req),
  },
  sharp: {
    turn: (id, req) => ipcRenderer.invoke('sharp:turn', id, req),
    cancel: id => ipcRenderer.invoke('sharp:cancel', id),
    onDelta: cb => { const f = (_e, d) => cb(d); ipcRenderer.on('sharp:delta', f); return () => ipcRenderer.removeListener('sharp:delta', f); },
  },
  clips: {
    chooseFile: () => ipcRenderer.invoke('cj:chooseFile'),
    create: (wid, data) => ipcRenderer.invoke('cj:create', wid, data),
    read: (wid, jid) => ipcRenderer.invoke('cj:read', wid, jid),
    write: (wid, job) => ipcRenderer.invoke('cj:write', wid, job),
    remove: (wid, jid) => ipcRenderer.invoke('cj:delete', wid, jid),
    transcript: (wid, jid) => ipcRenderer.invoke('cj:transcript', wid, jid),
    transcribe: (wid, jid, opts) => ipcRenderer.invoke('cj:transcribe', wid, jid, opts),
    track: (wid, jid, range) => ipcRenderer.invoke('cj:track', wid, jid, range),
    thumbs: (wid, jid, times) => ipcRenderer.invoke('cj:thumbs', wid, jid, times),
    cancel: () => ipcRenderer.invoke('cj:cancel'),
    onProgress: listen('cj:progress'),
  },
  exporter: {
    choose: (defaultName, filters) => ipcRenderer.invoke('export:choose', { defaultName, filters }),
    begin: () => ipcRenderer.invoke('export:begin'),
    write: (id, name, data) => ipcRenderer.invoke('export:write', { id, name, data }),
    probe: files => ipcRenderer.invoke('export:probe', files),
    encoders: () => ipcRenderer.invoke('export:encoders'),
    encoderArgs: id => ipcRenderer.invoke('export:encoderArgs', id),
    run: (id, args, duration) => ipcRenderer.invoke('export:run', { id, args, duration }),
    cancel: id => ipcRenderer.invoke('export:cancel', id),
    cleanup: id => ipcRenderer.invoke('export:cleanup', id),
    onProgress: listen('export:progress'),
  },
});
