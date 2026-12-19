// Dev benchmark: node scripts/bench-asr.mjs <wav16k> <model> <device> <dtype>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline, env } from '@huggingface/transformers';
const [file, model, device, dtype] = process.argv.slice(2);
env.cacheDir = join(process.env.APPDATA, 'Tijera', 'models');
const buf = readFileSync(file), data = buf.subarray(44);
const audio = new Float32Array(data.length / 2);
for (let i = 0; i < audio.length; i++) audio[i] = data.readInt16LE(i * 2) / 32768;
let t0 = Date.now();
const pipe = await pipeline('automatic-speech-recognition', model, { device, dtype: dtype.includes(',') ? { encoder_model: dtype.split(',')[0], decoder_model_merged: dtype.split(',')[1] } : dtype });
const tl = Date.now() - t0; t0 = Date.now();
const out = await pipe(audio, { language: 'es', task: 'transcribe', return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5 });
console.log(`${model} ${device} ${dtype}: carga ${tl} ms, ${(audio.length / 16000).toFixed(0)} s de audio en ${((Date.now() - t0) / 1000).toFixed(1)} s, ${out.chunks.length} palabras`);
