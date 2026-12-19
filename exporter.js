// FFmpeg export jobs: a temp folder for rendered graphics, media probing and the encode itself.
const { app, ipcMain, dialog, shell, BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

// Exports use the bundled FFmpeg 8.1 (vendor/ffmpeg, see its README): it runs filters and encoding in
// parallel, unlike the 6.1 in ffmpeg-static, which stays as the fallback. Both are unpacked from app.asar.
const unpacked = p => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const VENDOR_FFMPEG = unpacked(path.join(__dirname, 'vendor', 'ffmpeg', 'ffmpeg.exe'));
const FFMPEG = require('node:fs').existsSync(VENDOR_FFMPEG) ? VENDOR_FFMPEG : unpacked(require('ffmpeg-static'));

const jobs = new Map(); // id -> { dir, proc }
const probeCache = new Map();

function run(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG, args, { windowsHide: true, ...opts });
    let err = '';
    proc.stderr.on('data', d => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    proc.on('error', reject);
    proc.on('close', code => resolve({ code, err, proc }));
  });
}

async function hasAudio(file) {
  if (probeCache.has(file)) return probeCache.get(file);
  const { err } = await run(['-hide_banner', '-i', file]);
  const yes = /Stream #\d+:\d+.*: Audio:/.test(err);
  probeCache.set(file, yes);
  return yes;
}

// Hardware H.264 encoders, in order of preference. Each one is tried with a tiny real encode
// because FFmpeg lists them even when the GPU or its driver is missing.
const GPU_ENCODERS = [
  { id: 'h264_nvenc', label: 'NVIDIA (NVENC)', args: ['-c:v', 'h264_nvenc', '-preset', 'p3', '-rc', 'vbr', '-cq', '21', '-b:v', '0', '-pix_fmt', 'yuv420p'] },
  { id: 'h264_qsv', label: 'Intel (Quick Sync)', args: ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '22', '-pix_fmt', 'nv12'] },
  { id: 'h264_amf', label: 'AMD (AMF)', args: ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22', '-pix_fmt', 'yuv420p'] },
];
const CPU_ENCODER = { id: 'libx264', label: 'Procesador', args: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'] };
let encodersPromise = null;
function detectEncoders() {
  if (!encodersPromise) {
    encodersPromise = (async () => {
      const found = [];
      for (const enc of GPU_ENCODERS) {
        const { code } = await run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=30:d=0.2', ...enc.args, '-f', 'null', '-']);
        if (code === 0) found.push({ id: enc.id, label: enc.label });
      }
      return found;
    })();
  }
  return encodersPromise;
}
const encoderArgs = id => (GPU_ENCODERS.find(e => e.id === id) || CPU_ENCODER).args;

function register() {
  ipcMain.handle('export:encoders', () => detectEncoders());
  ipcMain.handle('export:encoderArgs', (_e, id) => encoderArgs(id));

  ipcMain.handle('export:choose', async (event, { defaultName, filters }) => {
    if (process.env.TIJERA_SMOKE_EXPORT) return process.env.TIJERA_SMOKE_EXPORT;
    const win = BrowserWindow.fromWebContents(event.sender);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('videos'), defaultName), filters,
    });
    return canceled ? null : filePath;
  });

  ipcMain.handle('export:begin', async () => {
    const id = Math.random().toString(36).slice(2, 10);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tijera-'));
    jobs.set(id, { dir, proc: null, cancelled: false });
    return { id, dir };
  });

  ipcMain.handle('export:write', async (_e, { id, name, data }) => {
    const job = jobs.get(id);
    if (!job) throw new Error('Exportación no encontrada');
    if (name.includes('..') || path.isAbsolute(name)) throw new Error('Nombre de archivo inválido');
    await fs.mkdir(path.dirname(path.join(job.dir, name)), { recursive: true });
    await fs.writeFile(path.join(job.dir, name), Buffer.from(data));
  });

  ipcMain.handle('export:probe', async (_e, files) => {
    const out = {};
    for (const f of files) out[f] = await hasAudio(f);
    return out;
  });

  ipcMain.handle('export:run', async (event, { id, args, duration }) => {
    const job = jobs.get(id);
    if (!job) throw new Error('Exportación no encontrada');
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      // Dev: with TIJERA_KEEP_EXPORT the job folder is kept, with the exact arguments, to rerun by hand.
      if (process.env.TIJERA_KEEP_EXPORT) require('node:fs').writeFileSync(path.join(job.dir, 'args.json'), JSON.stringify(args));
      const proc = spawn(FFMPEG, ['-hide_banner', '-y', ...args], { cwd: job.dir, windowsHide: true });
      job.proc = proc;
      let tail = '';
      proc.stderr.on('data', chunk => {
        const s = chunk.toString();
        tail = (tail + s).slice(-6000);
        const m = /time=(\d+):(\d+):(\d+\.\d+)/.exec(s);
        if (m && !event.sender.isDestroyed()) {
          const t = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
          const elapsed = (Date.now() - t0) / 1000;
          event.sender.send('export:progress', { time: t, duration, speed: elapsed > 0 ? t / elapsed : 0 });
        }
      });
      proc.on('error', reject);
      proc.on('close', code => {
        job.proc = null;
        if (job.cancelled) return reject(new Error('cancelled'));
        if (code === 0) return resolve({ seconds: (Date.now() - t0) / 1000 });
        const lines = tail.split(/\r?\n/).filter(Boolean).slice(-8).join('\n');
        reject(new Error(lines || `FFmpeg terminó con el código ${code}`));
      });
    });
  });

  ipcMain.handle('export:cancel', (_e, id) => {
    const job = jobs.get(id);
    if (job) { job.cancelled = true; if (job.proc) job.proc.kill(); }
  });

  ipcMain.handle('export:cleanup', async (_e, id) => {
    const job = jobs.get(id);
    jobs.delete(id);
    if (job && !process.env.TIJERA_KEEP_EXPORT) await fs.rm(job.dir, { recursive: true, force: true });
  });

  ipcMain.handle('file:open', (_e, filePath) => shell.openPath(filePath));
}

module.exports = { register };
