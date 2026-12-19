// Usage: node scripts/test-asr.mjs <file.wav> [model] [language]
// Reads a 16-bit PCM WAV, resamples to 16 kHz mono and prints the words found.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transcribe } from '../asr.mjs';

const [file, model = 'rapido', language = 'es'] = process.argv.slice(2);
const buf = readFileSync(file);
let off = 12, fmt, data;
while (off < buf.length) {
  const id = buf.toString('ascii', off, off + 4), size = buf.readUInt32LE(off + 4);
  if (id === 'fmt ') fmt = { ch: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
  if (id === 'data') data = buf.subarray(off + 8, off + 8 + size);
  off += 8 + size + (size % 2);
}
if (!fmt || fmt.bits !== 16) throw new Error('Expected 16-bit PCM WAV');
const frames = data.length / 2 / fmt.ch;
const mono = new Float32Array(frames);
for (let i = 0; i < frames; i++) { let s = 0; for (let c = 0; c < fmt.ch; c++) s += data.readInt16LE((i * fmt.ch + c) * 2); mono[i] = s / fmt.ch / 32768; }
const outLen = Math.floor(frames * 16000 / fmt.rate), audio = new Float32Array(outLen);
for (let i = 0; i < outLen; i++) audio[i] = mono[Math.min(frames - 1, Math.floor(i * fmt.rate / 16000))];

const t0 = Date.now();
let lastFile = '';
const cacheDir = process.env.APPDATA ? join(process.env.APPDATA, 'Tijera', 'models') : undefined;
const res = await transcribe(audio, { model, language, cacheDir, onProgress: p => { if (p.status === 'done' && p.file !== lastFile) { lastFile = p.file; console.log('  descargado', p.file); } } });
console.log(`\n${(audio.length / 16000).toFixed(1)} s de audio en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log('TEXTO:', res.text);
console.log(res.words.map(w => `${w.start.toFixed(2)}-${w.end.toFixed(2)} ${w.w}`).join('\n'));
