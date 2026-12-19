// AI titles for "Dividir en clips", behind a provider-agnostic interface:
//   generateTitle({ transcript, language, maxChars, tone, instruction }) -> string
// Providers: Anthropic (Claude, official SDK), any OpenAI-compatible endpoint, or none (local
// heuristic). The API key is encrypted with the OS keychain (safeStorage) and never sent to the page.
const { app, ipcMain, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const Anthropic = require('@anthropic-ai/sdk').default || require('@anthropic-ai/sdk');

const DEFAULTS = {
  anthropic: { model: 'claude-opus-5-5', baseUrl: '' },
  openai: { model: '', baseUrl: 'https://api.openai.com/v1' },
  openrouter: { model: '', baseUrl: 'https://openrouter.ai/api/v1' },
  none: { model: '', baseUrl: '' },
};
const { buildPrompt, cleanTitle, localTitle } = require('./lib/titles.js');
// Models that accept server-side refusal fallbacks ("default" routing).
const FALLBACK_MODELS = /^claude-(opus-5|opus-5-5|fable-5-1|sonnet-5-5)$/;
const EFFORT_MODELS = /^claude-(opus-|sonnet-5|haiku-5|fable-|mythos-)/;

const file = () => path.join(app.getPath('userData'), 'ai-settings.json');
function load() {
  try { return { keys: {}, ...JSON.parse(fs.readFileSync(file(), 'utf8')) }; } catch { return { provider: 'anthropic', ...DEFAULTS.anthropic, keys: {} }; }
}
function save(s) { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(s)); }
function apiKey(s) {
  const enc = s.keys[s.provider];
  if (!enc) return null;
  try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; }
}
const publicView = s => ({ provider: s.provider, model: s.model, baseUrl: s.baseUrl, hasKey: !!s.keys[s.provider], encrypted: safeStorage.isEncryptionAvailable() });

class TitleError extends Error {
  constructor(message, retryable) { super(message); this.retryable = !!retryable; }
}

async function anthropicTitle(s, key, req) {
  const client = new Anthropic({ apiKey: key, maxRetries: 2, timeout: 90_000 });
  const { system, user } = buildPrompt(req);
  const params = { model: s.model, max_tokens: 2000, system, messages: [{ role: 'user', content: user }] };
  if (EFFORT_MODELS.test(s.model)) params.output_config = { effort: 'low' }; // a title is a small task
  try {
    const res = FALLBACK_MODELS.test(s.model)
      ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await client.messages.create(params);
    if (res.stop_reason === 'refusal') throw new TitleError('El modelo no quiso titular este clip. Escribe el título a mano o cambia la indicación.');
    return res.content.filter(b => b.type === 'text').map(b => b.text).join('');
  } catch (e) {
    if (e instanceof TitleError) throw e;
    if (e instanceof Anthropic.AuthenticationError) throw new TitleError('La clave API de Anthropic no es válida. Revísala en Ajustes de IA.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new TitleError('Tu clave API no tiene permiso para usar ese modelo.');
    if (e instanceof Anthropic.NotFoundError) throw new TitleError(`El modelo «${s.model}» no existe. Cámbialo en Ajustes de IA.`);
    if (e instanceof Anthropic.RateLimitError) throw new TitleError('Límite de uso de la API alcanzado. Espera un momento y vuelve a intentarlo.', true);
    if (e instanceof Anthropic.BadRequestError) throw new TitleError('La API rechazó la solicitud: ' + e.message);
    if (e instanceof Anthropic.APIConnectionError) throw new TitleError('No hay conexión con la API de Anthropic.', true);
    if (e instanceof Anthropic.APIError) throw new TitleError(`Error de la API de Anthropic (${e.status}).`, (e.status || 0) >= 500);
    throw new TitleError(String(e.message || e), true);
  }
}

async function openaiTitle(s, key, req) {
  const { system, user } = buildPrompt(req);
  let res;
  try {
    res = await fetch(s.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: s.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
      signal: AbortSignal.timeout(90_000),
    });
  } catch (e) { throw new TitleError(`No hay conexión con ${s.baseUrl}.`, true); }
  if (res.status === 401 || res.status === 403) throw new TitleError('La clave API no es válida para ese servicio.');
  if (res.status === 404) throw new TitleError(`El servicio no encontró el modelo «${s.model}» o la URL no es correcta.`);
  if (res.status === 429) throw new TitleError('Límite de uso de la API alcanzado. Espera un momento.', true);
  if (!res.ok) throw new TitleError(`El servicio respondió con un error (${res.status}).`, res.status >= 500);
  const data = await res.json();
  return data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : '';
}

async function generateTitle(req) {
  const s = load();
  req = { maxChars: 60, ...req };
  if (!String(req.transcript || '').trim()) return { title: 'Clip sin voz', source: 'local' };
  if (s.provider === 'none') return { title: localTitle(req), source: 'local' };
  const key = apiKey(s);
  if (s.provider === 'anthropic' && !key) throw new TitleError('Añade tu clave API de Anthropic en Ajustes de IA, o elige «Sin IA».');
  if (s.provider === 'openrouter' && !key) throw new TitleError('Añade tu clave API de OpenRouter en Ajustes de IA.');
  if ((s.provider === 'openai' || s.provider === 'openrouter') && !s.model) throw new TitleError('Escribe el nombre del modelo en Ajustes de IA.');
  const call = s.provider === 'anthropic' ? anthropicTitle : openaiTitle;
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const title = cleanTitle(await call(s, key, req), req.maxChars);
      if (!title) throw new TitleError('El modelo devolvió un título vacío.', true);
      return { title, source: s.provider };
    } catch (e) {
      lastErr = e;
      if (!e.retryable) break;
      await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function register() {
  ipcMain.handle('ai:getSettings', () => publicView(load()));
  ipcMain.handle('ai:setSettings', (_e, { provider, model, baseUrl, apiKey: newKey }) => {
    const s = load();
    if (provider && DEFAULTS[provider]) {
      if (provider !== s.provider) Object.assign(s, { provider, ...DEFAULTS[provider] });
      if (model != null) s.model = String(model).trim() || DEFAULTS[provider].model;
      if (baseUrl != null) s.baseUrl = String(baseUrl).trim() || DEFAULTS[provider].baseUrl;
    }
    if (newKey === '') delete s.keys[s.provider];
    else if (typeof newKey === 'string') {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows no permite cifrar la clave en este equipo.');
      s.keys[s.provider] = safeStorage.encryptString(newKey.trim()).toString('base64');
    }
    save(s);
    return publicView(s);
  });
  ipcMain.handle('ai:title', async (_e, req) => {
    try { return await generateTitle(req); }
    catch (e) { return { error: String(e.message || e) }; }
  });
  ipcMain.handle('ai:test', async () => {
    try {
      const r = await generateTitle({ transcript: 'Hoy vamos a ver qué es un prompt y por qué la forma de pedir las cosas a un modelo cambia tanto el resultado.', language: 'es', maxChars: 50 });
      return { ok: true, title: r.title, source: r.source };
    } catch (e) { return { ok: false, error: String(e.message || e) }; }
  });
}

module.exports = { register, load, apiKey, TitleError, generateTitle, cleanTitle, localTitle, buildPrompt };
