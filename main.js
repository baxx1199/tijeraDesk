// Tijera desktop shell: serves the editor from app://, saves files natively and
// runs Whisper speech recognition locally in the main process.
const { app, BrowserWindow, protocol, net, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const RENDERER_DIR = path.join(__dirname, 'renderer');

// Smoke tests keep their workspaces apart from the user's real ones.
if (process.env.TIJERA_SMOKE) app.setPath('userData', path.join(process.env.TIJERA_SMOKE, 'userdata'));

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Tijera',
    backgroundColor: '#11131a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.loadURL('app://tijera/index.html');
  // Links open in the system browser, never inside the editor window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => e.preventDefault());
  if (process.env.TIJERA_SMOKE) require(process.env.TIJERA_SMOKE_CLIPS ? './scripts/smoke-clips.js' : process.env.TIJERA_SMOKE_FX ? './scripts/smoke-fx.js' : process.env.TIJERA_SMOKE_SHARP ? './scripts/smoke-sharp.js' : './scripts/smoke.js')(win, app);
}

app.whenReady().then(() => {
  const workspaces = require('./workspaces.js');
  const clipjobs = require('./clipjobs.js');
  workspaces.register();
  clipjobs.register();
  require('./ai.js').register();
  require('./sharp.js').register();
  protocol.handle('app', req => {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith('/media/')) return workspaces.serveMedia(pathname, req);
    if (pathname.startsWith('/source/')) return clipjobs.serveSource(pathname, req);
    const file = path.normalize(path.join(RENDERER_DIR, decodeURIComponent(pathname)));
    if (!file.startsWith(RENDERER_DIR + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  ipcMain.handle('file:save', async (event, { data, defaultName, filters }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('videos'), defaultName),
      filters,
    });
    if (canceled || !filePath) return null;
    await fs.writeFile(filePath, Buffer.from(data));
    return filePath;
  });

  ipcMain.handle('file:show', (_e, filePath) => shell.showItemInFolder(filePath));
  require('./exporter.js').register();

  let busy = false;
  ipcMain.handle('asr:transcribe', async (event, { audio, model, language }) => {
    if (busy) throw new Error('Ya hay una transcripción en curso.');
    busy = true;
    try {
      const { transcribe } = await import('./asr.mjs');
      const send = p => { if (!event.sender.isDestroyed()) event.sender.send('asr:progress', p); };
      return await transcribe(audio, {
        model,
        language,
        cacheDir: path.join(app.getPath('appData'), 'Tijera', 'models'),
        onProgress: send,
      });
    } finally {
      busy = false;
    }
  });

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
