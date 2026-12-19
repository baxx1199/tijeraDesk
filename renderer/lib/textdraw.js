// Text and subtitle drawing shared by the editor, the clip splitter and both exports, so what is
// previewed is exactly what is rendered. Sizes are fractions of the frame's short side.
(function (root) {
  const F_DISPLAY = '"Bricolage Grotesque", sans-serif', F_BODY = '"IBM Plex Sans", sans-serif', F_MONO = '"JetBrains Mono", monospace';
  const TSTYLES = {
    titulo: { label: 'Título', sample: 'Tu título', font: F_DISPLAY, weight: 800, color: '#ffffff', bg: false, stroke: true, glow: false, size: 0.11 },
    subtitulo: { label: 'Subtítulo', sample: 'Escribe un subtítulo', font: F_BODY, weight: 600, color: '#ffffff', bg: true, stroke: false, glow: false, size: 0.055 },
    neon: { label: 'Neón', sample: 'Neón', font: F_DISPLAY, weight: 700, color: '#7ef2e4', bg: false, stroke: false, glow: true, size: 0.09 },
    maquina: { label: 'Máquina', sample: 'Había una vez…', font: F_MONO, weight: 500, color: '#f2d36b', bg: false, stroke: false, glow: false, size: 0.06 }
  };
  const CAP_PRESETS = {
    karaoke: { label: 'Karaoke', font: F_DISPLAY, weight: 800, color: '#ffffff', stroke: true, bg: false, shadow: false },
    caja: { label: 'Caja', font: F_BODY, weight: 600, color: '#ffffff', stroke: false, bg: true, shadow: false },
    clasico: { label: 'Clásico', font: F_BODY, weight: 600, color: '#ffe14a', stroke: true, bg: false, shadow: false },
    minimal: { label: 'Minimal', font: F_BODY, weight: 500, color: '#ffffff', stroke: false, bg: false, shadow: true }
  };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const easeOut = x => 1 - Math.pow(1 - x, 3);
  function roundBox(g, x, y, w, h, r) {
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
    g.fill();
  }
  // Greedy word wrap of one paragraph to maxW pixels.
  function wrapLine(g, text, maxW) {
    const out = [];
    let cur = '';
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const next = cur ? cur + ' ' + word : word;
      if (cur && g.measureText(next).width > maxW) { out.push(cur); cur = word; } else cur = next;
    }
    out.push(cur);
    return out;
  }

  // tx: { text, start, dur, x, y, style, color, size, bg, anim, wrap? } -> box { cx, cy, w, h }
  function drawTextOn(g, tx, W, H, t) {
    const st = TSTYLES[tx.style] || TSTYLES.titulo;
    const p = t - tx.start, rem = tx.start + tx.dur - t, e = clamp(p / 0.45, 0, 1);
    let alpha = 1, scale = 1, dy = 0, reveal = 1;
    if (tx.anim === 'fade') alpha = Math.min(e, clamp(rem / 0.35, 0, 1));
    else if (tx.anim === 'pop') { const c1 = 1.70158, x = e - 1; scale = 1 + (c1 + 1) * x * x * x + c1 * x * x; alpha = clamp(p / 0.15, 0, 1); }
    else if (tx.anim === 'subir') { alpha = e; dy = (1 - easeOut(e)) * H * 0.05; }
    else if (tx.anim === 'escribir') reveal = clamp(p / (tx.animDur || 1.2), 0, 1);
    const fs = tx.size * Math.min(W, H);
    g.save();
    g.font = `${st.weight} ${fs}px ${st.font}`;
    let lines = String(tx.text).split('\n');
    if (tx.wrap) lines = lines.flatMap(l => wrapLine(g, l, tx.wrap * W));
    const widths = lines.map(l => g.measureText(l).width);
    const w = Math.max(1, ...widths), lh = fs * 1.18, h = lines.length * lh;
    const cx = tx.x * W, cy = tx.y * H, padX = fs * 0.35, padY = fs * 0.2;
    g.globalAlpha *= alpha;
    g.translate(cx, cy + dy); g.scale(scale, scale);
    if (tx.bg) { g.fillStyle = 'rgba(0,0,0,0.62)'; roundBox(g, -w / 2 - padX, -h / 2 - padY, w + padX * 2, h + padY * 2, fs * 0.22); }
    g.textAlign = 'left'; g.textBaseline = 'middle';
    let left = Math.ceil(lines.join('\n').length * reveal);
    lines.forEach((full, i) => {
      if (left <= 0) return;
      const l = full.slice(0, left); left -= full.length + 1;
      const x = -widths[i] / 2, y = -h / 2 + lh * (i + 0.5);
      if (st.stroke) { g.lineWidth = fs * 0.09; g.lineJoin = 'round'; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(l, x, y); }
      g.fillStyle = tx.color;
      if (st.glow) { g.shadowColor = tx.color; g.shadowBlur = fs * 0.45; g.fillText(l, x, y); g.shadowBlur = fs * 0.12; }
      g.fillText(l, x, y);
      g.shadowBlur = 0;
    });
    g.restore();
    return { cx, cy, w: w + padX * 2, h: h + padY * 2 };
  }

  // Size of a text's box (with padding) without drawing it.
  function textBox(g, tx, W, H) {
    const st = TSTYLES[tx.style] || TSTYLES.titulo, fs = tx.size * Math.min(W, H);
    g.save();
    g.font = `${st.weight} ${fs}px ${st.font}`;
    let lines = String(tx.text).split('\n');
    if (tx.wrap) lines = lines.flatMap(l => wrapLine(g, l, tx.wrap * W));
    const w = Math.max(1, ...lines.map(l => g.measureText(l).width));
    g.restore();
    return { w: w + fs * 0.7, h: lines.length * fs * 1.18 + fs * 0.4 };
  }

  // cap: { start, words: [{ w, start, end }] }, cs: caption style -> box { cx, cy, w, h }
  function drawCaptionOn(g, cap, W, H, t, cs) {
    const st = CAP_PRESETS[cs.preset] || CAP_PRESETS.karaoke;
    const fs = cs.size * Math.min(W, H);
    g.save();
    g.font = `${st.weight} ${fs}px ${st.font}`;
    const words = cap.words.map(w => ({ ...w, s: cs.upper ? w.w.toLocaleUpperCase('es') : w.w }));
    words.forEach(w => { w.width = g.measureText(w.s).width; });
    const space = g.measureText(' ').width, maxW = W * 0.86;
    const lines = [];
    let line = [], lw = 0;
    for (const w of words) {
      const add = line.length ? space + w.width : w.width;
      if (line.length && lw + add > maxW) { lines.push({ words: line, w: lw }); line = []; lw = 0; }
      lw += line.length ? space + w.width : w.width; line.push(w);
    }
    if (line.length) lines.push({ words: line, w: lw });
    const lh = fs * 1.22, bh = lines.length * lh, bw = Math.max(1, ...lines.map(l => l.w));
    const padX = fs * 0.4, padY = fs * 0.22, cx = cs.x * W, cy = cs.y * H;
    let hi = -1;
    words.forEach((w, i) => { if (w.start <= t) hi = i; });
    const p = t - cap.start, sc = p < 0.12 ? 0.9 + 0.1 * (p / 0.12) : 1;
    g.translate(cx, cy); g.scale(sc, sc);
    if (st.bg) { g.fillStyle = 'rgba(0,0,0,0.72)'; roundBox(g, -bw / 2 - padX, -bh / 2 - padY, bw + padX * 2, bh + padY * 2, fs * 0.25); }
    g.textAlign = 'left'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    let idx = 0;
    lines.forEach((ln, li) => {
      let x = -ln.w / 2;
      const y = -bh / 2 + lh * (li + 0.5);
      for (const w of ln.words) {
        const on = cs.hl && idx === hi;
        if (st.shadow) { g.shadowColor = 'rgba(0,0,0,0.85)'; g.shadowBlur = fs * 0.3; g.shadowOffsetY = fs * 0.05; }
        if (st.stroke) { g.lineWidth = fs * 0.14; g.strokeStyle = 'rgba(0,0,0,0.92)'; g.strokeText(w.s, x, y); }
        g.fillStyle = on ? cs.hlColor : st.color;
        g.fillText(w.s, x, y);
        g.shadowBlur = 0; g.shadowOffsetY = 0;
        x += w.width + space; idx++;
      }
    });
    g.restore();
    return { cx, cy, w: bw + padX * 2, h: bh + padY * 2 };
  }

  root.TijeraDraw = { F_DISPLAY, F_BODY, F_MONO, TSTYLES, CAP_PRESETS, drawTextOn, drawCaptionOn, textBox };
})(window);
