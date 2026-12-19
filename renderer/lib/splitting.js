// Cut-point logic for "Dividir en clips". Pure functions (no DOM), shared by the renderer and the tests.
// Times are seconds in the source video. A clip is { start, end } with optional flags:
//   partial: last fixed-duration piece shorter than requested; short: shorter than the minimum.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TijeraSplit = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const EPS = 1e-6;
  const MIN_CLIP = 1; // seconds; nothing shorter is ever produced on purpose

  // "1:02:03", "02:03", "123", "1:02:03.5" or "1:02:03,5" -> seconds; NaN when invalid.
  function parseTime(text) {
    const s = String(text == null ? '' : text).trim().replace(',', '.');
    if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(s)) return NaN;
    const parts = s.split(':').map(Number);
    if (parts.slice(1).some(p => p >= 60)) return NaN;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  }

  // Seconds -> "HH:MM:SS" (or "HH:MM:SS.s" when tenths matter).
  function formatTime(sec, tenths) {
    const neg = sec < 0;
    let t = Math.abs(sec);
    const p = n => String(n).padStart(2, '0');
    if (tenths) {
      const d = Math.round(t * 10);
      const whole = Math.floor(d / 10);
      return `${neg ? '-' : ''}${p(Math.floor(whole / 3600))}:${p(Math.floor(whole / 60) % 60)}:${p(whole % 60)}.${d % 10}`;
    }
    t = Math.round(t);
    return `${neg ? '-' : ''}${p(Math.floor(t / 3600))}:${p(Math.floor(t / 60) % 60)}:${p(t % 60)}`;
  }

  function validateRange(range, duration) {
    if (!range || !isFinite(range.start) || !isFinite(range.end)) return 'El rango no es válido.';
    if (range.start < 0) return 'El rango no puede empezar antes del inicio del video.';
    if (range.end > duration + EPS) return `El rango termina después del final del video (${formatTime(duration)}).`;
    if (range.end - range.start < MIN_CLIP) return 'El inicio del rango debe ser anterior a su final.';
    return null;
  }

  // Manual cut points: every part needs start < end, inside the video, without overlapping another part.
  function validateManual(parts, duration) {
    const errors = [];
    (parts || []).forEach((p, i) => {
      if (!isFinite(p.start)) errors.push({ index: i, field: 'start', message: 'Inicio no válido. Usa HH:MM:SS.' });
      if (!isFinite(p.end)) errors.push({ index: i, field: 'end', message: 'Fin no válido. Usa HH:MM:SS.' });
      if (!isFinite(p.start) || !isFinite(p.end)) return;
      if (p.start < 0) errors.push({ index: i, field: 'start', message: 'Empieza antes del inicio del video.' });
      if (p.end > duration + EPS) errors.push({ index: i, field: 'end', message: `Termina después del final del video (${formatTime(duration)}).` });
      if (p.end - p.start < MIN_CLIP - EPS) errors.push({ index: i, field: 'end', message: 'El fin debe ser posterior al inicio (al menos 1 s).' });
    });
    const order = (parts || []).map((p, i) => ({ ...p, i })).filter(p => isFinite(p.start) && isFinite(p.end)).sort((a, b) => a.start - b.start);
    for (let k = 1; k < order.length; k++) {
      if (order[k].start < order[k - 1].end - EPS) {
        errors.push({ index: order[k].i, field: 'start', message: `Se solapa con la parte ${order[k - 1].i + 1}.` });
      }
    }
    if (!parts || !parts.length) errors.push({ index: -1, field: null, message: 'Añade al menos una parte.' });
    return errors;
  }

  function splitManual(parts, duration) {
    const errors = validateManual(parts, duration);
    if (errors.length) return { clips: [], errors };
    return { clips: parts.map(p => ({ start: p.start, end: p.end })).sort((a, b) => a.start - b.start), errors: [] };
  }

  function splitCount(range, n) {
    n = Math.floor(n);
    if (!(n >= 1)) return { clips: [], errors: [{ message: 'El número de partes debe ser 1 o más.' }] };
    const len = (range.end - range.start) / n;
    if (len < MIN_CLIP) return { clips: [], errors: [{ message: 'Demasiadas partes: cada una duraría menos de 1 segundo.' }] };
    const clips = [];
    for (let i = 0; i < n; i++) clips.push({ start: range.start + i * len, end: i === n - 1 ? range.end : range.start + (i + 1) * len });
    return { clips, errors: [] };
  }

  // Exactly `seconds` each; the last piece may be shorter (flagged `partial`) and can be dropped.
  function splitFixed(range, seconds, keepPartial) {
    if (!(seconds >= MIN_CLIP)) return { clips: [], errors: [{ message: 'La duración debe ser de al menos 1 segundo.' }] };
    const clips = [];
    let droppedPartial = null;
    for (let s = range.start; s < range.end - EPS; s += seconds) {
      const end = Math.min(s + seconds, range.end);
      if (end - s < seconds - EPS) {
        if (keepPartial && end - s >= MIN_CLIP - EPS) clips.push({ start: s, end, partial: true });
        else droppedPartial = { start: s, end };
        break;
      }
      clips.push({ start: s, end });
    }
    return { clips, errors: [], droppedPartial };
  }

  // Places a cut between two words. Better places: longer pauses and sentence ends.
  function cutCandidates(words, from, to) {
    const out = [];
    for (let i = 0; i < words.length - 1; i++) {
      const a = words[i], b = words[i + 1];
      const t = (a.end + Math.max(a.end, b.start)) / 2;
      if (t < from - EPS || t > to + EPS) continue;
      const gap = Math.max(0, b.start - a.end), w = String(a.w || '').trim();
      let score = 0;
      if (/[.!?…]["»”)]?$/.test(w)) score += 3;
      else if (/[,;:]$/.test(w)) score += 1;
      if (gap >= 0.5) score += 2;
      else if (gap >= 0.25) score += 1;
      out.push({ t, score });
    }
    return out;
  }
  function bestCut(words, from, to) {
    let best = null;
    for (const c of cutCandidates(words, from, to)) if (!best || c.score > best.score || (c.score === best.score && c.t > best.t)) best = c;
    return best;
  }

  // Clips between min and max seconds, cutting at pauses / sentence ends when a transcript is available.
  function splitByDuration(range, min, max, words) {
    if (!(min >= MIN_CLIP) || !(max >= min)) return { clips: [], errors: [{ message: 'La duración mínima debe ser al menos 1 s y no mayor que la máxima.' }], warnings: [] };
    const ws = (words || []).filter(w => w.end > range.start && w.start < range.end).sort((a, b) => a.start - b.start);
    const clips = [], warnings = [];
    let cursor = range.start, usedPauses = 0;
    while (range.end - cursor > max + EPS) {
      const c = bestCut(ws, cursor + min, cursor + max);
      const cut = c ? c.t : cursor + max;
      if (c) usedPauses++;
      clips.push({ start: cursor, end: cut });
      cursor = cut;
    }
    const rem = range.end - cursor;
    if (rem > EPS) {
      if (rem >= min - EPS || !clips.length) clips.push({ start: cursor, end: range.end, short: rem < min - EPS });
      else {
        const last = clips[clips.length - 1];
        if (range.end - last.start <= max + EPS) last.end = range.end; // absorb the tail
        else if (range.end - last.start >= 2 * min) {
          // Re-split the last stretch so both halves are inside the range.
          const lo = Math.max(last.start + min, range.end - max), hi = Math.min(last.start + max, range.end - min);
          const c = bestCut(ws, lo, hi);
          last.end = c ? c.t : (lo + hi) / 2;
          clips.push({ start: last.end, end: range.end });
        } else {
          clips.push({ start: cursor, end: range.end, short: true });
          warnings.push('El último clip es más corto que la duración mínima.');
        }
      }
    }
    if (clips.length && clips.some(c => c.short) && !warnings.length) warnings.push('El último clip es más corto que la duración mínima.');
    if (!ws.length) warnings.push('Sin transcripción: los cortes se hicieron por tiempo, sin buscar pausas.');
    return { clips, errors: [], warnings, usedPauses };
  }

  // settings.mode: 'manual' | 'count' | 'range' | 'fixed'
  function split(settings, duration, words) {
    const range = settings.useRange ? settings.range : { start: 0, end: duration };
    if (settings.mode !== 'manual') {
      const err = validateRange(range, duration);
      if (err) return { clips: [], errors: [{ message: err }], warnings: [] };
    }
    let r;
    switch (settings.mode) {
      case 'manual': r = splitManual(settings.parts, duration); break;
      case 'count': r = splitCount(range, settings.count); break;
      case 'fixed': r = splitFixed(range, settings.fixed, settings.keepPartial); break;
      case 'range': r = splitByDuration(range, settings.min, settings.max, words); break;
      default: r = { clips: [], errors: [{ message: 'Modo de división desconocido.' }] };
    }
    return { warnings: [], ...r };
  }

  // Union of time ranges, sorted, touching ranges joined.
  function mergeRanges(ranges) {
    const out = [];
    for (const r of [...(ranges || [])].filter(r => r.end > r.start).sort((a, b) => a.start - b.start)) {
      const last = out[out.length - 1];
      if (last && r.start <= last.end + 0.05) last.end = Math.max(last.end, r.end);
      else out.push({ start: r.start, end: r.end });
    }
    return out;
  }
  // Parts of `want` not yet in `have` (e.g. audio that still needs transcribing).
  function subtractRanges(want, have) {
    const covered = mergeRanges(have);
    const out = [];
    for (const w of mergeRanges(want)) {
      let s = w.start;
      for (const c of covered) {
        if (c.end <= s || c.start >= w.end) continue;
        if (c.start > s) out.push({ start: s, end: c.start });
        s = Math.max(s, c.end);
      }
      if (w.end - s > 0.05) out.push({ start: s, end: w.end });
    }
    return out;
  }

  // Subtitle lines from transcript words: at most maxWords per line, breaking at sentence ends,
  // pauses and long lines. Each line: { start, end, words, text }.
  // Repairs Whisper word timings before they become subtitle lines:
  //  - the same word twice at a chunk seam ("Lo[565.30-565.72] Lo[565.32-565.72]") -> keep one;
  //  - stock hallucinations over music or silence ("¡Suscríbete!" lasting 17 s) -> dropped;
  //  - a word stretched over a pause (él.[23.1-25.9], ¡Me[318.3-327.9] hace[327.9…]) -> cut to a
  //    plausible length on the side where the speech continues;
  //  - a word overlapping the next one ends when the next starts.
  const norm = w => String(w).toLowerCase().normalize('NFD').replace(/[^\p{L}\p{N}]/gu, '');
  const HALLUCINATIONS = /^(suscribete|suscribanse|subtitulosrealizadosporlacomunidaddeamaraorg|graciasporver|graciasporverelvideo|amaraorg)$/;
  const maxWordDur = w => Math.min(1.6, Math.max(0.5, 0.2 + 0.08 * norm(w).length));
  function cleanWords(input) {
    let ws = (input || []).filter(w => w && isFinite(w.start) && isFinite(w.end) && String(w.w).trim())
      .map(w => ({ ...w, end: Math.max(w.end, w.start) })).sort((a, b) => a.start - b.start || a.end - b.end);
    // Duplicates: same word, overlapping in time for most of the shorter one.
    const out = [];
    for (const w of ws) {
      const dup = out.slice(-3).find(p => norm(p.w) === norm(w.w) && Math.min(p.end, w.end) - Math.max(p.start, w.start) >= 0.6 * Math.min(p.end - p.start, w.end - w.start) - 0.02);
      if (!dup) { out.push(w); continue; }
      if (w.end - w.start < dup.end - dup.start) out[out.indexOf(dup)] = w;
    }
    ws = out.sort((a, b) => a.start - b.start);
    // Hallucinations: a stock phrase that is unnaturally long, or alone between pauses.
    ws = ws.filter((w, i) => {
      if (!HALLUCINATIONS.test(norm(w.w))) return true;
      const before = i ? w.start - ws[i - 1].end : Infinity, after = i + 1 < ws.length ? ws[i + 1].start - w.end : Infinity;
      return !(w.end - w.start > 1.5 || (before > 1 && after > 1));
    });
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i], next = ws[i + 1], prev = ws[i - 1];
      if (next && next.start < w.end) w.end = Math.max(w.start + 0.05, next.start);
      const max = maxWordDur(w.w);
      if (w.end - w.start <= max) continue;
      const gapAfter = next ? next.start - w.end : Infinity, gapBefore = prev ? w.start - prev.end : Infinity;
      if (gapAfter < 0.4 && gapBefore >= gapAfter) w.start = Math.max(prev ? prev.end : 0, w.end - max); // speech resumes right after: the word is at the end
      else w.end = w.start + max;
    }
    return ws;
  }

  function groupCaptions(words, maxWords) {
    words = cleanWords(words);
    const groups = [];
    let cur = [];
    const flush = () => { if (cur.length) groups.push(cur); cur = []; };
    words.forEach((w, i) => {
      const next = words[i + 1];
      cur.push(w);
      const len = w.end - cur[0].start, gap = next ? next.start - w.end : 0;
      if (cur.length >= maxWords || /[.!?…]$/.test(w.w) || (/[,;:]$/.test(w.w) && cur.length >= 2) || gap > 0.7 || len > 3.2) flush();
    });
    flush();
    return groups.map((g, i) => {
      const start = g[0].start, nextStart = groups[i + 1] ? groups[i + 1][0].start : Infinity;
      let end = Math.max(g[g.length - 1].end, start + 0.5) + 0.25;
      end = Math.max(start + 0.2, Math.min(end, nextStart));
      return { start, end, words: g.map(w => ({ ...w })), text: g.map(w => w.w).join(' ') };
    });
  }

  // Corrected line text -> words spread over [start, end] in proportion to their length.
  function retimeWords(text, start, end) {
    const toks = String(text).trim().split(/\s+/).filter(Boolean);
    const weight = toks.reduce((s, w) => s + w.length + 1, 0) || 1;
    let t = start;
    return toks.map(w => { const d = (end - start) * (w.length + 1) / weight; const o = { w, start: t, end: t + d }; t += d; return o; });
  }

  // "Curso de IA: Módulo 3" -> "curso-de-ia-modulo-3"
  function slugify(text, max = 40) {
    const s = String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return (s.slice(0, max).replace(/-+$/, '')) || 'clip';
  }
  // {source}_{number}_{title}_{format}.mp4
  function clipFileName(sourceName, n, title, format) {
    return `${slugify(sourceName, 30)}_${String(n).padStart(2, '0')}_${slugify(title, 40)}_${String(format).replace(':', 'x')}.mp4`;
  }

  return { cleanWords, groupCaptions, retimeWords, slugify, clipFileName, mergeRanges, subtractRanges, parseTime, formatTime, validateRange, validateManual, splitManual, splitCount, splitFixed, splitByDuration, cutCandidates, split, MIN_CLIP };
});
