// Local speech recognition with Whisper (transformers.js + onnxruntime-node).
// Input: mono Float32Array at 16 kHz. Output: words with timeline timestamps.
import { pipeline, env } from '@huggingface/transformers';

export const MODELS = {
  rapido: 'onnx-community/whisper-base_timestamped',
  preciso: 'onnx-community/whisper-small_timestamped',
  maximo: 'onnx-community/whisper-large-v3-turbo_timestamped',
};

let loaded = { id: null, pipe: null };

export async function transcribe(audio, { model = 'rapido', language = 'auto', cacheDir, onProgress } = {}) {
  if (cacheDir) env.cacheDir = cacheDir;
  const id = MODELS[model] || MODELS.rapido;
  if (loaded.id !== id) {
    if (loaded.pipe) await loaded.pipe.dispose?.();
    loaded = { id: null, pipe: null };
    const pipe = await pipeline('automatic-speech-recognition', id, {
      dtype: 'q8',
      device: 'cpu',
      progress_callback: p => onProgress?.({ stage: 'download', ...p }),
    });
    loaded = { id, pipe };
  }
  onProgress?.({ stage: 'transcribe' });
  const out = await loaded.pipe(audio, {
    language: language === 'auto' ? null : language,
    task: 'transcribe',
    return_timestamps: 'word',
    chunk_length_s: 30,
    stride_length_s: 5,
  });
  const words = (out.chunks || [])
    .map(c => ({ w: String(c.text).trim(), start: c.timestamp?.[0] ?? 0, end: c.timestamp?.[1] ?? c.timestamp?.[0] ?? 0 }))
    .filter(x => x.w);
  return { text: String(out.text || '').trim(), words };
}
