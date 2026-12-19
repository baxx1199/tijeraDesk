// Dev check of worker/jobs.mjs outside Electron: node scripts/worker-test.mjs <video>
import { fork } from 'node:child_process';
import { join } from 'node:path';
import ffmpeg from 'ffmpeg-static';
const src = process.argv[2];
const w = fork('worker/jobs.mjs');
const run = msg => new Promise((res, rej) => {
  const t0 = Date.now();
  const on = m => {
    if (m.id !== msg.id) return;
    if (m.type === 'language') console.log('  idioma detectado:', m.language);
    if (m.type === 'result') { w.off('message', on); console.log(`  ${msg.type} en ${((Date.now() - t0) / 1000).toFixed(1)} s`); res(m.result); }
    if (m.type === 'error') { w.off('message', on); rej(new Error(m.message)); }
  };
  w.on('message', on); w.send(msg);
});
const tr = await run({ id: 1, type: 'transcribe', src, ranges: [{ start: 0, end: 25 }], model: 'rapido', language: 'auto', ffmpeg, cacheDir: join(process.env.APPDATA, 'Tijera', 'models') });
console.log('  palabras:', tr.words.length, '·', tr.words.slice(0, 8).map(w => `${w.w}@${w.start}`).join(' '));
const tk = await run({ id: 2, type: 'track', src, start: 0, end: 30, fps: 2, ffmpeg, srcW: 1920, srcH: 1080 });
console.log('  muestras:', tk.samples.length, '· con rostro:', tk.samples.filter(s => s.faces.length).length);
console.log('  ', tk.samples.filter((_, i) => i % 10 === 0).map(s => `t=${s.t} x=${s.faces[0] ? (s.faces[0].x + s.faces[0].w / 2).toFixed(2) : '-'}`).join(' | '));
w.kill();
