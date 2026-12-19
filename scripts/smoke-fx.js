// Dev-only end-to-end check of transitions, animations and audio fades:
// TIJERA_SMOKE=<out dir> TIJERA_SMOKE_FX=<video>;<image>;<logo>;<music>.
// Builds a project, saves preview frames at chosen moments, exports with FFmpeg, then extracts the
// same moments from the exported file and measures how close they are (PSNR) and the audio levels.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

module.exports = function smokeFx(win, app) {
  const env = process.env, outDir = env.TIJERA_SMOKE, wc = win.webContents, log = [];
  const ffmpeg = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');
  wc.on('console-message', e => { if (e.level !== 'info' && e.level !== 'verbose') log.push(`[${e.level}] ${e.message}`); });
  wc.on('render-process-gone', (_e, d) => log.push('[crash] ' + d.reason));
  // Editor internals are reachable through the debug hook (sloppy-mode `with`; the completion value is returned).
  const js = code => wc.executeJavaScript(`with (window.__tijeraDebug || {}) { ${code} }`, true);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (code, limit) => { const t0 = Date.now(); while (Date.now() - t0 < limit) { const v = await js(code); if (v) return v; await wait(500); } return ''; };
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
  const ffErr = args => { try { execFileSync(ffmpeg, ['-hide_banner', ...args], { stdio: ['ignore', 'ignore', 'pipe'] }); return ''; } catch (e) { return String(e.stderr || ''); } };
  // stderr only (ffmpeg prints filter reports there).
  const ffReport = args => {
    const r = require('node:child_process').spawnSync(ffmpeg, ['-hide_banner', ...args], { encoding: 'utf8' });
    return r.stderr || '';
  };
  let reloaded = false;
  wc.on('did-finish-load', async () => {
    if (reloaded) return;
    try {
      const media = env.TIJERA_SMOKE_FX.split(';');
      await wait(1200);
      await js(`document.querySelector('[data-quick="Gaming"]').click()`);
      await wait(800);
      const exportDir = path.join(outDir, 'exportados');
      await js(`(async () => { const ws = (await window.tijera.ws.list())[0]; await window.tijera.ws.setExportDir(ws.id, ${JSON.stringify(exportDir)}); })()`);
      reloaded = true;
      await js('location.reload()').catch(() => {});
      await wait(2000);
      await setFiles('#home-file-input', media);
      log.push('[library] ' + await waitFor(`document.querySelectorAll('.lib-item').length >= ${media.length} ? document.querySelectorAll('.lib-item').length + ' archivos' : ''`, 60000));
      await js(`document.querySelector('#proj-new').click()`);
      await waitFor(`!document.querySelector('#editor').hidden`, 10000);
      await wait(800);
      // video 0–4 s → circle → photo 3 s → push left → video 6–10 s; logo slides in, pulses, slides out;
      // "¡Suscríbete!" pops in and pulses; music fades in over 2 s and out over 3 s.
      log.push('[build] ' + await js(`(() => {
        const A = [...assets.values()], by = re => A.find(a => re.test(a.name));
        const vid = A.find(a => a.kind === 'video'), photo = by(/rostro/i), logo = by(/logo/i), music = A.find(a => a.kind === 'audio');
        if (!vid || !photo || !logo || !music) return 'faltan archivos: ' + A.map(a => a.kind + ' ' + a.name).join(', ');
        const base = a => ({ ...visualBase(a), id: nid('c'), tf: TF_MAIN() });
        S.aspect = '16:9';
        const c0 = { ...base(vid), in: 0, out: 4, fadeIn: 1, trans: { type: 'circleopen', dur: 1 } };
        const c1 = { ...base(photo), in: 0, out: 3, trans: { type: 'slideleft', dur: 0.8 } };
        const c2 = { ...base(vid), in: 6, out: 10, fx: { in: { type: 'none', dur: 0.5 }, out: { type: 'fade', dur: 1 }, loop: { type: 'none', dur: 0.8 } } };
        S.clips = [c0, c1, c2];
        S.overlays = [{ ...visualBase(logo), id: nid('o'), in: 0, out: 6, start: 1, track: 0, tf: { x: 0.8, y: 0.25, s: 0.3, r: 0 }, opacity: 1,
          fx: { in: { type: 'slideL', dur: 0.8 }, out: { type: 'slideR', dur: 0.8 }, loop: { type: 'pulse', dur: 0.8 } } }];
        S.texts = [{ id: nid('t'), text: '¡Suscríbete!', start: 5, dur: 4, track: 0, x: 0.5, y: 0.8, style: 'titulo', color: '#ffffff', size: 0.11, bg: false, anim: 'none',
          fx: { in: { type: 'pop', dur: 0.5 }, out: { type: 'fade', dur: 0.4 }, loop: { type: 'pulse', dur: 0.6 } } }];
        S.audio = [{ id: nid('s'), assetId: music.id, in: 0, out: Math.min(music.duration, 12), start: 0, volume: 0.8, track: 0, fadeIn: 2, fadeOut: 3 }];
        S.captions = [];
        document.querySelector('#proj-name').value = 'Prueba efectos';
        renderAll();
        const L = mainLayout();
        return 'inicios ' + L.starts.map(s => s.toFixed(2)).join(', ') + ' · transiciones ' + L.ds.map(d => d.toFixed(2)).join(', ') + ' · total ' + totalDur().toFixed(2) + ' s';
      })()`));
      // Transition panel, opened from the diamond between clip 1 and 2.
      await js(`document.querySelector('.tr-btn').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
      await wait(400);
      await js(`seek(3.5)`); await wait(900);
      await shot('fx1-transicion.png');
      log.push('[panel-transicion] ' + await js(`document.querySelector('#inspector').textContent.replace(/\\s+/g, ' ').slice(0, 200)`));
      // Overlay animation panel.
      await js(`select('over', S.overlays[0].id); seek(1.4)`); await wait(900);
      await shot('fx2-animacion.png');
      log.push('[panel-animacion] ' + await js(`[...document.querySelectorAll('#inspector .fx-seg .on')].map(b => b.textContent).join(' | ')`));
      await js(`select(null)`);
      // Preview frames.
      const times = [0.3, 1.4, 3.25, 3.5, 3.75, 5.45, 5.6, 6.6, 9.6];
      // The preview only redraws while the window is visible (hidden windows pause animation frames).
      win.setAlwaysOnTop(true); win.show(); win.focus();
      for (const t of times) {
        await js(`seek(${t})`);
        await wait(900);
        await waitFor(`!isDirty()`, 4000);
        const url = await js(`canvas.toDataURL('image/png')`);
        fs.writeFileSync(path.join(outDir, `prev-${t}.png`), Buffer.from(url.split(',')[1], 'base64'));
      }
      win.setAlwaysOnTop(false);
      // Real-time playback through a transition (the next clip's element must be ready).
      await js(`seek(2.4); play()`); await wait(1800); await js('pause()');
      log.push('[reproduccion] llegó a ' + (await js('S.t')).toFixed(2) + ' s');
      // Export with FFmpeg at 720p (same size as the preview canvas).
      const t0 = Date.now();
      await js(`exportFFmpeg({ res: 720, enc: 'libx264' })`);
      log.push('[export] ' + await waitFor(`!document.querySelector('#ex-done').hidden ? document.querySelector('#ex-done-title').textContent + ' · ' + document.querySelector('#ex-info').textContent.replace(/\\s+/g, ' ') + ' ' + document.querySelector('#ex-err').textContent.slice(0, 1500) : ''`, 300000));
      log.push(`[export-time] ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      await shot('fx3-exportado.png');
      const file = fs.existsSync(exportDir) && fs.readdirSync(exportDir).find(f => f.endsWith('.mp4'));
      if (file) {
        const mp4 = path.join(exportDir, file);
        log.push('[duracion] ' + (ffReport(['-i', mp4]).match(/Duration: [\d:.]+/) || ['?'])[0]);
        for (const t of times) {
          const exp = path.join(outDir, `exp-${t}.png`);
          ffErr(['-y', '-ss', String(t), '-i', mp4, '-frames:v', '1', exp]);
          const psnr = (ffReport(['-i', path.join(outDir, `prev-${t}.png`), '-i', exp, '-lavfi', 'psnr', '-f', 'null', '-']).match(/average:([\d.inf]+)/) || ['', '?'])[1];
          ffErr(['-y', '-i', path.join(outDir, `prev-${t}.png`), '-i', exp, '-filter_complex', 'hstack', path.join(outDir, `cmp-${t}.png`)]);
          log.push(`[frame ${t}s] PSNR vista previa vs exportado: ${psnr} dB`);
        }
        for (const [a, d] of [[0, 0.4], [1, 0.4], [3, 0.5], [9.6, 0.4], [10.5, 0.4]]) {
          const v = (ffReport(['-ss', String(a), '-t', String(d), '-i', mp4, '-vn', '-af', 'volumedetect', '-f', 'null', '-']).match(/mean_volume: ([-\d.]+ dB)/) || ['', '?'])[1];
          log.push(`[audio ${a}–${a + d} s] volumen medio ${v}`);
        }
      }
    } catch (err) {
      log.push('[smoke-error] ' + (err && err.stack || err));
    }
    fs.writeFileSync(path.join(outDir, 'log.txt'), log.join('\n'));
    app.quit();
  });
};
