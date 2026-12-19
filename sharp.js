// Sharp, the editing assistant: one model turn per call. The page runs the conversation and the
// editor tools; this process holds the API key and talks to the provider.
// Claude goes through the official SDK (streamed); OpenRouter and other OpenAI-compatible services
// through /chat/completions with the messages translated both ways.
// The conversation is append-only (thinking blocks stay bound to their history), so the page keeps
// the exact content blocks returned here and sends them back unchanged.
const { ipcMain } = require('electron');
const Anthropic = require('@anthropic-ai/sdk').default || require('@anthropic-ai/sdk');
const ai = require('./ai.js');

const running = new Map(); // request id -> AbortController

class SharpError extends Error {}
function anthropicError(e, model) {
  if (e instanceof Anthropic.APIUserAbortError) return new SharpError('cancelled');
  if (e instanceof Anthropic.AuthenticationError) return new SharpError('La clave API de Anthropic no es válida. Revísala en Ajustes de IA.');
  if (e instanceof Anthropic.PermissionDeniedError) return new SharpError('Tu clave API no tiene permiso para usar ese modelo.');
  if (e instanceof Anthropic.NotFoundError) return new SharpError(`El modelo «${model}» no existe. Cámbialo en Ajustes de IA.`);
  if (e instanceof Anthropic.RateLimitError) return new SharpError('Límite de uso de la API alcanzado. Espera un momento y vuelve a intentarlo.');
  if (e instanceof Anthropic.BadRequestError) return new SharpError('La API rechazó la solicitud: ' + e.message);
  if (e instanceof Anthropic.APIConnectionError) return new SharpError('No hay conexión con la API de Anthropic.');
  if (e instanceof Anthropic.APIError) return new SharpError(`Error de la API de Anthropic (${e.status}). Inténtalo de nuevo.`);
  return new SharpError(String(e && e.message || e));
}
const stripThinking = messages => messages.map(m => Array.isArray(m.content) && m.role === 'assistant'
  ? { ...m, content: m.content.filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking') } : m);

async function anthropicTurn(s, key, req, onText, signal) {
  // TIJERA_ANTHROPIC_BASE_URL: dev-only, points the end-to-end check at a local mock of the API.
  const client = new Anthropic({ apiKey: key, maxRetries: 2, timeout: 10 * 60_000, ...(process.env.TIJERA_ANTHROPIC_BASE_URL ? { baseURL: process.env.TIJERA_ANTHROPIC_BASE_URL } : {}) });
  // The system prompt and tools never change within a conversation; caching covers them and the history.
  const params = { model: s.model, max_tokens: 32000, system: req.system, tools: req.tools, cache_control: { type: 'ephemeral' } };
  const run = async messages => {
    const stream = client.messages.stream({ ...params, messages }, { signal });
    stream.on('text', onText);
    return stream.finalMessage();
  };
  try {
    return { message: await run(req.messages) };
  } catch (e) {
    // Thinking blocks no longer match their history (e.g. an older saved conversation): drop them once.
    if (e instanceof Anthropic.BadRequestError && /signature/i.test(e.message) && /thinking/i.test(e.message)) {
      try { return { message: await run(stripThinking(req.messages)), strippedThinking: true }; }
      catch (e2) { throw anthropicError(e2, s.model); }
    }
    throw anthropicError(e, s.model);
  }
}

/* ---------- OpenAI-compatible (OpenRouter, …) ---------- */
// Anthropic-style history -> chat/completions messages. Images returned by tools go in a user
// message right after the tool messages, since tool messages carry text only.
function toOpenAI(system, messages) {
  const out = [{ role: 'system', content: system.map(b => b.text).join('\n\n') }];
  const img = b => ({ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
  for (const m of messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    if (m.role === 'assistant') {
      const text = m.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
      const calls = m.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    const parts = [];
    for (const b of m.content) {
      if (b.type === 'tool_result') {
        const inner = Array.isArray(b.content) ? b.content : [{ type: 'text', text: String(b.content || '') }];
        out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: inner.filter(x => x.type === 'text').map(x => x.text).join('\n') || 'ok' });
        inner.filter(x => x.type === 'image').forEach(x => parts.push(img(x)));
      } else if (b.type === 'text') parts.push({ type: 'text', text: b.text });
      else if (b.type === 'image') parts.push(img(b));
    }
    if (parts.length) out.push({ role: 'user', content: parts });
  }
  return out;
}
async function openaiTurn(s, key, req, onText, signal) {
  const tools = req.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  let res;
  try {
    res = await fetch(s.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'X-Title': 'Tijera', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: s.model, max_tokens: 16000, tools, messages: toOpenAI(req.system, req.messages) }),
    });
  } catch (e) {
    if (signal.aborted) throw new SharpError('cancelled');
    throw new SharpError(`No hay conexión con ${s.baseUrl}.`);
  }
  if (res.status === 401 || res.status === 403) throw new SharpError('La clave API no es válida para ese servicio.');
  if (res.status === 404) throw new SharpError(`El servicio no encontró el modelo «${s.model}» o la URL no es correcta.`);
  if (res.status === 429) throw new SharpError('Límite de uso de la API alcanzado. Espera un momento.');
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const msg = data.error && (data.error.message || data.error);
    throw new SharpError(`El servicio respondió con un error (${res.status})${msg ? ': ' + msg : ''}. Si el modelo no admite herramientas, elige otro.`);
  }
  const choice = data.choices && data.choices[0], msg = (choice && choice.message) || {};
  const content = [];
  if (msg.content) { content.push({ type: 'text', text: msg.content }); onText(msg.content); }
  for (const c of msg.tool_calls || []) {
    let input;
    try { input = JSON.parse(c.function.arguments || '{}'); } catch { input = { __invalid_json: String(c.function.arguments) }; }
    content.push({ type: 'tool_use', id: c.id, name: c.function.name, input });
  }
  const stop = { tool_calls: 'tool_use', length: 'max_tokens', stop: 'end_turn' }[choice && choice.finish_reason] || (content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn');
  return { message: { content, stop_reason: stop, usage: data.usage || null } };
}

function register() {
  ipcMain.handle('sharp:turn', async (e, id, req) => {
    const s = ai.load(), key = ai.apiKey(s), ctrl = new AbortController();
    if (s.provider === 'none') return { error: 'Sharp necesita un modelo de IA. Elige Claude u OpenRouter en Ajustes de IA.' };
    if ((s.provider === 'anthropic' || s.provider === 'openrouter') && !key) return { error: `Añade tu clave API de ${s.provider === 'anthropic' ? 'Anthropic' : 'OpenRouter'} en Ajustes de IA.` };
    if (!s.model) return { error: 'Escribe el nombre del modelo en Ajustes de IA.' };
    running.set(id, ctrl);
    const onText = text => { if (!e.sender.isDestroyed()) e.sender.send('sharp:delta', { id, text }); };
    try {
      const r = await (s.provider === 'anthropic' ? anthropicTurn : openaiTurn)(s, key, req, onText, ctrl.signal);
      return { content: r.message.content, stop_reason: r.message.stop_reason, usage: r.message.usage, strippedThinking: !!r.strippedThinking, model: s.model, provider: s.provider };
    } catch (err) {
      return { error: String(err.message || err) };
    } finally { running.delete(id); }
  });
  ipcMain.handle('sharp:cancel', (_e, id) => { const c = running.get(id); if (c) c.abort(); });
}

module.exports = { register, toOpenAI, stripThinking };
