// Dev-only end-to-end check of Sharp: TIJERA_SMOKE=<out dir> TIJERA_SMOKE_SHARP=<video>;<logo>;<music>.
// A local mock of the Anthropic Messages API (streamed, with tool use) plays a scripted conversation:
// it reads the project, looks at frames, sends an invalid proposal (must come back as an error),
// then a valid one (approved), then a change the user rejects with a comment. Every request is
// recorded to check that the system prompt and tools never change and the history is append-only.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

function mockAnthropic() {
  const requests = [];
  let firstClip = null, overlayId = null, textId = null;
  const sse = (res, blocks, stop) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev('message_start', { message: { id: 'msg_' + requests.length, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } });
    blocks.forEach((b, i) => {
      if (b.type === 'text') {
        ev('content_block_start', { index: i, content_block: { type: 'text', text: '' } });
        for (const piece of b.text.match(/.{1,12}/gs)) ev('content_block_delta', { index: i, delta: { type: 'text_delta', text: piece } });
      } else {
        ev('content_block_start', { index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
        ev('content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
      }
      ev('content_block_stop', { index: i });
    });
    ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 50 } });
    ev('message_stop', {});
    res.end();
  };
  const tool = (name, input) => ({ type: 'tool_use', id: 'toolu_' + name + '_' + requests.length, name, input });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const j = JSON.parse(body);
      requests.push(j);
      const last = j.messages[j.messages.length - 1];
      const results = Array.isArray(last.content) ? last.content.filter(b => b.type === 'tool_result') : [];
      const userText = Array.isArray(last.content) ? last.content.filter(b => b.type === 'text').map(b => b.text).join(' ') : String(last.content);
      const resultText = results.map(r => Array.isArray(r.content) ? r.content.filter(x => x.type === 'text').map(x => x.text).join(' ') : String(r.content)).join(' ');
      const hasTool = name => results.some(r => r.tool_use_id.startsWith('toolu_' + name));
      if (hasTool('ver_proyecto')) {
        const p = JSON.parse(results.find(r => r.tool_use_id.startsWith('toolu_ver_proyecto')).content);
        firstClip = p.pista_video[0].id; overlayId = p.encima[0] && p.encima[0].id; textId = p.textos[0] && p.textos[0].id;
      }
      if (/short/i.test(userText) && !results.length) return sse(res, [{ type: 'text', text: 'Voy a revisar el proyecto y la biblioteca.' }, tool('ver_proyecto', {}), tool('ver_biblioteca', {})], 'tool_use');
      if (hasTool('ver_proyecto') && hasTool('ver_biblioteca') && !textId) return sse(res, [tool('ver_fotogramas', { tiempos: [1, 4] })], 'tool_use');
      if (hasTool('ver_fotogramas')) return sse(res, [tool('proponer_cambios', { resumen: 'prueba inválida', operaciones: [{ op: 'eliminar', id: 'no-existe' }] })], 'tool_use');
      if (hasTool('proponer_cambios') && /No se aplicó nada/.test(resultText)) {
        return sse(res, [{ type: 'text', text: 'Te propongo un **short vertical**: título con pop, transición y la música entrando suave.' },
          tool('proponer_cambios', { resumen: 'Short vertical con gancho', operaciones: [
            { op: 'formato', aspecto: '9:16' },
            { op: 'texto', texto: '¡Suscríbete!', inicio: 0.5, duracion: 3, estilo: 'titulo', y: 0.72, entrada: 'pop', entrada_dur: 0.5, continuo: 'pulse', continuo_dur: 0.7 },
            { op: 'transicion', despues_de: firstClip, tipo: 'fade', duracion: 0.6 },
            { op: 'animar', id: overlayId, entrada: 'slideL', salida: 'slideR' },
          ] })], 'tool_use');
      }
      if (hasTool('proponer_cambios') && /aprobó/.test(resultText)) return sse(res, [{ type: 'text', text: 'Listo: ya tienes el short en vertical.' }], 'end_turn');
      if (/texto/i.test(userText) && !results.length) return sse(res, [tool('ver_proyecto', {})], 'tool_use');
      if (hasTool('ver_proyecto') && textId) return sse(res, [tool('proponer_cambios', { resumen: 'Texto en amarillo', operaciones: [{ op: 'editar_texto', id: textId, texto: '¡SUSCRÍBETE YA!', color: '#ffe14a' }] })], 'tool_use');
      if (hasTool('proponer_cambios') && /rechazó/.test(resultText)) return sse(res, [{ type: 'text', text: 'Entendido, lo dejo como estaba.' }], 'end_turn');
      sse(res, [{ type: 'text', text: 'No entendí (mock).' }], 'end_turn');
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() })));
}

module.exports = async function smokeSharp(win, app) {
  const env = process.env, outDir = env.TIJERA_SMOKE, wc = win.webContents, log = [];
  const mock = await mockAnthropic();
  process.env.TIJERA_ANTHROPIC_BASE_URL = mock.url;
  wc.on('console-message', e => { if (e.level !== 'info' && e.level !== 'verbose') log.push(`[${e.level}] ${e.message}`); });
  wc.on('render-process-gone', (_e, d) => log.push('[crash] ' + d.reason));
  const js = code => wc.executeJavaScript(`with (window.__tijeraDebug || {}) { ${code} }`, true);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (code, limit) => { const t0 = Date.now(); while (Date.now() - t0 < limit) { const v = await js(code); if (v) return v; await wait(400); } return ''; };
  const shot = async name => {
    win.setAlwaysOnTop(true); win.show(); win.focus(); wc.invalidate(); await wait(700);
    fs.writeFileSync(path.join(outDir, name), (await wc.capturePage()).toPNG());
    win.setAlwaysOnTop(false);
  };
  const setFiles = async (selector, files) => {
    wc.debugger.attach('1.3');
    const { root } = await wc.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await wc.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector });
    await wc.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files });
    wc.debugger.detach();
  };
  const say = async text => js(`(() => { const i = document.querySelector('#sh-input'); i.value = ${JSON.stringify(text)}; document.querySelector('#sh-form').requestSubmit(); })()`);
  let reloaded = false;
  wc.on('did-finish-load', async () => {
    if (reloaded) return;
    try {
      const media = env.TIJERA_SMOKE_SHARP.split(';');
      await wait(1200);
      await js(`document.querySelector('[data-quick="Gaming"]').click()`);
      await wait(800);
      await js(`window.tijera.ai.setSettings({ provider: 'anthropic', apiKey: 'sk-ant-prueba-local' })`);
      reloaded = true;
      await js('location.reload()').catch(() => {});
      await wait(2000);
      await setFiles('#home-file-input', media);
      log.push('[library] ' + await waitFor(`document.querySelectorAll('.lib-item').length >= ${media.length} ? 'ok' : ''`, 60000));
      await js(`document.querySelector('#proj-new').click()`);
      await waitFor(`!document.querySelector('#editor').hidden`, 10000);
      await wait(800);
      await js(`(() => {
        const A = [...assets.values()], vid = A.find(a => a.kind === 'video'), logo = A.find(a => a.kind === 'image'), music = A.find(a => a.kind === 'audio');
        S.aspect = '16:9';
        S.clips = [{ ...visualBase(vid), id: nid('c'), in: 0, out: 4, tf: TF_MAIN() }, { ...visualBase(vid), id: nid('c'), in: 8, out: 12, tf: TF_MAIN() }];
        S.overlays = [{ ...visualBase(logo), id: nid('o'), in: 0, out: 5, start: 1, track: 0, tf: { x: 0.8, y: 0.25, s: 0.3, r: 0 }, opacity: 1 }];
        S.audio = [{ id: nid('s'), assetId: music.id, in: 0, out: 8, start: 0, volume: 0.3, track: 0 }];
        S.texts = []; S.captions = [];
        document.querySelector('#proj-name').value = 'Prueba Sharp';
        renderAll();
      })()`);
      await js(`document.querySelector('#btn-sharp').click()`);
      await wait(600);
      await shot('s1-panel.png');
      log.push('[modelo] ' + await js(`document.querySelector('#sh-model').textContent`));
      await say('Haz un short vertical con lo mejor de este video');
      log.push('[propuesta] ' + await waitFor(`document.querySelector('.sh-prop.pending') ? document.querySelector('.sh-prop.pending').textContent.replace(/\\s+/g, ' ') : ''`, 60000));
      log.push('[vista-previa] formato ' + await js('S.aspect') + ' · textos ' + await js('S.texts.length') + ' · banner ' + await js(`!document.querySelector('#sh-banner').hidden`));
      log.push('[guardado-durante-propuesta] ' + await js(`(() => { const p = window.TijeraSharp.pendingSnapshot(); return p ? 'se guarda el estado anterior (' + JSON.parse(p).aspect + ')' : 'sin snapshot'; })()`));
      await wait(800);
      await shot('s2-propuesta.png');
      await js(`document.querySelector('.sh-prop.pending [data-sh="approve"]').click()`);
      log.push('[tras-aprobar] ' + await waitFor(`document.querySelector('#sh-send').textContent === 'Enviar' && !document.querySelector('.sh-prop.pending') ? 'formato ' + S.aspect + ' · ' + S.texts.length + ' texto · transición ' + (S.clips[0].trans && S.clips[0].trans.type) + ' · logo ' + (S.overlays[0].fx && S.overlays[0].fx.in.type) : ''`, 30000));
      log.push('[notas] ' + await js(`[...document.querySelectorAll('.sh-note')].map(n => n.textContent).join(' | ')`));
      await shot('s3-aprobada.png');
      // Second request, rejected by typing a comment.
      await say('Cambia el texto');
      await waitFor(`document.querySelector('.sh-prop.pending') ? 1 : 0`, 30000);
      log.push('[segunda-propuesta] texto en vista previa: ' + await js('S.texts[0].text'));
      await say('Mejor déjalo blanco');
      log.push('[tras-rechazar] ' + await waitFor(`document.querySelector('#sh-send').textContent === 'Enviar' && !document.querySelector('.sh-prop.pending') ? 'texto «' + S.texts[0].text + '» color ' + S.texts[0].color : ''`, 30000));
      await shot('s4-rechazada.png');
      // Undo: the approved proposal is one step.
      await js(`document.querySelector('#btn-undo').click()`);
      await wait(300);
      log.push('[deshacer] formato ' + await js('S.aspect') + ' · textos ' + await js('S.texts.length'));
      await js(`document.querySelector('#btn-save').click()`);
      await wait(1500);
    } catch (err) {
      log.push('[smoke-error] ' + (err && err.stack || err));
    }
    // Append-only history, stable system prompt and tools.
    const R = mock.requests;
    let appendOnly = true;
    for (let i = 1; i < R.length; i++) {
      const a = JSON.stringify(R[i - 1].messages), b = JSON.stringify(R[i].messages.slice(0, R[i - 1].messages.length));
      // A user message may grow only when the previous request ended in error/cancel; here none did.
      if (a !== b) appendOnly = false;
    }
    log.push(`[api] ${R.length} solicitudes · modelo ${R[0] && R[0].model} · system estable ${R.every(r => JSON.stringify(r.system) === JSON.stringify(R[0].system))} · tools estables ${R.every(r => JSON.stringify(r.tools) === JSON.stringify(R[0].tools))} · historial solo-añadir ${appendOnly} · stream ${R.every(r => r.stream === true)} · cache_control ${R[0] && JSON.stringify(R[0].cache_control)}`);
    const imgs = R.flatMap(r => r.messages).flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result' && Array.isArray(b.content)).flatMap(b => b.content).filter(x => x.type === 'image');
    log.push(`[api] imágenes enviadas: ${new Set(imgs.map(i => i.source.data.length)).size} distintas · tamaño ${imgs[0] ? Math.round(imgs[0].source.data.length * 0.75 / 1024) + ' KB' : '-'}`);
    const errResult = R.flatMap(r => r.messages).flatMap(m => Array.isArray(m.content) ? m.content : []).find(b => b.type === 'tool_result' && /No se aplicó nada/.test(JSON.stringify(b.content)));
    log.push('[api] resultado de la propuesta inválida: ' + (errResult ? errResult.content : 'no encontrado'));
    if (imgs[0]) fs.writeFileSync(path.join(outDir, 'fotograma-enviado.jpg'), Buffer.from(imgs[0].source.data, 'base64'));
    mock.close();
    fs.writeFileSync(path.join(outDir, 'log.txt'), log.join('\n'));
    app.quit();
  });
};
