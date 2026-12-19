// Dev-only end-to-end check of "Dividir en clips": TIJERA_SMOKE=<out dir> TIJERA_SMOKE_CLIPS=<video>.
// Uses an isolated userData under the out dir. Writes screenshots and log.txt there.
const fs = require('node:fs');
const path = require('node:path');

// TIJERA_SMOKE_VARIANT=fit: fit + blur, 1:1, range split at pauses, title for 3 s, boxed subtitles,
// titles through a local mock of an OpenAI-compatible API (no real API calls, no cost).
function mockAI() {
  const http = require('node:http');
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const j = JSON.parse(body), user = j.messages.find(m => m.role === 'user').content;
      seen.push({ model: j.model, system: j.messages[0].content, user });
      const words = user.split('Transcripción del clip:')[1].split(/\s+/).filter(Boolean).slice(0, 4).join(' ');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '"IA: ' + words + '"' } }] }));
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ port: server.address().port, seen, close: () => server.close() })));
}
module.exports = function smokeClips(win, app) {
  const env = process.env, outDir = env.TIJERA_SMOKE, wc = win.webContents, log = [];
  wc.on('console-message', e => { if ((e.level !== 'info' && e.level !== 'verbose') || /^\[timing\]/.test(e.message)) log.push(`[${e.level}] ${e.message}`); });
  wc.on('render-process-gone', (_e, d) => log.push('[crash] ' + d.reason));
  const js = code => wc.executeJavaScript(code, true);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (code, limit) => { const t0 = Date.now(); while (Date.now() - t0 < limit) { const v = await js(code); if (v) return v; await wait(700); } return ''; };
  const click = sel => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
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
  let reloaded = false;
  wc.on('did-finish-load', async () => {
    if (reloaded) return;
    try {
      await wait(1200);
      await click('[data-quick="Gaming"]');
      await wait(800);
      const exportDir = path.join(outDir, 'clips-exportados');
      await js(`(async () => { const ws = (await window.tijera.ws.list())[0]; await window.tijera.ws.setExportDir(ws.id, ${JSON.stringify(exportDir)}); await window.tijera.ws.rename(ws.id, 'Curso de IA'); })()`);
      if (env.TIJERA_SMOKE_VARIANT === 'fit') {
        global.__mock = await mockAI();
        await js(`window.tijera.ai.setSettings({ provider: 'openai' }).then(() => window.tijera.ai.setSettings({ provider: 'openai', model: 'mock-model', baseUrl: 'http://127.0.0.1:${global.__mock.port}/v1' }))`);
      }
      reloaded = true;
      await js('location.reload()').catch(() => {});
      await wait(2000);
      await setFiles('#home-file-input', [env.TIJERA_SMOKE_CLIPS]);
      log.push('[library] ' + await waitFor(`document.querySelectorAll('.lib-item').length ? 'ok' : ''`, 60000));
      await click('#cj-new');
      await wait(500);
      await shot('c1-elegir.png');
      await click('[data-src="lib"]');
      log.push('[open] ' + await waitFor(`!document.querySelector('#clips').hidden ? document.querySelector('.cj-src').textContent : ''`, 30000));
      const setNum = (sel, v) => js(`(() => { const i = document.querySelector('${sel}'); i.value = '${v}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      if (env.TIJERA_SMOKE_VARIANT === 'long') {
        // Like a real long video: 2 parts of ~5 min, vertical + horizontal, title always on, karaoke subtitles.
        await click('[data-fmt="16:9"]'); await wait(200);
        await click('[data-set="split.mode"][data-val="count"]'); await wait(300);
        await setNum('#cj-count', 2); await wait(200);
        await click('[data-set="title.duration"][data-val="all"]'); await wait(200);
      } else if (env.TIJERA_SMOKE_VARIANT === 'fit') {
        await click('[data-fmt="1:1"]'); await wait(200); await click('[data-fmt="9:16"]'); await wait(200);
        await setNum('#cj-min', 8); await wait(200); await setNum('#cj-max', 15); await wait(200);
        await click('[data-set="title.duration"][data-val="first"]'); await wait(300);
        await setNum('#cj-title-first', 3); await wait(200);
        await click('[data-set="captions.preset"][data-val="caja"]'); await wait(200);
      } else {
        // Vertical + horizontal, follow the speaker, fixed 12 s clips, karaoke subtitles.
        await click('[data-fmt="16:9"]'); await wait(200);
        await click('[data-set="reframe.mode"][data-val="track"]'); await wait(200);
        await click('[data-set="split.mode"][data-val="fixed"]'); await wait(300);
        await setNum('#cj-fixed', 12);
      }
      await wait(500);
      log.push('[predicted] ' + await js(`document.querySelector('#cj-insp h3').textContent`));
      await js(`document.querySelector('#cj-video').currentTime = 6`);
      await wait(1200);
      await shot('c2-ajustes.png');
      await click('#cj-go');
      const result = await waitFor(`!document.querySelector('[data-step="review"]').disabled && document.querySelector('#cj-modal').hidden === false && /avisos|No se pudieron/.test(document.querySelector('#cj-modal-body').textContent) ? document.querySelector('#cj-modal-body').textContent.replace(/\\s+/g, ' ') : (document.querySelector('[data-step="review"].on') && document.querySelector('#cj-modal').hidden ? 'sin avisos' : '')`, 1500000);
      log.push('[generate] ' + result);
      await js(`document.querySelector('#cj-modal [data-close]') && document.querySelector('#cj-modal [data-close]').click()`).catch(() => {});
      await wait(800);
      log.push('[review] ' + await js(`[...document.querySelectorAll('.clip-card')].map(c => c.querySelector('small').textContent + ' «' + c.querySelector('b').textContent + '»').join(' | ')`));
      log.push('[track] ' + await js(`(document.querySelector('#cj-insp').textContent.match(/\\d+ de \\d+ muestras con rostro/) || ['sin datos'])[0]`));
      // Edit the first title by hand and preview at 9 s into clip 1.
      await js(`(() => { const t = document.querySelector('#ci-title'); t.value = '¿Qué es un prompt?'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#cj-video').currentTime = 3; })()`);
      await wait(1500);
      await shot('c3-revision.png');
      await js(`document.querySelector('[data-pf="16:9"]') && document.querySelector('[data-pf="16:9"]').click()`); await wait(1200);
      await shot('c4-revision-16x9.png');
      // Export everything selected.
      await click('#cj-go');
      await waitFor(`document.querySelector('[data-xgo]') ? 1 : 0`, 15000);
      log.push('[export-dialog] ' + await js(`document.querySelector('#cj-modal-body').textContent.replace(/\\s+/g, ' ').slice(0, 300)`));
      await click('[data-xgo]');
      const t0 = Date.now();
      log.push('[export] ' + await waitFor(`/exportados|terminada/.test(document.querySelector('#cj-modal-body h3').textContent) ? document.querySelector('#cj-modal-body').textContent.replace(/\\s+/g, ' ') : ''`, 2400000));
      log.push(`[export-time] ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      await shot('c5-exportado.png');
      log.push('[files] ' + (fs.existsSync(exportDir) ? fs.readdirSync(exportDir).join(', ') : 'no existe'));
      await click('#cj-modal [data-close]');
      // Persistence: back home and reopen.
      await click('#cj-back');
      await waitFor(`!document.querySelector('#home').hidden && document.querySelector('[data-cj-open]') ? 1 : 0`, 10000);
      log.push('[home] ' + await js(`document.querySelector('[data-cj-open] .pinfo').textContent.replace(/\\s+/g, ' ')`));
      await js(`document.querySelector('.proj-card[data-cj-open]').click()`);
      await waitFor(`!document.querySelector('#clips').hidden ? 1 : 0`, 10000);
      await wait(800);
      log.push('[reopen] ' + await js(`document.querySelectorAll('.clip-card').length + ' clips · primero: «' + document.querySelector('.clip-card b').textContent + '»'`));
    } catch (err) {
      log.push('[smoke-error] ' + (err && err.stack || err));
    }
    if (global.__mock) {
      const m = global.__mock.seen;
      log.push(`[mock-ai] ${m.length} solicitudes · modelo ${m[0] && m[0].model} · sistema: ${m[0] && m[0].system.replace(/\n/g, ' / ')}`);
      global.__mock.close();
    }
    fs.writeFileSync(path.join(outDir, 'log.txt'), log.join('\n'));
    app.quit();
  });
};
