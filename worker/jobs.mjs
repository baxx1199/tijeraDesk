// Background worker (Electron utilityProcess) for long jobs: transcribing long sources and
// detecting faces. It never loads a whole video: audio is read in pieces and frames are streamed.
// Cancelling a job = the main process kills this worker.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SR = 16000;
const PIECE = 600;   // seconds of audio per transcription piece
const OVERLAP = 4;   // seconds re-read before each piece so words at the seam are not cut

const send = msg => (process.parentPort ? process.parentPort.postMessage(msg) : process.send && process.send(msg));

/* ---------- Audio ---------- */
function readAudio(ffmpeg, src, start, dur) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(start), '-t', String(dur), '-i', src, '-vn', '-ac', '1', '-ar', String(SR), '-f', 'f32le', 'pipe:1'], { windowsHide: true });
    const chunks = [];
    let err = '';
    p.stdout.on('data', c => chunks.push(c));
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => {
      if (code !== 0) return reject(new Error(err.trim().split('\n').pop() || 'No se pudo leer el audio'));
      const buf = Buffer.concat(chunks);
      resolve(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4)));
    });
  });
}

/* ---------- Whisper ---------- */
const MODELS = {
  rapido: 'onnx-community/whisper-base_timestamped',
  preciso: 'onnx-community/whisper-small_timestamped',
  maximo: 'onnx-community/whisper-large-v3-turbo_timestamped',
};
let asr = { id: null, pipe: null };
async function getPipe(model, cacheDir, jobId) {
  const { pipeline, env } = await import('@huggingface/transformers');
  if (cacheDir) env.cacheDir = cacheDir;
  const id = MODELS[model] || MODELS.rapido;
  if (asr.id !== id) {
    const files = {};
    asr = { id, pipe: await pipeline('automatic-speech-recognition', id, {
      dtype: 'q8', device: 'cpu',
      progress_callback: p => {
        if (p.status !== 'progress' || !p.total) return;
        files[p.file] = [p.loaded, p.total];
        const [l, t] = Object.values(files).reduce((s, [a, b]) => [s[0] + a, s[1] + b], [0, 0]);
        send({ id: jobId, type: 'progress', stage: 'download', done: l, total: t });
      },
    }) };
  }
  return asr.pipe;
}

// Whisper predicts the language as the token right after <|startoftranscript|>: one decoder
// step over the first 30 s, restricted to language tokens. Detected once per job and reused.
async function detectLanguage(pipe, audio) {
  const { Tensor } = await import('@huggingface/transformers');
  const tok = pipe.tokenizer;
  const sot = tok.convert_tokens_to_ids('<|startoftranscript|>');
  const langs = tok.all_special_tokens.filter(t => /^<\|[a-z]{2,3}\|>$/.test(t)).map(t => [t, tok.convert_tokens_to_ids(t)]);
  const feats = await pipe.processor(audio.subarray(0, Math.min(audio.length, 30 * SR)));
  const out = await pipe.model({ input_features: feats.input_features, decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(sot)]), [1, 1]) });
  const logits = out.logits.data, V = out.logits.dims[out.logits.dims.length - 1], base = logits.length - V;
  let best = null;
  for (const [tok, idx] of langs) if (!best || logits[base + idx] > best.score) best = { lang: tok.slice(2, -2), score: logits[base + idx] };
  return best ? best.lang : null;
}

const rms = a => { let s = 0; for (let i = 0; i < a.length; i += 8) s += a[i] * a[i]; return Math.sqrt(s / Math.max(1, a.length / 8)); };

async function transcribe(msg) {
  const { id, src, ranges, model, ffmpeg, cacheDir } = msg;
  let language = msg.language === 'auto' ? null : msg.language;
  const pipe = await getPipe(model, cacheDir, id);
  const pieces = [];
  for (const r of ranges) for (let s = r.start; s < r.end - 0.5; s += PIECE) pieces.push({ s, e: Math.min(r.end, s + PIECE), first: s === r.start });
  const total = pieces.reduce((n, p) => n + (p.e - p.s), 0);
  let done = 0, heard = false;
  const words = [];
  for (const p of pieces) {
    const from = p.first ? p.s : p.s - OVERLAP;
    const audio = await readAudio(ffmpeg, src, from, p.e - from);
    if (audio.length && rms(audio) > 0.003) {
      heard = true;
      if (!language) {
        language = await detectLanguage(pipe, audio);
        send({ id, type: 'language', language });
      }
      const out = await pipe(audio, { language, task: 'transcribe', return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5 });
      for (const c of out.chunks || []) {
        const w = String(c.text).trim();
        const start = from + (c.timestamp[0] || 0), end = from + (c.timestamp[1] ?? c.timestamp[0] ?? 0);
        // Keep each word once: the overlap belongs to the previous piece.
        if (!w || start < p.s - (p.first ? 1 : 0) || start >= p.e) continue;
        words.push({ w, start: +start.toFixed(2), end: +Math.max(start, end).toFixed(2) });
      }
    }
    done += p.e - p.s;
    send({ id, type: 'progress', stage: 'transcribe', done, total });
  }
  return { words, language, heard };
}

/* ---------- Faces (UltraFace RFB-320, MIT) ---------- */
let faceSession = null;
async function getFaceSession(modelPath) {
  if (!faceSession) {
    const ort = await import('onnxruntime-node');
    faceSession = { ort, s: await ort.InferenceSession.create(modelPath, { logSeverityLevel: 3 }) };
  }
  return faceSession;
}
const IW = 320, IH = 240;
function iou(a, b) {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[2], b[2]), y2 = Math.min(a[3], b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter || 1);
}
// Boxes in the letterboxed 320x240 input -> faces normalized to the source frame.
function decode(scores, boxes, srcW, srcH, threshold = 0.7) {
  const k = Math.min(IW / srcW, IH / srcH), cw = srcW * k / IW, ch = srcH * k / IH, ox = (1 - cw) / 2, oy = (1 - ch) / 2;
  const cand = [];
  for (let i = 0; i < scores.length / 2; i++) {
    const sc = scores[i * 2 + 1];
    if (sc > threshold) cand.push({ sc, b: [boxes[i * 4], boxes[i * 4 + 1], boxes[i * 4 + 2], boxes[i * 4 + 3]] });
  }
  cand.sort((a, b) => b.sc - a.sc);
  const keep = [];
  for (const c of cand) if (!keep.some(k2 => iou(k2.b, c.b) > 0.3)) keep.push(c);
  return keep.map(({ sc, b }) => {
    const x1 = (b[0] - ox) / cw, y1 = (b[1] - oy) / ch, x2 = (b[2] - ox) / cw, y2 = (b[3] - oy) / ch;
    return { x: +x1.toFixed(4), y: +y1.toFixed(4), w: +(x2 - x1).toFixed(4), h: +(y2 - y1).toFixed(4), score: +sc.toFixed(3) };
  }).filter(f => f.w > 0.01 && f.h > 0.01);
}

async function track(msg) {
  const { id, src, start, end, fps = 2, ffmpeg, srcW, srcH } = msg;
  const { ort, s } = await getFaceSession(path.join(HERE, '..', 'models', 'ultraface-rfb-320.onnx').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep));
  const frameBytes = IW * IH * 3, expected = Math.max(1, Math.round((end - start) * fps));
  const samples = [];
  await new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(start), '-t', String(end - start), '-i', src, '-an',
      '-vf', `fps=${fps},scale=${IW}:${IH}:force_original_aspect_ratio=decrease,pad=${IW}:${IH}:(ow-iw)/2:(oh-ih)/2`,
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
    let buf = Buffer.alloc(0), busy = false, ended = false, n = 0, err = '';
    const input = new Float32Array(3 * IW * IH);
    const pump = async () => {
      if (busy) return;
      busy = true; p.stdout.pause();
      try {
        while (buf.length >= frameBytes) {
          const f = buf.subarray(0, frameBytes);
          for (let i = 0, px = IW * IH; i < px; i++) {
            input[i] = (f[i * 3] - 127) / 128;
            input[px + i] = (f[i * 3 + 1] - 127) / 128;
            input[2 * px + i] = (f[i * 3 + 2] - 127) / 128;
          }
          buf = buf.subarray(frameBytes);
          const r = await s.run({ input: new ort.Tensor('float32', input, [1, 3, IH, IW]) });
          samples.push({ t: +(start + n / fps).toFixed(3), faces: decode(r.scores.data, r.boxes.data, srcW, srcH) });
          n++;
          if (n % 10 === 0) send({ id, type: 'progress', stage: 'track', done: n, total: expected });
        }
      } catch (e) { p.kill(); reject(e); return; }
      busy = false; p.stdout.resume();
      if (ended) resolve();
    };
    p.stdout.on('data', c => { buf = Buffer.concat([buf, c]); pump(); });
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => {
      if (code !== 0 && code !== null) return reject(new Error(err.trim().split('\n').pop() || 'No se pudieron leer los fotogramas'));
      ended = true;
      if (!busy) pump();
    });
  });
  return { samples };
}

const handlers = { transcribe, track };
const onMessage = async msg => {
  const fn = handlers[msg.type];
  if (!fn) return;
  try { send({ id: msg.id, type: 'result', result: await fn(msg) }); }
  catch (e) { send({ id: msg.id, type: 'error', message: String(e && e.message || e) }); }
};
if (process.parentPort) process.parentPort.on('message', e => onMessage(e.data));
else process.on('message', onMessage);
