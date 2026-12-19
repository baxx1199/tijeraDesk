// Sharp: the editing assistant's chat panel. Runs the conversation loop (one model turn per call to
// the main process, which holds the API key), executes the read-only tools here, and turns
// proponer_cambios into a live preview that the user approves or rejects. Nothing Sharp proposes
// stays in the project without approval; an approved proposal is one undo step.
(() => {
'use strict';
const $ = s => document.querySelector(s);
const desktop = window.tijera || null;
const E = window.TijeraEditor, O = window.TijeraSharpOps;
if (!desktop || !desktop.sharp || !E || !O) return;

const SYSTEM = [{ type: 'text', text: O.SYSTEM }];
const MAX_TURNS = 24;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cleanErr = err => String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const secs = v => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',') + ' s';

let busy = false, reqId = null, stopRequested = false, pending = null, live = null, settings = null;
const SH = () => {
  const S = E.S;
  if (!S.sharp) S.sharp = { brief: {}, api: [], log: [], transcripts: {} };
  return S.sharp;
};

/* ---------- Panel ---------- */
const panel = document.createElement('aside');
panel.className = 'panel sharp'; panel.id = 'sharp'; panel.hidden = true;
panel.innerHTML = `<div class="sh-head"><div><h2>✦ Sharp</h2><span id="sh-model" class="sh-model"></span></div>
  <div class="sh-head-actions"><button type="button" class="btn ghost small-btn" id="sh-new" title="Empezar una conversación nueva (se conserva el contexto del video)">Nueva</button>
  <button type="button" class="btn ghost small-btn" id="sh-settings">Ajustes de IA</button>
  <button type="button" class="btn ghost small-btn" id="sh-close" aria-label="Cerrar Sharp">✕</button></div></div>
  <div class="sh-log" id="sh-log" aria-live="polite"></div>
  <form class="sh-compose" id="sh-form"><textarea id="sh-input" rows="2" placeholder="Pídele a Sharp un cambio, o cuéntale de qué trata tu video…"></textarea>
  <div class="sh-compose-row"><span class="hint" id="sh-hint">Enter para enviar · Mayús+Enter para otra línea</span><button type="submit" class="btn primary" id="sh-send">Enviar</button></div></form>`;
document.querySelector('#editor .work').appendChild(panel);
const banner = document.createElement('div');
banner.className = 'sh-banner'; banner.id = 'sh-banner'; banner.hidden = true;
banner.innerHTML = `<span>✦ Vista previa de la propuesta de Sharp</span><button type="button" class="btn small-btn primary" data-sh="approve">Aprobar</button><button type="button" class="btn small-btn" data-sh="reject">Rechazar</button>`;
$('#stage').appendChild(banner);
const btn = document.createElement('button');
btn.type = 'button'; btn.id = 'btn-sharp'; btn.className = 'btn ghost sharp-btn'; btn.textContent = '✦ Sharp';
btn.title = 'Asistente de edición con IA';
$('#editor .top-actions').prepend(btn);

function toggle(open = panel.hidden) {
  panel.hidden = !open;
  document.querySelector('#editor .work').classList.toggle('sharp-open', open);
  btn.classList.toggle('on', open);
  if (open) { refreshModel(); render(); $('#sh-input').focus(); }
  window.dispatchEvent(new Event('resize'));
}
async function refreshModel() {
  try { settings = await desktop.ai.getSettings(); } catch (e) { settings = null; }
  const s = settings, label = !s ? '' : s.provider === 'none' ? 'Sin modelo: elige uno en Ajustes de IA'
    : `${s.provider === 'anthropic' ? 'Claude' : s.provider === 'openrouter' ? 'OpenRouter' : 'Compatible con OpenAI'} · ${s.model || 'sin modelo'}${s.hasKey || s.provider === 'openai' ? '' : ' · falta la clave'}`;
  $('#sh-model').textContent = label;
}

/* ---------- Rendering the conversation ---------- */
// A small, safe subset of Markdown: **bold**, `code`, lists and paragraphs.
function md(text) {
  const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const out = [];
  let list = null;
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (m) { if (!list) { list = []; out.push(list); } list.push(inline(m[1])); continue; }
    list = null;
    if (line.trim()) out.push('<p>' + inline(line) + '</p>');
  }
  return out.map(x => Array.isArray(x) ? '<ul>' + x.map(li => `<li>${li}</li>`).join('') + '</ul>' : x).join('');
}
const STARTERS = ['Haz un short vertical con lo mejor de este video', 'Quita los silencios y las repeticiones', 'Añade textos que refuercen lo que digo', 'Pon mi logo con una animación al inicio'];
function render() {
  if (panel.hidden) return;
  const log = SH().log, box = $('#sh-log');
  let html = '';
  if (!log.length) {
    html += `<div class="sh-msg sharp"><p>Hola, soy <b>Sharp</b>. Puedo cortar, ordenar, animar, poner textos, transiciones y música en este video. Te muestro cada cambio en la vista previa y tú decides si se queda.</p>
      <p>Para ediciones grandes te preguntaré de qué trata el video, si tienes guion y para quién es.</p></div>
      <div class="sh-starters">${STARTERS.map(s => `<button type="button" class="sh-chip" data-starter="${esc(s)}">${esc(s)}</button>`).join('')}</div>`;
  }
  for (const m of log) {
    if (m.who === 'user') html += `<div class="sh-msg user">${md(m.text)}</div>`;
    else if (m.who === 'sharp') html += `<div class="sh-msg sharp">${md(m.text)}</div>`;
    else if (m.who === 'note') html += `<div class="sh-note">${esc(m.text)}</div>`;
    else if (m.who === 'error') html += `<div class="sh-note err">${esc(m.text)}</div>`;
    else if (m.who === 'proposal') {
      const st = m.status;
      html += `<div class="sh-prop ${st}"><div class="sh-prop-head"><b>Propuesta</b><span>${st === 'pending' ? 'en la vista previa' : st === 'approved' ? 'aprobada' : 'rechazada'}</span></div>
        <p>${esc(m.text)}</p><ol>${m.items.map(i => `<li>${esc(i)}</li>`).join('')}</ol>
        ${st === 'pending' ? `<p class="hint">Revisa el resultado en el reproductor. Si rechazas, todo vuelve a como estaba; también puedes escribir qué cambiar.</p>
        <div class="row"><button type="button" class="btn primary" data-sh="approve">Aprobar</button><button type="button" class="btn" data-sh="reject">Rechazar</button></div>` : ''}</div>`;
    }
  }
  if (live !== null) html += `<div class="sh-msg sharp live">${live ? md(live) : '<p class="sh-typing"><i></i><i></i><i></i></p>'}</div>`;
  box.innerHTML = html;
  box.scrollTop = box.scrollHeight;
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
  $('#sh-send').textContent = busy && !pending ? 'Detener' : 'Enviar';
  $('#sh-send').classList.toggle('primary', !(busy && !pending));
  $('#sh-hint').textContent = pending ? 'Escribe qué cambiar para rechazar con un comentario' : 'Enter para enviar · Mayús+Enter para otra línea';
  banner.hidden = !pending;
}
const note = (text, who = 'note') => { SH().log.push({ who, text }); render(); };
desktop.sharp.onDelta(d => { if (d.id === reqId && live !== null) { live += d.text; render(); } });

/* ---------- Tools ---------- */
const assetInfo = id => { const a = id && E.assets.get(id); return a && a.kind !== 'gen' ? { id: a.id, kind: a.kind, name: a.name, duration: a.duration || 0 } : null; };
const stateOf = () => { const S = E.S; return { aspect: S.aspect, clips: S.clips, overlays: S.overlays, texts: S.texts, captions: S.captions, audio: S.audio }; };
const opsCtx = () => ({
  asset: assetInfo, nid: E.nid, visualBase: a => E.visualBase(E.assets.get(a.id)),
  timelineWords: st => O.timelineWords(st, SH().transcripts), groupWords: (w, n) => E.groupWords(w, n),
});
const image = (data, media = 'image/jpeg') => ({ type: 'image', source: { type: 'base64', media_type: media, data } });
function libraryImage(a) {
  if (a.kind === 'image' && a.img && a.img.naturalWidth) {
    const k = Math.min(1, 512 / Math.max(a.img.naturalWidth, a.img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(a.img.naturalWidth * k)); c.height = Math.max(1, Math.round(a.img.naturalHeight * k));
    const g = c.getContext('2d'); g.fillStyle = '#808080'; g.fillRect(0, 0, c.width, c.height); g.drawImage(a.img, 0, 0, c.width, c.height);
    return image(c.toDataURL('image/jpeg', 0.8).split(',')[1]);
  }
  const m = a.thumb && String(a.thumb).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  return m ? image(m[2], m[1]) : null;
}

const TOOL_NOTES = {
  ver_proyecto: 'Revisando el proyecto', ver_biblioteca: 'Revisando la biblioteca', ver_transcripcion: 'Leyendo la transcripción',
  guardar_contexto: 'Contexto del video guardado',
};
async function runTool(u) {
  const inp = u.input || {}, res = (content, isError) => ({ type: 'tool_result', tool_use_id: u.id, content, ...(isError ? { is_error: true } : {}) });
  if (inp.__invalid_json) return res('Los argumentos no eran JSON válido. Vuelve a llamar a la herramienta.', true);
  if (stopRequested) return res('El usuario detuvo a Sharp.', true);
  try {
    switch (u.name) {
      case 'ver_proyecto':
        note(TOOL_NOTES[u.name]);
        return res(JSON.stringify(O.summary(stateOf(), assetInfo, SH().brief)));
      case 'ver_biblioteca': {
        note(TOOL_NOTES[u.name]);
        const items = [...E.assets.values()].filter(a => a.kind !== 'gen').map(a => ({ id: a.id, nombre: a.name, tipo: a.kind,
          duracion: a.duration ? Math.round(a.duration * 100) / 100 : undefined, ancho: a.w, alto: a.h, transcrito: SH().transcripts[a.id] ? 'sí' : undefined }));
        return res(items.length ? JSON.stringify(items) : 'La biblioteca está vacía.');
      }
      case 'ver_archivo': {
        const a = E.assets.get(inp.archivo);
        if (!a || a.kind === 'gen') return res(`No existe el archivo "${inp.archivo}".`, true);
        note(`Mirando «${a.name}»`);
        const img = libraryImage(a);
        return res(img ? [{ type: 'text', text: `«${a.name}» (${a.kind}${a.w ? `, ${a.w}×${a.h}` : ''})` }, img] : `«${a.name}» es ${a.kind}; no hay miniatura.`);
      }
      case 'transcribir': {
        const a = E.assets.get(inp.archivo);
        if (!a || (a.kind !== 'video' && a.kind !== 'audio')) return res(`"${inp.archivo}" no es un video o audio de la biblioteca.`, true);
        let tr = SH().transcripts[a.id];
        if (!tr) {
          note(`Transcribiendo «${a.name}» en tu equipo… puede tardar unos minutos`);
          const pcm = await E.pcm16k(a.url);
          if (!pcm) return res(`No pude leer el audio de «${a.name}».`, true);
          const r = await desktop.transcribe(pcm, { model: ($('#sub-model') || {}).value || 'preciso', language: ($('#sub-lang') || {}).value || 'auto' });
          tr = SH().transcripts[a.id] = { words: r.words.map(w => ({ w: w.w, start: w.start, end: w.end })), language: r.language || null };
          note(`Transcripción lista: ${tr.words.length} palabras`);
        }
        if (!tr.words.length) return res(`«${a.name}» no tiene voz reconocible.`);
        const lines = O.sentences(tr.words);
        let text = `Transcripción de «${a.name}» (tiempos del archivo original, ${tr.words.length} palabras):\n` + lines.join('\n');
        if (text.length > 60000) text = text.slice(0, 60000) + '\n[…recortado; usa ver_transcripcion con desde/hasta para ver el resto]';
        return res(text);
      }
      case 'ver_transcripcion': {
        note(TOOL_NOTES[u.name]);
        const st = stateOf(), words = O.timelineWords(st, SH().transcripts);
        const used = [...new Set([...st.clips, ...st.overlays].map(c => c.assetId))].map(id => E.assets.get(id)).filter(a => a && a.kind === 'video');
        const missing = used.filter(a => !SH().transcripts[a.id]).map(a => `«${a.name}» (${a.id})`);
        const lines = O.sentences(words, inp.desde ?? -Infinity, inp.hasta ?? Infinity);
        return res((lines.length ? 'Tiempos de la línea de tiempo:\n' + lines.join('\n') : 'No hay voz transcrita en ese tramo.') + (missing.length ? `\nSin transcribir todavía: ${missing.join(', ')}. Usa transcribir.` : ''));
      }
      case 'ver_fotogramas': {
        const total = E.totalDur(), times = (Array.isArray(inp.tiempos) ? inp.tiempos : []).filter(t => typeof t === 'number').slice(0, 6);
        if (!times.length) return res('Indica al menos un tiempo.', true);
        if (total <= 0) return res('La línea de tiempo está vacía.', true);
        note(`Mirando ${times.length === 1 ? 'un fotograma' : times.length + ' fotogramas'}`);
        const savedT = E.S.t, out = [];
        for (const t of times) {
          const tt = Math.min(Math.max(0, t), Math.max(0, total - 0.05));
          out.push({ type: 'text', text: `Fotograma en ${Math.round(tt * 100) / 100} s:` }, image(await E.frameAt(tt)));
        }
        E.seek(savedT);
        return res(out);
      }
      case 'guardar_contexto': {
        const b = SH().brief;
        for (const k of ['descripcion', 'guion', 'publico', 'formato', 'duracion_objetivo', 'tono', 'notas']) if (typeof inp[k] === 'string' && inp[k].trim()) b[k] = inp[k].trim();
        note(TOOL_NOTES[u.name]);
        return res('Contexto guardado: ' + JSON.stringify(b));
      }
      case 'proponer_cambios': return res(await propose(inp));
      default: return res(`La herramienta "${u.name}" no existe.`, true);
    }
  } catch (err) {
    return res('Error: ' + cleanErr(err), true);
  }
}

// Applies the proposal to the editor as a preview and waits for the user's decision.
async function propose(inp) {
  const ops = Array.isArray(inp.operaciones) ? inp.operaciones : [];
  if (!ops.length) return 'La propuesta no tiene operaciones.';
  const before = E.snapshot(), cur = stateOf();
  let next;
  try { next = O.apply(cur, ops, opsCtx()); }
  catch (err) {
    if (err instanceof O.OpError) return `No se aplicó nada. La operación ${err.index + 1} (${err.op}) es inválida: ${err.message} Corrige y vuelve a proponer.`;
    throw err;
  }
  const tooLong = O.checkLength(cur, next);
  if (tooLong) return 'No se aplicó nada. ' + tooLong;
  const entry = { who: 'proposal', text: String(inp.resumen || 'Cambios propuestos'), items: ops.map(o => O.describe(o, cur, assetInfo)), status: 'pending' };
  SH().log.push(entry);
  E.applyState(next);
  const first = ops.map(o => o.inicio ?? o.tiempo).filter(v => typeof v === 'number').sort((a, b) => a - b)[0];
  E.seek(first != null ? Math.max(0, first - 0.5) : 0);
  const decision = await new Promise(resolve => { pending = { resolve, before, entry }; render(); });
  pending = null;
  entry.status = decision.ok ? 'approved' : 'rejected';
  if (decision.ok) { E.pushUndoSnapshot(before); E.toast('Cambios de Sharp aplicados · Ctrl+Z para deshacerlos'); }
  else E.restore(before);
  render();
  if (decision.ok) return 'El usuario aprobó la propuesta: los cambios ya están aplicados en el proyecto.';
  return 'El usuario rechazó la propuesta y el proyecto volvió a como estaba.' + (decision.comment ? ` Su comentario: «${decision.comment}»` : ' No dejó comentario.');
}
function decide(ok, comment) { if (pending) pending.resolve({ ok, comment: comment || '' }); }

/* ---------- Conversation loop ---------- */
// Every tool_use must be answered before a new user message: close any left open (cancel, error).
function openToolUses() {
  const api = SH().api, last = api[api.length - 1];
  if (!last || last.role !== 'assistant' || !Array.isArray(last.content)) return [];
  return last.content.filter(b => b.type === 'tool_use').map(b => ({ type: 'tool_result', tool_use_id: b.id, content: 'Interrumpido por el usuario.', is_error: true }));
}
async function send(text) {
  text = text.trim();
  if (!text) return;
  if (pending) { SH().log.push({ who: 'user', text }); decide(false, text); return; }
  if (busy) return;
  SH().log.push({ who: 'user', text });
  const api = SH().api, last = api[api.length - 1];
  // After a cancelled turn the last message is still ours: add to it rather than send two in a row.
  if (last && last.role === 'user') last.content = [...(typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content), { type: 'text', text }];
  else api.push({ role: 'user', content: [...openToolUses(), { type: 'text', text }] });
  await loop();
}
async function loop() {
  busy = true; stopRequested = false;
  try {
    for (let turn = 0; turn < MAX_TURNS && !stopRequested; turn++) {
      reqId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      live = ''; render();
      const r = await desktop.sharp.turn(reqId, { system: SYSTEM, tools: O.TOOLS, messages: SH().api });
      live = null;
      if (r.error) { if (r.error !== 'cancelled') note(r.error, 'error'); break; }
      if (r.strippedThinking) SH().api = SH().api.map(m => m.role === 'assistant' && Array.isArray(m.content) ? { ...m, content: m.content.filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking') } : m);
      SH().api.push({ role: 'assistant', content: r.content });
      const said = r.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      if (said) SH().log.push({ who: 'sharp', text: said });
      render();
      if (r.stop_reason === 'refusal') { note('El modelo no quiso continuar con este pedido. Prueba a pedirlo de otra forma.', 'error'); break; }
      const uses = r.content.filter(b => b.type === 'tool_use');
      if (!uses.length) break;
      const results = [];
      if (r.stop_reason === 'max_tokens') {
        for (const u of uses) results.push({ type: 'tool_result', tool_use_id: u.id, content: 'La respuesta se cortó por longitud. Haz una propuesta más pequeña.', is_error: true });
      } else for (const u of uses) results.push(await runTool(u));
      SH().api.push({ role: 'user', content: results });
    }
  } catch (err) {
    live = null; note('Sharp tuvo un problema: ' + cleanErr(err), 'error');
  } finally {
    busy = false; live = null; reqId = null; render();
  }
}
function stop() {
  stopRequested = true;
  if (pending) decide(false, '');
  if (reqId) desktop.sharp.cancel(reqId);
}

/* ---------- Wiring ---------- */
btn.addEventListener('click', () => toggle());
$('#sh-close').addEventListener('click', () => toggle(false));
$('#sh-settings').addEventListener('click', async () => { await window.TijeraClips.openAISettings(); });
$('#cj-modal').addEventListener('click', () => setTimeout(refreshModel, 300));
$('#sh-new').addEventListener('click', () => {
  if (busy) return E.toast('Espera a que Sharp termine o detenlo');
  const sh = SH();
  sh.api = []; sh.log = [];
  render();
});
$('#sh-form').addEventListener('submit', e => {
  e.preventDefault();
  if (busy && !pending) return stop();
  const t = $('#sh-input').value;
  $('#sh-input').value = '';
  send(t);
});
$('#sh-input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#sh-form').requestSubmit(); }
});
const onDecision = e => {
  const b = e.target.closest('[data-sh]');
  if (b) decide(b.dataset.sh === 'approve');
};
panel.addEventListener('click', e => {
  const s = e.target.closest('[data-starter]');
  if (s) { send(s.dataset.starter); return; }
  onDecision(e);
});
banner.addEventListener('click', onDecision);

window.TijeraSharp = {
  open: () => toggle(true),
  projectOpened() { pending = null; busy = false; live = null; render(); },
  // Leaving the project: a proposal still waiting is rejected so only approved changes are saved.
  async projectClosing() { if (busy || pending) { stop(); await new Promise(r => setTimeout(r, 60)); } },
  // While a proposal is previewed, saving keeps the project as it was before it.
  pendingSnapshot: () => pending ? pending.before : null,
};
})();
