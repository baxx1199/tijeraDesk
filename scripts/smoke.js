// Dev-only end-to-end check, enabled with TIJERA_SMOKE=<output dir> (also isolates userData there).
// TIJERA_SMOKE_MEDIA=<file;file;...> real files for the workspace library,
// TIJERA_SMOKE_SUBS=1 generates subtitles, TIJERA_SMOKE_EXPORT=1 exports to the workspace folder.
const fs = require('node:fs');
const path = require('node:path');

module.exports = function smoke(win, app) {
  const env = process.env, outDir = env.TIJERA_SMOKE, wc = win.webContents, log = [];
  wc.on('console-message', e => log.push(`[${e.level}] ${e.message}`));
  wc.on('render-process-gone', (_e, d) => log.push('[crash] ' + d.reason));
  const shot = async name => {
    log.push(`[shot ${name}] visible=${win.isVisible()} minimized=${win.isMinimized()} focused=${win.isFocused()} doc=${await wc.executeJavaScript('document.visibilityState')}`);
    win.setAlwaysOnTop(true); win.show(); win.focus(); wc.invalidate();
    await new Promise(r => setTimeout(r, 600));
    fs.writeFileSync(path.join(outDir, name), (await wc.capturePage()).toPNG());
    win.setAlwaysOnTop(false);
  };
  const js = code => wc.executeJavaScript(code, true);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (code, limit) => {
    const t0 = Date.now();
    while (Date.now() - t0 < limit) { const v = await js(code); if (v) return v; await wait(700); }
    return '';
  };
  const click = sel => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const setFiles = async (selector, files) => {
    wc.debugger.attach('1.3');
    const { root } = await wc.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await wc.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector });
    await wc.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files });
    wc.debugger.detach();
  };
  wc.once('did-finish-load', async () => {
    try {
      await wait(1200);
      await shot('1-inicio-vacio.png');
      // Workspace with a default export folder.
      await click('[data-quick="Gaming"]');
      await waitFor(`document.querySelector('#ws-name') && document.querySelector('#ws-name').value`, 5000);
      const exportDir = path.join(outDir, 'exportados-gaming');
      await js(`(async () => { const ws = (await window.tijera.ws.list())[0]; await window.tijera.ws.setExportDir(ws.id, ${JSON.stringify(exportDir)}); })()`);
      await js(`location.reload()`).catch(() => {});
      await wait(1800);
      if (env.TIJERA_SMOKE_MEDIA) {
        await setFiles('#home-file-input', env.TIJERA_SMOKE_MEDIA.split(';'));
        log.push('[library] ' + await waitFor(`document.querySelectorAll('.lib-item').length >= ${env.TIJERA_SMOKE_MEDIA.split(';').length} ? document.querySelectorAll('.lib-item').length + ' archivos' : ''`, 60000));
      }
      // Template: library logo bottom-right, vertical videos, neon texts in pink.
      await js(`(() => {
        const sel = document.querySelector('#tpl-logo');
        if (sel) { sel.value = sel.options[1].value; sel.dispatchEvent(new Event('input', { bubbles: true })); }
      })()`);
      await wait(400);
      for (const q of ['[data-tpl-corner="br"]', '[data-tpl-aspect="9:16"]', '[data-tpl-tstyle="neon"]', '[data-tpl-tcolor="#ff6b8b"]', '[data-tpl-cpreset="caja"]']) { await click(q); await wait(200); }
      await js(`document.querySelector('#tpl-canvas').scrollIntoView()`);
      await wait(700);
      await shot('2-espacio.png');

      await click('#proj-new');
      await waitFor(`!document.querySelector('#editor').hidden`, 10000);
      await wait(800);
      // Library video to the main track, the image above it, music to audio, a title.
      await js(`(() => {
        const items = [...document.querySelectorAll('#bin-user .bin-item')];
        const byMeta = t => items.find(b => b.querySelector('.bm').textContent.includes(t));
        const vid = items.find(b => /\\d\\d:\\d\\d/.test(b.querySelector('.bm').textContent));
        vid && vid.querySelector('[data-add="main"]').click();
        const img = byMeta('Imagen'); img && img.querySelector('[data-add="over"]').click();
        const mus = document.querySelector('#bin-audio [data-add="main"]'); mus && mus.click();
        document.querySelector('[data-tab="text"]').click();
        document.querySelector('#text-presets .tp-tpl').click();
        document.querySelector('#proj-name').value = 'Gameplay épico';
      })()`);
      await wait(600);
      log.push('[template] formato ' + await js(`document.querySelector('#aspect-seg .on').textContent`) + ' · texto ' + await js(`(() => { const p = document.querySelector('#text-presets .tp-tpl'); return p ? p.dataset.tpreset + ' ' + p.style.color : 'sin plantilla'; })()`) + ' · logo ' + await js(`document.querySelector('#in-brand') ? 'activo' : 'no'`));
      if (env.TIJERA_SMOKE_SUBS) {
        await js(`document.querySelector('[data-tab="subs"]').click(); document.querySelector('#sub-model').value = 'rapido'; document.querySelector('#sub-run').click();`);
        log.push('[subs] ' + await waitFor(`(() => { const s = document.querySelector('#sub-status-text').textContent; return /Listo|No se/.test(s) ? s : ''; })()`, 240000));
      }
      await wait(3200); // autosave interval
      log.push('[save] ' + await js(`document.querySelector('#save-status').textContent`));
      await shot('3-editor.png');
      if (env.TIJERA_SMOKE_EXPORT) {
        await click('#btn-export');
        await waitFor(`!document.querySelector('#xs-go').disabled`, 30000);
        log.push('[encoders] ' + await js(`[...document.querySelectorAll('#xs-enc .opt b')].map(b => b.textContent).join(' / ')`));
        await js(`(() => { const gpu = document.querySelector('#xs-enc [data-enc]:not([data-enc="libx264"])'); gpu && gpu.click(); document.querySelector('[data-res="1080"]').click(); })()`);
        await shot('3b-exportar.png');
        await click('#xs-go');
        log.push('[export] ' + await waitFor(`document.querySelector('#ex-done').hidden ? '' : [document.querySelector('#ex-done-title').textContent, document.querySelector('#ex-info').textContent, document.querySelector('#ex-err').textContent].join(' | ')`, 600000));
        await click('#ex-close');
        log.push('[export-dir] ' + (fs.existsSync(exportDir) ? fs.readdirSync(exportDir).join(', ') : 'no existe'));
      }
      // Back home, reopen and compare.
      const before = await js(`[document.querySelectorAll('#tl-inner .clip').length, document.querySelector('#proj-name').value].join(' / ')`);
      await click('#btn-home');
      await waitFor(`!document.querySelector('#home').hidden && document.querySelector('.proj-card')`, 10000);
      await wait(500);
      await shot('4-inicio-con-video.png');
      log.push('[card] ' + await js(`document.querySelector('.proj-card .pinfo').textContent.trim().replace(/\\s+/g, ' ') + ' | ' + document.querySelector('.pdur').textContent`));
      await js(`document.querySelector('.proj-card').click()`);
      await waitFor(`!document.querySelector('#editor').hidden`, 10000);
      await wait(800);
      const after = await js(`[document.querySelectorAll('#tl-inner .clip').length, document.querySelector('#proj-name').value].join(' / ')`);
      log.push(`[reopen] antes: ${before} · después: ${after}`);
      await click('#btn-home');
      await waitFor(`!document.querySelector('#home').hidden`, 10000);
      // No video limit any more: go past five.
      for (let i = 0; i < 5; i++) {
        await click('#proj-new');
        await waitFor(`!document.querySelector('#editor').hidden`, 10000);
        await click('#btn-home');
        await waitFor(`!document.querySelector('#home').hidden && document.querySelector('#proj-new')`, 10000);
      }
      log.push('[videos] ' + await js(`document.querySelector('.sec-head .count').textContent + ' videos · botón nuevo ' + (document.querySelector('#proj-new').disabled ? 'deshabilitado' : 'habilitado')`));
      await shot('5-espacio.png');
    } catch (err) {
      log.push('[smoke-error] ' + (err && err.stack || err));
    }
    fs.writeFileSync(path.join(outDir, 'log.txt'), log.join('\n'));
    app.quit();
  });
};
