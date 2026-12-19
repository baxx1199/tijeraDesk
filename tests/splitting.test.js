const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../renderer/lib/splitting.js');

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const durations = clips => clips.map(c => c.end - c.start);
const contiguous = (clips, start, end) => {
  near(clips[0].start, start);
  near(clips[clips.length - 1].end, end);
  for (let i = 1; i < clips.length; i++) near(clips[i].start, clips[i - 1].end);
};
// Words every 0.4 s; a sentence ends (with a 0.6 s pause) every `every` seconds.
function speech(from, to, every) {
  const words = [];
  for (let t = from; t < to - 0.4; t += 0.4) {
    const end = t + 0.3;
    const boundary = Math.floor((t + 0.4) / every) > Math.floor(t / every);
    words.push({ w: boundary ? 'fin.' : 'palabra', start: t, end });
    if (boundary) t += 0.6;
  }
  return words;
}

test('parseTime accepts HH:MM:SS, MM:SS, seconds and decimals', () => {
  assert.equal(S.parseTime('1:10:00'), 4200);
  assert.equal(S.parseTime('40:00'), 2400);
  assert.equal(S.parseTime('90'), 90);
  assert.equal(S.parseTime('00:01:02.5'), 62.5);
  assert.equal(S.parseTime('00:01:02,5'), 62.5);
  assert.ok(Number.isNaN(S.parseTime('1:75')));
  assert.ok(Number.isNaN(S.parseTime('abc')));
  assert.ok(Number.isNaN(S.parseTime('')));
  assert.equal(S.formatTime(4200), '01:10:00');
  assert.equal(S.formatTime(62.54, true), '00:01:02.5');
});

test('range validation', () => {
  assert.equal(S.validateRange({ start: 0, end: 60 }, 120), null);
  assert.match(S.validateRange({ start: 50, end: 40 }, 120), /anterior/);
  assert.match(S.validateRange({ start: 0, end: 200 }, 120), /final del video/);
  assert.match(S.validateRange({ start: -1, end: 10 }, 120), /inicio del video/);
});

test('manual: valid chapters are sorted and kept', () => {
  const r = S.split({ mode: 'manual', parts: [{ start: 600, end: 900 }, { start: 0, end: 600 }] }, 3 * 3600);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.clips.map(c => c.start), [0, 600]);
});

test('manual: overlap, inverted, out of bounds and invalid times are reported per part', () => {
  const errs = S.validateManual([
    { start: 0, end: 100 },
    { start: 90, end: 200 },         // overlaps part 1
    { start: 300, end: 250 },        // end before start
    { start: 100, end: 99999 },      // after the end
    { start: NaN, end: 10 }          // unparsable
  ], 3600);
  const byIndex = i => errs.filter(e => e.index === i).map(e => e.message).join(' ');
  assert.match(byIndex(1), /solapa/i);
  assert.match(byIndex(2), /posterior/);
  assert.match(byIndex(3), /final del video/);
  assert.match(byIndex(4), /no válido/);
  assert.equal(byIndex(0), '');
  assert.equal(S.validateManual([], 10)[0].index, -1);
});

test('count: N equal parts over the selected range', () => {
  const r = S.split({ mode: 'count', count: 4, useRange: true, range: { start: 2400, end: 4200 } }, 3 * 3600);
  assert.equal(r.clips.length, 4);
  durations(r.clips).forEach(d => near(d, 450));
  contiguous(r.clips, 2400, 4200);
  assert.equal(S.split({ mode: 'count', count: 0 }, 100).errors.length, 1);
  assert.equal(S.split({ mode: 'count', count: 500 }, 100).errors.length, 1);
});

test('fixed: exact pieces, the shorter last piece is flagged and can be dropped', () => {
  const keep = S.split({ mode: 'fixed', fixed: 45, keepPartial: true }, 100);
  assert.deepEqual(durations(keep.clips), [45, 45, 10]);
  assert.equal(keep.clips[2].partial, true);
  const drop = S.split({ mode: 'fixed', fixed: 45, keepPartial: false }, 100);
  assert.equal(drop.clips.length, 2);
  near(drop.droppedPartial.start, 90);
  const exact = S.split({ mode: 'fixed', fixed: 25, keepPartial: true }, 100);
  assert.equal(exact.clips.length, 4);
  assert.ok(!exact.clips.some(c => c.partial));
});

test('range: every clip within [min, max] and cuts land in pauses after sentences', () => {
  const words = speech(0, 600, 13);
  const r = S.split({ mode: 'range', min: 30, max: 60 }, 600, words);
  assert.deepEqual(r.errors, []);
  contiguous(r.clips, 0, 600);
  for (const d of durations(r.clips)) assert.ok(d >= 30 - 1e-6 && d <= 60 + 1e-6, `duración ${d}`);
  // Each cut sits between a sentence-ending word and the next word, never inside a word.
  for (const c of r.clips.slice(0, -1)) {
    const inside = words.find(w => c.end > w.start && c.end < w.end);
    assert.equal(inside, undefined, `corte a mitad de palabra en ${c.end}`);
    const before = words.filter(w => w.end <= c.end).pop();
    assert.equal(before.w, 'fin.');
  }
  assert.ok(r.usedPauses > 0);
});

test('range: works without a transcript and on a sub-range', () => {
  const r = S.split({ mode: 'range', min: 30, max: 45, useRange: true, range: { start: 2400, end: 2700 } }, 3600, []);
  contiguous(r.clips, 2400, 2700);
  for (const d of durations(r.clips)) assert.ok(d >= 30 && d <= 45 + 1e-6);
  assert.ok(r.warnings.some(w => /Sin transcripción/.test(w)));
});

test('range: a short tail is absorbed or re-split, never left below the minimum when avoidable', () => {
  const absorbed = S.splitByDuration({ start: 0, end: 70 }, 30, 70, []);
  assert.equal(absorbed.clips.length, 1);
  const resplit = S.splitByDuration({ start: 0, end: 125 }, 30, 60, []);
  for (const d of durations(resplit.clips)) assert.ok(d >= 30 - 1e-6 && d <= 60 + 1e-6, `duración ${d}`);
  contiguous(resplit.clips, 0, 125);
  const tooShort = S.splitByDuration({ start: 0, end: 20 }, 30, 60, []);
  assert.equal(tooShort.clips.length, 1);
  assert.equal(tooShort.clips[0].short, true);
  assert.equal(S.splitByDuration({ start: 0, end: 100 }, 60, 30, []).errors.length, 1);
});

test('transcript coverage: only the missing parts are transcribed again', () => {
  assert.deepEqual(S.mergeRanges([{ start: 50, end: 60 }, { start: 0, end: 10 }, { start: 9, end: 20 }]), [{ start: 0, end: 20 }, { start: 50, end: 60 }]);
  assert.deepEqual(S.subtractRanges([{ start: 0, end: 100 }], [{ start: 20, end: 40 }, { start: 60, end: 120 }]), [{ start: 0, end: 20 }, { start: 40, end: 60 }]);
  assert.deepEqual(S.subtractRanges([{ start: 10, end: 30 }], [{ start: 0, end: 100 }]), []);
  assert.deepEqual(S.subtractRanges([{ start: 10, end: 30 }], []), [{ start: 10, end: 30 }]);
});

test('captions: lines respect the word limit and break at sentence ends', () => {
  const words = 'Hola a todos. Hoy vamos a aprender qué es un prompt y cómo se escribe'.split(' ').map((w, i) => ({ w, start: i * 0.4, end: i * 0.4 + 0.3 }));
  const lines = S.groupCaptions(words, 4);
  assert.equal(lines[0].text, 'Hola a todos.');
  lines.forEach(l => assert.ok(l.words.length <= 4));
  for (let i = 1; i < lines.length; i++) assert.ok(lines[i].start >= lines[i - 1].end - 1e-9, 'líneas solapadas');
  assert.equal(lines.flatMap(l => l.words).length, words.length);
});

test('retimeWords spreads corrected text over the line', () => {
  const r = S.retimeWords('Qué es un prompt', 10, 12);
  assert.equal(r.length, 4);
  near(r[0].start, 10); near(r[3].end, 12);
  for (let i = 1; i < r.length; i++) near(r[i].start, r[i - 1].end);
});

test('file names follow {source}_{nn}_{title}_{format}.mp4', () => {
  assert.equal(S.clipFileName('Curso IA', 3, '¿Qué es un prompt?', '9:16'), 'curso-ia_03_que-es-un-prompt_9x16.mp4');
  assert.equal(S.clipFileName('Gameplay: Élden Ring!!', 12, '', '16:9'), 'gameplay-elden-ring_12_clip_16x9.mp4');
  assert.ok(S.slugify('a'.repeat(80)).length <= 40);
});

test('cleanWords: repairs the Whisper timings seen in real transcripts', () => {
  const W = (w, start, end) => ({ w, start, end });
  const c = S.cleanWords([
    W('tan', 22.38, 22.58), W('como', 22.88, 23.0), W('él.', 23.12, 25.86), W('¡Auch!', 26.46, 27.2),       // stretched over a pause
    W('Caotik.', 96.46, 98.44), W('¡Suscríbete!', 147.78, 149.98), W('caótico!', 165.32, 166.76),            // isolated hallucination
    W('cosas', 316.9, 317.3), W('¡Me', 318.32, 327.94), W('hace', 327.94, 328.26),                          // stretched before speech
    W('Lo', 565.3, 565.72), W('Lo', 565.32, 565.72), W('sé.', 565.72, 566.28), W('sé.', 565.72, 566.24),   // seam duplicates
    W('¡Gayor!', 88.28, 100.24), W('¡Que', 88.36, 88.56),                                                   // overlaps the next word
  ]);
  const get = w => c.filter(x => x.w === w);
  assert.ok(get('él.')[0].end - 23.12 <= 0.6, 'end-of-sentence word cut after it is said');
  assert.equal(get('¡Suscríbete!').length, 0);
  assert.ok(Math.abs(get('¡Me')[0].end - 327.94) < 1e-6 && get('¡Me')[0].start > 327);
  assert.equal(get('Lo').length, 1); assert.equal(get('sé.').length, 1);
  assert.ok(get('¡Gayor!')[0].end <= 88.36 + 1e-9);
  for (let i = 1; i < c.length; i++) assert.ok(c[i].start >= c[i - 1].end - 1e-9, 'no overlaps');
  assert.ok(c.every(w => w.end - w.start <= 1.6 + 1e-9));
  // A real "suscríbete" inside speech stays.
  assert.equal(S.cleanWords([W('dale', 1, 1.3), W('y', 1.3, 1.4), W('suscríbete', 1.4, 2.1), W('ya', 2.1, 2.3)]).length, 4);
});

test('captions never keep one stretched word on screen', () => {
  const lines = S.groupCaptions([{ w: 'Hola', start: 0, end: 0.4 }, { w: '¡Ah!', start: 100.56, end: 129.84 }, { w: 'Bien.', start: 130.2, end: 130.6 }], 4);
  assert.ok(lines.every(l => l.end - l.start < 2.5), JSON.stringify(lines.map(l => [l.text, l.start, l.end])));
});
