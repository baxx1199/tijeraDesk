const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../renderer/lib/sharp-ops.js');
const { toOpenAI, stripThinking } = (() => {
  // sharp.js needs Electron; load only its pure helpers with stubs.
  const Module = require('node:module'), orig = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { ipcMain: { handle() {} }, app: { getPath: () => '.' }, safeStorage: {} };
    return orig.call(this, req, ...rest);
  };
  try { return require('../sharp.js'); } finally { Module._load = orig; }
})();

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const ASSETS = {
  v1: { id: 'v1', kind: 'video', name: 'charla', duration: 60 },
  img: { id: 'img', kind: 'image', name: 'logo', duration: 0 },
  mus: { id: 'mus', kind: 'audio', name: 'musica', duration: 120 },
};
let n = 0;
const ctx = {
  asset: id => ASSETS[id] || null,
  nid: p => p + (++n),
  visualBase: a => ({ assetId: a.id, in: 0, out: a.kind === 'video' ? a.duration : 4, speed: 1, volume: 1, filter: 'original', adj: { b: 1, c: 1, s: 1 } }),
  timelineWords: st => O.timelineWords(st, { v1: { words: [{ w: 'Hola', start: 1, end: 1.4 }, { w: 'mundo.', start: 1.5, end: 2 }, { w: 'Adiós.', start: 30, end: 30.5 }] } }),
  groupWords: (words) => [{ id: 'k1', start: words[0].start, dur: 1, words, text: words.map(w => w.w).join(' ') }],
};
const clip = (id, inn, out, extra = {}) => ({ id, assetId: 'v1', in: inn, out, speed: 1, volume: 1, filter: 'original', adj: { b: 1, c: 1, s: 1 }, tf: { x: 0.5, y: 0.5, s: 1, r: 0 }, ...extra });
const base = () => ({ aspect: '16:9', clips: [clip('a', 0, 10), clip('b', 20, 30)], overlays: [], texts: [], captions: [], audio: [] });

test('a proposal builds a short: format, cut, text with animation, transition, music with fades', () => {
  const st = O.apply(base(), [
    { op: 'formato', aspecto: '9:16' },
    { op: 'texto', texto: '¡Suscríbete!', inicio: 2, duracion: 3, estilo: 'titulo', y: 0.7, entrada: 'pop', entrada_dur: 0.4, continuo: 'pulse' },
    { op: 'transicion', despues_de: 'a', tipo: 'circleopen', duracion: 0.6 },
    { op: 'agregar_audio', archivo: 'mus', volumen: 0.2, subir: 2, bajar: 3, hasta: 19 },
    { op: 'agregar_clip', archivo: 'img', capa: 'encima', inicio: 1, duracion: 5, x: 0.8, y: 0.2, escala: 0.25, entrada: 'slideL', salida: 'slideR' },
  ], ctx);
  assert.equal(st.aspect, '9:16');
  assert.equal(st.texts[0].fx.in.type, 'pop'); near(st.texts[0].fx.in.dur, 0.4); assert.equal(st.texts[0].fx.loop.type, 'pulse');
  assert.deepEqual(st.clips[0].trans, { type: 'circleopen', dur: 0.6 });
  assert.equal(st.audio[0].fadeIn, 2); assert.equal(st.audio[0].fadeOut, 3); near(st.audio[0].out, 19);
  assert.equal(st.overlays[0].fx.out.type, 'slideR'); near(st.overlays[0].out, 5);
  assert.equal(O.checkLength(base(), st), null);
});

test('proposals are all-or-nothing and say which operation failed and why', () => {
  const before = base();
  assert.throws(() => O.apply(before, [{ op: 'formato', aspecto: '9:16' }, { op: 'eliminar', id: 'zzz' }], ctx), e => e.index === 1 && /no existe/.test(e.message));
  assert.equal(before.aspect, '16:9'); // the input is never modified
  assert.throws(() => O.apply(before, [{ op: 'recortar', id: 'a', desde: 5, hasta: 90 }], ctx), /fuera de rango/);
  assert.throws(() => O.apply(before, [{ op: 'transicion', despues_de: 'b', tipo: 'fade' }], ctx), /último clip/);
  assert.throws(() => O.apply(before, [{ op: 'animar', id: 'a', entrada: 'volar' }], ctx), /no existe/);
  assert.throws(() => O.apply(before, [{ op: 'texto', texto: 'x', inicio: 0, duracion: 2, color: 'rojo' }], ctx), /#rrggbb/);
  assert.throws(() => O.apply(before, [{ op: 'inventada' }], ctx), /no existe/);
});

test('quitar_tramo removes a range across clips and moves later texts and subtitles back', () => {
  const st0 = base();
  st0.texts.push({ id: 't1', text: 'después', start: 15, dur: 2, track: 0 });
  st0.captions.push({ id: 'k', start: 16, dur: 1, text: 'hola', words: [{ w: 'hola', start: 16, end: 16.5 }] });
  // Timeline: a = 0–10, b = 10–20. Remove 8–12: a keeps 0–8, b loses its first 2 s.
  const st = O.apply(st0, [{ op: 'quitar_tramo', inicio: 8, fin: 12 }], ctx);
  near(st.clips[0].out, 8); near(st.clips[1].in, 22);
  near(O.total(st), 16);
  near(st.texts[0].start, 11); near(st.captions[0].start, 12); near(st.captions[0].words[0].start, 12);
  // A range inside one clip splits it in two.
  const mid = O.apply(base(), [{ op: 'quitar_tramo', inicio: 3, fin: 5 }], ctx);
  assert.equal(mid.clips.length, 3); near(mid.clips[0].out, 3); near(mid.clips[1].in, 5); near(O.total(mid), 18);
});

test('dividir, mover and eliminar on the main track', () => {
  const st = O.apply(base(), [{ op: 'dividir', tiempo: 4 }, { op: 'mover', id: 'b', posicion: 0 }], ctx);
  assert.deepEqual(st.clips.map(c => [c.in, c.out]), [[20, 30], [0, 4], [4, 10]]);
  assert.throws(() => O.apply(base(), [{ op: 'dividir', tiempo: 10.05 }], ctx), /borde|no hay/);
  const del = O.apply(base(), [{ op: 'eliminar', id: 'a' }], ctx);
  assert.equal(del.clips.length, 1);
});

test('length limit: vertical up to 3 min, horizontal up to 10 min, only when the proposal grows the video', () => {
  const long = { ...base(), clips: [clip('a', 0, 60), clip('b', 0, 60), clip('c', 0, 60), clip('d', 0, 60)] };
  const vertical = O.apply(long, [{ op: 'formato', aspecto: '9:16' }], ctx);
  assert.equal(O.checkLength(long, vertical), null); // 240 s but not longer than before: allowed
  const grown = O.apply(vertical, [{ op: 'agregar_clip', archivo: 'v1', capa: 'video' }], ctx);
  assert.match(O.checkLength(vertical, grown), /máximo en 9:16 es 180/);
  const ok = O.apply(base(), [{ op: 'agregar_clip', archivo: 'v1', capa: 'video' }], ctx);
  assert.equal(O.checkLength(base(), ok), null);
});

test('timeline transcript follows trims and order; subtitles come from it', () => {
  const st = O.apply(base(), [{ op: 'mover', id: 'b', posicion: 0 }], ctx);
  const words = O.timelineWords(st, { v1: { words: [{ w: 'Hola', start: 1, end: 1.4 }, { w: 'tarde.', start: 25, end: 25.5 }] } });
  // b (20–30) is first now: its word at 25 s plays at 5 s; a (0–10) starts at 10 s.
  assert.deepEqual(words.map(w => [w.w, w.start]), [['tarde.', 5], ['Hola', 11]]);
  assert.deepEqual(O.sentences(words), ['[5–5.5] tarde.', '[11–11.4] Hola']);
  const subs = O.apply(base(), [{ op: 'subtitulos' }], ctx);
  assert.equal(subs.captions.length, 1);
});

test('summary and descriptions read like the editor', () => {
  const st = O.apply(base(), [{ op: 'transicion', despues_de: 'a', tipo: 'fade', duracion: 1 }], ctx);
  const s = O.summary(st, ctx.asset, { descripcion: 'Curso de IA' });
  assert.equal(s.pista_video[0].transicion_al_siguiente, 'fade 1s');
  near(s.duracion_total, 19);
  assert.equal(s.contexto.descripcion, 'Curso de IA');
  assert.equal(O.describe({ op: 'quitar_tramo', inicio: 3, fin: 5.5 }, st, ctx.asset), 'Quitar el tramo 3,0 s–5,5 s');
  assert.match(O.describe({ op: 'animar', id: 'a', entrada: 'slideL' }, st, ctx.asset), /Animar «charla»: entrada → desde la izquierda/);
});

test('tool schemas are valid JSON Schema objects and the system prompt is stable', () => {
  for (const t of O.TOOLS) { assert.equal(t.input_schema.type, 'object'); assert.ok(t.description.length > 10); }
  assert.ok(O.SYSTEM.includes('proponer_cambios'));
  assert.equal(O.SYSTEM, require('../renderer/lib/sharp-ops.js').SYSTEM);
});

test('OpenRouter: tool calls, tool results and images are translated to chat/completions', () => {
  const msgs = toOpenAI([{ type: 'text', text: 'sys' }], [
    { role: 'user', content: [{ type: 'text', text: 'hola' }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: '...', signature: 's' }, { type: 'text', text: 'miro' }, { type: 'tool_use', id: 'tu1', name: 'ver_fotogramas', input: { tiempos: [1] } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: '1 s' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAA' } }] }] },
  ]);
  assert.equal(msgs[0].role, 'system');
  assert.equal(msgs[2].tool_calls[0].function.name, 'ver_fotogramas');
  assert.equal(msgs[2].content, 'miro');
  assert.deepEqual(msgs[3], { role: 'tool', tool_call_id: 'tu1', content: '1 s' });
  assert.equal(msgs[4].content[0].image_url.url, 'data:image/jpeg;base64,AAA');
  const stripped = stripThinking([{ role: 'assistant', content: [{ type: 'thinking' }, { type: 'text', text: 'x' }] }]);
  assert.deepEqual(stripped[0].content, [{ type: 'text', text: 'x' }]);
});
