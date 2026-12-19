// Sharp's editing vocabulary: the tools the model sees, the system prompt, and the operations of a
// proposal applied to a copy of the project. Pure functions (no DOM), shared by the editor and tests.
// A proposal is applied all-or-nothing: the first invalid operation throws an OpError and the
// project is left untouched.
(function (root, factory) {
  const api = factory(root.TijeraFX || (typeof require === 'function' ? require('./effects.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TijeraSharpOps = api;
})(typeof self !== 'undefined' ? self : this, function (FX) {
  const LIMITS = { over: 8, text: 3, audio: 5 };
  const MAX_LEN = { '16:9': 600, '1:1': 600, '9:16': 180 };
  const STYLES = { titulo: 0.11, subtitulo: 0.055, neon: 0.09, maquina: 0.06 };
  const STYLE_COLOR = { titulo: '#ffffff', subtitulo: '#ffffff', neon: '#7ef2e4', maquina: '#f2d36b' };
  const IN = FX.IN.map(x => x[0]), OUT = FX.OUT.map(x => x[0]), LOOP = FX.LOOP.map(x => x[0]), TRANS = FX.TRANS.map(x => x[0]);
  const r2 = v => Math.round(v * 100) / 100;

  class OpError extends Error { constructor(index, op, message) { super(message); this.index = index; this.op = op; } }

  /* ---------- Model-facing definitions (kept byte-stable: they are part of the cached prefix) ---------- */
  const SYSTEM = `Eres Sharp, el asistente de edición de video de Tijera, un editor de escritorio parecido a CapCut. Hablas con el usuario en su idioma (normalmente español), de forma breve, cálida y concreta.

Cómo trabajas:
- Antes de una edición grande (montar un video, hacer un short, decidir textos o imágenes según el tema), asegúrate de tener contexto: de qué trata el video, el guion si existe, el público, el formato (vertical 9:16 o horizontal 16:9), la duración objetivo y el tono. Mira primero lo que ya sabes (ver_proyecto incluye el contexto guardado) y la transcripción; si aún falta algo importante, pregúntalo en un solo mensaje corto con las preguntas numeradas. Guarda lo que te diga con guardar_contexto.
- Para pedidos pequeños y claros (corta aquí, anima este logo, sube la música) no pidas contexto: actúa.
- Mira el estado actual con ver_proyecto al empezar cada pedido: el usuario también edita a mano.
- Usa la transcripción (transcribir, ver_transcripcion) para encontrar momentos por lo que se dice, y ver_fotogramas para ver lo que hay en pantalla. Basa los tiempos en esos datos; no los inventes.
- Todos los cambios se hacen con proponer_cambios, en una sola propuesta por pedido. El usuario ve la propuesta aplicada en la vista previa y la aprueba o la rechaza; nada queda hecho hasta que la aprueba. Nunca digas que algo está hecho antes de recibir la aprobación.
- Si una operación es inválida, el resultado te dice cuál y por qué: corrige y vuelve a proponer.
- Si el usuario rechaza, lee su comentario y propone otra cosa o pregunta.

Reglas del editor:
- Tiempos en segundos. "inicio", "tiempo" y "duracion" son de la línea de tiempo; "desde" y "hasta" son del archivo original.
- La pista de video (capa "video") es una secuencia: los clips van uno tras otro, sin huecos. Una transición superpone el final de un clip con el inicio del siguiente y acorta el video en lo que dura.
- Capa "encima": imágenes o videos sobre la pista de video, con x e y del centro del elemento (0 a 1) y escala (1 = tan grande como el cuadro).
- Textos: estilos titulo, subtitulo, neon y maquina; x e y del centro (0 a 1); tamano es una fracción del lado corto del cuadro (0.04 a 0.16).
- Animaciones. Entrada: fade, slideL (entra desde la izquierda), slideR, slideU (desde arriba), slideD (desde abajo), rise, zoom, pop, type (solo textos, efecto máquina de escribir). Salida: fade, slideL (sale hacia la izquierda), slideR, slideU, slideD, sink, zoom. Continua: pulse, float. Cada una con su duración en segundos.
- Transiciones: fade, fadeblack, fadewhite, slideleft, slideright, slideup, slidedown, wipeleft, wiperight, circleopen, zoomin, pixelize.
- Volumen gradual: "subir" (segundos para entrar desde silencio) y "bajar" (segundos para desaparecer al final).
- Duración máxima del video: 10 minutos en horizontal o cuadrado, 3 minutos en vertical.
- En vertical, deja los textos entre y=0.15 y y=0.8 para que la interfaz de las apps no los tape.

Criterio de edición para redes: un gancho en los primeros 3 segundos, sin silencios largos ni repeticiones, textos cortos que refuercen lo que se dice, pocas animaciones y con intención, y la música por debajo de la voz (volumen 0.15 a 0.3). Usa las imágenes, logos y música de la biblioteca cuando encajen con el tema. Puedes crear textos; no puedes generar imágenes nuevas.

Al hacer una propuesta, explica en 1 a 3 frases qué cambia y por qué.`;

  const anim = {
    entrada: { type: 'string', enum: IN, description: 'Animación de entrada' }, entrada_dur: { type: 'number', description: 'Segundos' },
    salida: { type: 'string', enum: OUT, description: 'Animación de salida' }, salida_dur: { type: 'number' },
    continuo: { type: 'string', enum: LOOP, description: 'Efecto continuo' }, continuo_dur: { type: 'number', description: 'Segundos por ciclo' },
  };
  const TOOLS = [
    { name: 'ver_proyecto', description: 'Estado actual del proyecto: formato, duración, clips de la pista de video, capas encima, textos, audio, subtítulos (con ids y tiempos) y el contexto guardado.', input_schema: { type: 'object', properties: {} } },
    { name: 'ver_biblioteca', description: 'Archivos de la biblioteca del espacio (videos, imágenes, logos, música) con id, tipo, duración y tamaño.', input_schema: { type: 'object', properties: {} } },
    { name: 'ver_archivo', description: 'Muestra una imagen en miniatura de un archivo de la biblioteca para saber qué contiene.', input_schema: { type: 'object', properties: { archivo: { type: 'string', description: 'id del archivo' } }, required: ['archivo'] } },
    { name: 'transcribir', description: 'Transcribe la voz de un video o audio de la biblioteca (local, puede tardar varios minutos la primera vez) y devuelve las frases con sus tiempos en el archivo original.', input_schema: { type: 'object', properties: { archivo: { type: 'string' } }, required: ['archivo'] } },
    { name: 'ver_transcripcion', description: 'Lo que se dice en la línea de tiempo actual, por frases, con tiempos de la línea de tiempo. Solo incluye archivos ya transcritos.', input_schema: { type: 'object', properties: { desde: { type: 'number' }, hasta: { type: 'number' } } } },
    { name: 'ver_fotogramas', description: 'Imágenes de la vista previa en los momentos indicados de la línea de tiempo (máximo 6).', input_schema: { type: 'object', properties: { tiempos: { type: 'array', items: { type: 'number' }, maxItems: 6 } }, required: ['tiempos'] } },
    { name: 'guardar_contexto', description: 'Guarda el contexto del video que da el usuario. Solo los campos que cambian.', input_schema: { type: 'object', properties: {
      descripcion: { type: 'string' }, guion: { type: 'string' }, publico: { type: 'string' }, formato: { type: 'string' }, duracion_objetivo: { type: 'string' }, tono: { type: 'string' }, notas: { type: 'string' } } } },
    { name: 'proponer_cambios', description: 'Propone un conjunto de cambios. Se aplican en la vista previa y el usuario los aprueba o rechaza. Se ejecutan en orden; si una operación es inválida no se aplica ninguna.',
      input_schema: { type: 'object', required: ['resumen', 'operaciones'], properties: {
        resumen: { type: 'string', description: 'Una frase con lo que cambia' },
        operaciones: { type: 'array', minItems: 1, items: { type: 'object', required: ['op'], properties: {
          op: { type: 'string', enum: ['formato', 'agregar_clip', 'recortar', 'quitar_tramo', 'dividir', 'eliminar', 'mover', 'texto', 'editar_texto', 'animar', 'transicion', 'volumen', 'velocidad', 'posicion', 'agregar_audio', 'subtitulos'],
            description: 'formato{aspecto} · agregar_clip{archivo, capa, desde?, hasta?, posicion?, inicio?, x?, y?, escala?, volumen?} · recortar{id, desde, hasta} · quitar_tramo{inicio, fin}: corta ese tramo de la pista de video y adelanta lo que viene después · dividir{tiempo} · eliminar{id} · mover{id, inicio | posicion} · texto{texto, inicio, duracion, estilo?, color?, tamano?, x?, y?, fondo?} · editar_texto{id, …} · animar{id, entrada?, salida?, continuo? con sus _dur} · transicion{despues_de, tipo, duracion?} · volumen{id, volumen?, subir?, bajar?} · velocidad{id, velocidad} · posicion{id, x?, y?, escala?, rotacion?} · agregar_audio{archivo, inicio?, desde?, hasta?, volumen?, subir?, bajar?} · subtitulos{palabras_por_linea?}: crea los subtítulos desde la transcripción. texto y agregar_clip aceptan también los campos de animar.' },
          id: { type: 'string', description: 'id del elemento (de ver_proyecto)' },
          archivo: { type: 'string', description: 'id de un archivo de la biblioteca' },
          capa: { type: 'string', enum: ['video', 'encima'] },
          aspecto: { type: 'string', enum: ['16:9', '9:16', '1:1'] },
          desde: { type: 'number' }, hasta: { type: 'number' }, inicio: { type: 'number' }, fin: { type: 'number' }, tiempo: { type: 'number' }, duracion: { type: 'number' },
          posicion: { type: 'integer', description: 'Índice en la pista de video, desde 0' },
          despues_de: { type: 'string', description: 'id del clip de la pista de video tras el que va la transición' },
          tipo: { type: 'string', enum: ['none', ...TRANS] },
          texto: { type: 'string' }, estilo: { type: 'string', enum: Object.keys(STYLES) }, color: { type: 'string', description: '#rrggbb' },
          tamano: { type: 'number' }, fondo: { type: 'boolean' },
          x: { type: 'number' }, y: { type: 'number' }, escala: { type: 'number' }, rotacion: { type: 'number' },
          volumen: { type: 'number', description: '0 a 2 (1 = original)' }, subir: { type: 'number' }, bajar: { type: 'number' },
          velocidad: { type: 'number' }, palabras_por_linea: { type: 'integer' },
          ...anim,
        } } },
      } } },
  ];

  /* ---------- Helpers ---------- */
  const clipDur = c => (c.out - c.in) / c.speed;
  const spanOf = (kind, it) => kind === 'audio' ? { start: it.start, dur: it.out - it.in } : kind === 'over' ? { start: it.start, dur: clipDur(it) } : { start: it.start, dur: it.dur };
  const LIST = { over: 'overlays', text: 'texts', audio: 'audio', cap: 'captions' };
  function freeTrack(st, kind, start, dur, except) {
    for (let t = 0; t < LIMITS[kind]; t++) {
      const busy = st[LIST[kind]].some(o => o !== except && (o.track || 0) === t && start < spanOf(kind, o).start + spanOf(kind, o).dur - 1e-3 && spanOf(kind, o).start < start + dur - 1e-3);
      if (!busy) return t;
    }
    return -1;
  }
  const mainLayout = st => FX.layout(st.clips.map(clipDur), st.clips.map(c => c.trans));
  const total = st => Math.max(mainLayout(st).total, ...st.overlays.map(o => o.start + clipDur(o)), ...st.texts.map(x => x.start + x.dur),
    ...st.captions.map(x => x.start + x.dur), ...st.audio.map(a => a.start + a.out - a.in), 0);
  function find(st, id) {
    for (const [kind, list] of [['main', st.clips], ['over', st.overlays], ['text', st.texts], ['audio', st.audio], ['cap', st.captions]]) {
      const it = list.find(x => x.id === id);
      if (it) return { kind, it, list };
    }
    return null;
  }
  function applyFx(it, o) {
    if (o.entrada == null && o.salida == null && o.continuo == null) return;
    const fx = it.fx ? JSON.parse(JSON.stringify(it.fx)) : FX.empty();
    if (o.entrada != null) fx.in = { type: o.entrada, dur: o.entrada_dur > 0 ? o.entrada_dur : FX.DEFAULTS.in };
    if (o.salida != null) fx.out = { type: o.salida, dur: o.salida_dur > 0 ? o.salida_dur : FX.DEFAULTS.out };
    if (o.continuo != null) fx.loop = { type: o.continuo, dur: o.continuo_dur > 0 ? o.continuo_dur : FX.DEFAULTS.loop };
    it.fx = fx; it.anim = 'none';
  }

  // Applies the operations to a deep copy of st = { aspect, clips, overlays, texts, captions, audio }.
  // ctx: { asset(id) -> { id, kind, name, duration } | null, nid(prefix), visualBase(asset), timelineWords?(state), groupWords?(words, n) }
  function apply(st0, ops, ctx) {
    const st = JSON.parse(JSON.stringify(st0));
    ops.forEach((o, i) => {
      const fail = msg => { throw new OpError(i, o && o.op, msg); };
      if (!o || typeof o !== 'object' || !o.op) fail('falta "op".');
      const num = (k, min, max, opt) => {
        const v = o[k];
        if (v == null) { if (opt) return undefined; fail(`falta "${k}".`); }
        if (typeof v !== 'number' || !isFinite(v)) fail(`"${k}" debe ser un número.`);
        if (v < min - 1e-9 || v > max + 1e-9) fail(`"${k}" = ${v} está fuera de rango (${min} a ${r2(max)}).`);
        return v;
      };
      const item = (kinds, label) => {
        const f = find(st, o.id);
        if (!f) fail(`no existe un elemento con id "${o.id}". Usa ver_proyecto.`);
        if (kinds && !kinds.includes(f.kind)) fail(`"${o.id}" no es ${label}.`);
        return f;
      };
      const asset = (kinds) => {
        const a = ctx.asset(o.archivo);
        if (!a) fail(`no existe el archivo "${o.archivo}" en la biblioteca. Usa ver_biblioteca.`);
        if (!kinds.includes(a.kind)) fail(`"${a.name}" es ${a.kind}, aquí hace falta ${kinds.join(' o ')}.`);
        return a;
      };
      const checkFx = () => {
        if (o.entrada != null && !IN.includes(o.entrada)) fail(`entrada "${o.entrada}" no existe.`);
        if (o.salida != null && !OUT.includes(o.salida)) fail(`salida "${o.salida}" no existe.`);
        if (o.continuo != null && !LOOP.includes(o.continuo)) fail(`continuo "${o.continuo}" no existe.`);
        for (const k of ['entrada_dur', 'salida_dur', 'continuo_dur']) num(k, 0.1, 10, true);
      };
      switch (o.op) {
        case 'formato':
          if (!MAX_LEN[o.aspecto]) fail('aspecto debe ser 16:9, 9:16 o 1:1.');
          st.aspect = o.aspecto;
          break;
        case 'agregar_clip': {
          const a = asset(['video', 'image']), layer = o.capa || 'video';
          if (layer !== 'video' && layer !== 'encima') fail('capa debe ser "video" o "encima".');
          checkFx();
          const c = { ...ctx.visualBase(a), id: ctx.nid(layer === 'video' ? 'c' : 'o') };
          if (a.kind === 'video') {
            c.in = num('desde', 0, a.duration, true) ?? 0;
            c.out = num('hasta', c.in + 0.2, a.duration, true) ?? a.duration;
          } else { c.in = 0; c.out = num('duracion', 0.2, 600, true) ?? (o.hasta != null && o.desde != null ? o.hasta - o.desde : 4); }
          if (o.volumen != null) c.volume = num('volumen', 0, 2);
          applyFx(c, o);
          if (layer === 'video') {
            c.tf = { x: 0.5, y: 0.5, s: 1, r: 0 };
            if (o.x != null) c.tf.x = num('x', -0.5, 1.5); if (o.y != null) c.tf.y = num('y', -0.5, 1.5); if (o.escala != null) c.tf.s = num('escala', 0.05, 4);
            const pos = o.posicion != null ? num('posicion', 0, st.clips.length) : st.clips.length;
            st.clips.splice(Math.round(pos), 0, c);
          } else {
            c.start = num('inicio', 0, 3600, true) ?? 0;
            c.tf = { x: num('x', -0.5, 1.5, true) ?? 0.7, y: num('y', -0.5, 1.5, true) ?? 0.32, s: num('escala', 0.02, 4, true) ?? 0.45, r: 0 };
            c.opacity = 1;
            c.track = freeTrack(st, 'over', c.start, clipDur(c));
            if (c.track < 0) fail('ya hay 8 capas encima ocupadas en ese momento.');
            st.overlays.push(c);
          }
          break;
        }
        case 'recortar': {
          const { kind, it } = item(['main', 'over', 'audio'], 'un clip o audio');
          const a = ctx.asset(it.assetId);
          if (a && a.kind === 'image') { it.in = 0; it.out = num('hasta', 0.2, 600) - (num('desde', 0, 600, true) || 0); if (it.out < 0.2) fail('la imagen quedaría demasiado corta.'); break; }
          const max = a ? a.duration : it.out;
          const d = num('desde', 0, max), h = num('hasta', 0, max);
          if (h - d < 0.2) fail('"hasta" debe ser al menos 0,2 s mayor que "desde".');
          it.in = d; it.out = h;
          if (kind !== 'main' && kind !== 'audio') { /* overlay keeps its start */ }
          break;
        }
        case 'quitar_tramo': {
          const t0 = num('inicio', 0, 36000), t1 = num('fin', t0 + 0.05, 36000);
          const L = mainLayout(st);
          if (!st.clips.length) fail('la pista de video está vacía.');
          // From the last clip back, so earlier clips keep their timeline positions.
          for (let k = st.clips.length - 1; k >= 0; k--) {
            const c = st.clips[k], s = L.starts[k], d = clipDur(c), a = Math.max(t0, s) - s, b = Math.min(t1, s + d) - s;
            if (b <= a + 1e-3) continue;
            if (a <= 0.05 && b >= d - 0.05) st.clips.splice(k, 1);
            else if (a <= 0.05) c.in += b * c.speed;
            else if (b >= d - 0.05) { c.out = c.in + a * c.speed; c.trans = null; }
            else {
              const tail = JSON.parse(JSON.stringify(c));
              tail.id = ctx.nid('c'); tail.in = c.in + b * c.speed; tail.fadeIn = 0;
              if (tail.fx) tail.fx.in.type = 'none';
              c.out = c.in + a * c.speed; c.trans = null; c.fadeOut = 0;
              if (c.fx) c.fx.out.type = 'none';
              st.clips.splice(k + 1, 0, tail);
            }
          }
          // Everything placed after the cut moves back with the video (subtitle words included).
          const cut = t1 - t0;
          const shift = (list, kind) => list.forEach(x => {
            if (x.start >= t1 - 1e-3) {
              x.start -= cut;
              if (kind === 'cap') x.words = x.words.map(w => ({ ...w, start: w.start - cut, end: w.end - cut }));
            }
          });
          shift(st.overlays); shift(st.texts); shift(st.audio); shift(st.captions, 'cap');
          st.captions = st.captions.filter(x => !(x.start >= t0 - 1e-3 && x.start + x.dur <= t1 + 1e-3));
          break;
        }
        case 'dividir': {
          const t = num('tiempo', 0, 36000), L = mainLayout(st);
          const k = st.clips.findIndex((c, j) => t > L.starts[j] + 0.1 && t < L.starts[j] + clipDur(c) - 0.1);
          if (k < 0) fail('en ese tiempo no hay un clip de la pista de video, o está a menos de 0,1 s de un borde.');
          const c = st.clips[k], cutAt = c.in + (t - L.starts[k]) * c.speed, tail = JSON.parse(JSON.stringify(c));
          tail.id = ctx.nid('c'); tail.in = cutAt; tail.fadeIn = 0; if (tail.fx) tail.fx.in.type = 'none';
          c.out = cutAt; c.trans = null; c.fadeOut = 0; if (c.fx) c.fx.out.type = 'none';
          st.clips.splice(k + 1, 0, tail);
          break;
        }
        case 'eliminar': {
          const { list, it } = item(null);
          list.splice(list.indexOf(it), 1);
          break;
        }
        case 'mover': {
          const { kind, it } = item(['main', 'over', 'text', 'audio', 'cap'], 'movible');
          if (kind === 'main') {
            const p = Math.round(num('posicion', 0, st.clips.length - 1));
            st.clips.splice(st.clips.indexOf(it), 1); st.clips.splice(p, 0, it);
          } else {
            const ns = num('inicio', 0, 36000);
            if (kind === 'cap') it.words = it.words.map(w => ({ ...w, start: w.start + ns - it.start, end: w.end + ns - it.start }));
            it.start = ns;
            if (kind !== 'cap') {
              const t = freeTrack(st, kind, ns, spanOf(kind, it).dur, it);
              if (t < 0) fail('no hay una pista libre en ese momento.');
              it.track = t;
            }
          }
          break;
        }
        case 'texto': {
          if (!String(o.texto || '').trim()) fail('falta "texto".');
          checkFx();
          const style = o.estilo || 'titulo';
          if (!STYLES[style]) fail(`estilo "${style}" no existe.`);
          const tx = { id: ctx.nid('t'), text: String(o.texto), start: num('inicio', 0, 36000), dur: num('duracion', 0.3, 600), style,
            color: o.color || STYLE_COLOR[style], size: num('tamano', 0.02, 0.3, true) ?? STYLES[style], bg: o.fondo ?? style === 'subtitulo',
            x: num('x', 0, 1, true) ?? 0.5, y: num('y', 0, 1, true) ?? (style === 'subtitulo' ? 0.82 : 0.5), anim: 'none', fx: FX.fromLegacyAnim('fade') };
          if (!/^#[0-9a-f]{6}$/i.test(tx.color)) fail('color debe ser #rrggbb.');
          applyFx(tx, o);
          tx.track = freeTrack(st, 'text', tx.start, tx.dur);
          if (tx.track < 0) fail('ya hay 3 textos al mismo tiempo en ese momento.');
          st.texts.push(tx);
          break;
        }
        case 'editar_texto': {
          const { it } = item(['text'], 'un texto');
          checkFx();
          if (o.texto != null) { if (!String(o.texto).trim()) fail('el texto no puede quedar vacío.'); it.text = String(o.texto); }
          if (o.estilo != null) { if (!STYLES[o.estilo]) fail(`estilo "${o.estilo}" no existe.`); it.style = o.estilo; }
          if (o.color != null) { if (!/^#[0-9a-f]{6}$/i.test(o.color)) fail('color debe ser #rrggbb.'); it.color = o.color; }
          if (o.tamano != null) it.size = num('tamano', 0.02, 0.3);
          if (o.fondo != null) it.bg = !!o.fondo;
          if (o.x != null) it.x = num('x', 0, 1); if (o.y != null) it.y = num('y', 0, 1);
          if (o.inicio != null) it.start = num('inicio', 0, 36000);
          if (o.duracion != null) it.dur = num('duracion', 0.3, 600);
          applyFx(it, o);
          break;
        }
        case 'animar': {
          const { it } = item(['main', 'over', 'text'], 'un clip, una capa o un texto');
          checkFx();
          if (o.entrada == null && o.salida == null && o.continuo == null) fail('indica entrada, salida o continuo.');
          applyFx(it, o);
          break;
        }
        case 'transicion': {
          const k = st.clips.findIndex(c => c.id === o.despues_de);
          if (k < 0) fail(`"${o.despues_de}" no es un clip de la pista de video.`);
          if (k === st.clips.length - 1) fail('es el último clip: no hay un clip siguiente para la transición.');
          if (o.tipo !== 'none' && !TRANS.includes(o.tipo)) fail(`transición "${o.tipo}" no existe.`);
          st.clips[k].trans = o.tipo === 'none' ? null : { type: o.tipo, dur: num('duracion', 0.1, 3, true) ?? FX.DEFAULTS.trans };
          break;
        }
        case 'volumen': {
          const { kind, it } = item(['main', 'over', 'audio'], 'un clip con sonido o un audio');
          const dur = kind === 'audio' ? it.out - it.in : clipDur(it);
          if (o.volumen != null) it.volume = num('volumen', 0, 2);
          if (o.subir != null) it.fadeIn = num('subir', 0, dur);
          if (o.bajar != null) it.fadeOut = num('bajar', 0, dur);
          break;
        }
        case 'velocidad': {
          const { it } = item(['main', 'over'], 'un clip');
          it.speed = num('velocidad', 0.25, 4);
          break;
        }
        case 'posicion': {
          const { kind, it } = item(['main', 'over', 'text'], 'un clip, una capa o un texto');
          if (kind === 'text') { if (o.x != null) it.x = num('x', 0, 1); if (o.y != null) it.y = num('y', 0, 1); if (o.escala != null) it.size = num('escala', 0.02, 0.3); break; }
          if (o.x != null) it.tf.x = num('x', -0.5, 1.5); if (o.y != null) it.tf.y = num('y', -0.5, 1.5);
          if (o.escala != null) it.tf.s = num('escala', 0.02, 4); if (o.rotacion != null) it.tf.r = num('rotacion', -180, 180);
          break;
        }
        case 'agregar_audio': {
          const a = asset(['audio', 'video']);
          const au = { id: ctx.nid('s'), assetId: a.id, in: num('desde', 0, a.duration, true) ?? 0, start: num('inicio', 0, 36000, true) ?? 0, volume: num('volumen', 0, 2, true) ?? 1 };
          au.out = num('hasta', au.in + 0.3, a.duration, true) ?? a.duration;
          au.fadeIn = num('subir', 0, au.out - au.in, true) || 0; au.fadeOut = num('bajar', 0, au.out - au.in, true) || 0;
          au.track = freeTrack(st, 'audio', au.start, au.out - au.in);
          if (au.track < 0) fail('ya hay 5 pistas de audio sonando en ese momento.');
          st.audio.push(au);
          break;
        }
        case 'subtitulos': {
          if (!ctx.timelineWords) fail('los subtítulos no están disponibles.');
          const words = ctx.timelineWords(st);
          if (!words.length) fail('no hay transcripción de los clips de la línea de tiempo. Usa transcribir primero.');
          st.captions = ctx.groupWords(words, Math.round(num('palabras_por_linea', 1, 8, true) ?? 4));
          break;
        }
        default: fail(`la operación "${o.op}" no existe.`);
      }
    });
    st.clips.forEach(c => { if (c.out - c.in < 0.05) throw new OpError(ops.length - 1, 'resultado', 'un clip quedó sin duración.'); });
    return st;
  }

  // The length rule only blocks proposals that make an over-long video longer.
  function checkLength(before, after) {
    const max = MAX_LEN[after.aspect] || 600, t = total(after);
    if (t > max + 0.01 && t > total(before) + 0.01) return `El video quedaría de ${r2(t)} s y el máximo en ${after.aspect} es ${max} s. Acórtalo.`;
    return null;
  }

  /* ---------- Reading the project for the model ---------- */
  const fxText = fx => FX.isTrivial(fx) ? undefined : [fx.in.type !== 'none' && `entrada ${fx.in.type} ${r2(fx.in.dur)}s`, fx.out.type !== 'none' && `salida ${fx.out.type} ${r2(fx.out.dur)}s`, fx.loop.type !== 'none' && `continuo ${fx.loop.type} ${r2(fx.loop.dur)}s`].filter(Boolean).join(', ');
  function summary(st, asset, brief) {
    const L = mainLayout(st), name = id => { const a = asset(id); return a ? a.name : '(archivo perdido)'; };
    return {
      formato: st.aspect, duracion_total: r2(total(st)), duracion_maxima: MAX_LEN[st.aspect],
      pista_video: st.clips.map((c, i) => ({ id: c.id, archivo: c.assetId, nombre: name(c.assetId), tipo: (asset(c.assetId) || {}).kind,
        inicio: r2(L.starts[i]), duracion: r2(clipDur(c)), desde: r2(c.in), hasta: r2(c.out), velocidad: c.speed !== 1 ? c.speed : undefined,
        volumen: c.volume !== 1 ? c.volume : undefined, subir: c.fadeIn || undefined, bajar: c.fadeOut || undefined, animacion: fxText(c.fx),
        transicion_al_siguiente: L.ds[i] > 0 ? `${c.trans.type} ${r2(L.ds[i])}s` : undefined })),
      encima: st.overlays.map(o => ({ id: o.id, archivo: o.assetId, nombre: name(o.assetId), inicio: r2(o.start), duracion: r2(clipDur(o)), desde: r2(o.in), hasta: r2(o.out),
        x: r2(o.tf.x), y: r2(o.tf.y), escala: r2(o.tf.s), animacion: fxText(o.fx) })),
      textos: st.texts.map(x => ({ id: x.id, texto: x.text, inicio: r2(x.start), duracion: r2(x.dur), estilo: x.style, color: x.color, tamano: r2(x.size), x: r2(x.x), y: r2(x.y), animacion: fxText(x.fx) })),
      audio: st.audio.map(a => ({ id: a.id, archivo: a.assetId, nombre: name(a.assetId), inicio: r2(a.start), duracion: r2(a.out - a.in), desde: r2(a.in), volumen: a.volume,
        subir: a.fadeIn || undefined, bajar: a.fadeOut || undefined })),
      subtitulos: st.captions.length ? `${st.captions.length} líneas, de ${r2(st.captions[0].start)} a ${r2(Math.max(...st.captions.map(c => c.start + c.dur)))} s` : 'ninguno',
      contexto: brief && Object.keys(brief).length ? brief : 'sin contexto todavía',
    };
  }
  // Source-time words of each transcribed file mapped onto the timeline (main track and overlays with sound).
  function timelineWords(st, transcripts) {
    const L = mainLayout(st), out = [];
    const place = (it, start) => {
      const tr = transcripts[it.assetId];
      if (!tr || it.volume <= 0) return;
      for (const w of tr.words) {
        if (w.start < it.in - 0.05 || w.end > it.out + 0.05) continue;
        out.push({ w: w.w, start: start + (w.start - it.in) / it.speed, end: start + (Math.min(w.end, it.out) - it.in) / it.speed });
      }
    };
    st.clips.forEach((c, i) => place(c, L.starts[i]));
    st.overlays.forEach(o => place(o, o.start));
    return out.sort((a, b) => a.start - b.start);
  }
  // Words -> "[12.3–15.8] sentence" lines (break at sentence ends, pauses, or 14 words).
  function sentences(words, from = -Infinity, to = Infinity) {
    const lines = [];
    let cur = [];
    const flush = () => { if (cur.length) lines.push(`[${r2(cur[0].start)}–${r2(cur[cur.length - 1].end)}] ${cur.map(w => w.w).join(' ')}`); cur = []; };
    words.filter(w => w.end >= from && w.start <= to).forEach((w, i, ws) => {
      cur.push(w);
      const next = ws[i + 1];
      if (/[.!?…]$/.test(w.w) || cur.length >= 14 || (next && next.start - w.end > 0.8)) flush();
    });
    flush();
    return lines;
  }

  /* ---------- Human-readable proposal ---------- */
  function describe(o, st, asset) {
    const t = v => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',') + ' s';
    const nameOf = id => { const f = id && find(st, id); if (!f) return `«${id}»`; if (f.kind === 'text') return `el texto «${f.it.text.split('\n')[0]}»`; const a = asset(f.it.assetId); return `«${a ? a.name : id}»`; };
    const fxs = () => [o.entrada && `entrada ${(FX.IN.find(x => x[0] === o.entrada) || [, o.entrada])[1].toLowerCase()}`, o.salida && `salida ${(FX.OUT.find(x => x[0] === o.salida) || [, o.salida])[1].toLowerCase()}`, o.continuo && o.continuo !== 'none' && `efecto ${(FX.LOOP.find(x => x[0] === o.continuo) || [, o.continuo])[1].toLowerCase()}`].filter(Boolean).join(', ');
    switch (o.op) {
      case 'formato': return `Formato ${o.aspecto}`;
      case 'agregar_clip': { const a = asset(o.archivo); return `Añadir «${a ? a.name : o.archivo}» ${o.capa === 'encima' ? `encima desde ${t(o.inicio || 0)}` : 'a la pista de video'}${o.desde != null ? ` (${t(o.desde)}–${t(o.hasta ?? 0)} del original)` : ''}${fxs() ? ' · ' + fxs() : ''}`; }
      case 'recortar': return `Recortar ${nameOf(o.id)} a ${t(o.desde)}–${t(o.hasta)} del original`;
      case 'quitar_tramo': return `Quitar el tramo ${t(o.inicio)}–${t(o.fin)}`;
      case 'dividir': return `Dividir en ${t(o.tiempo)}`;
      case 'eliminar': return `Eliminar ${nameOf(o.id)}`;
      case 'mover': return o.posicion != null ? `Mover ${nameOf(o.id)} a la posición ${o.posicion + 1}` : `Mover ${nameOf(o.id)} a ${t(o.inicio)}`;
      case 'texto': return `Texto «${o.texto}» de ${t(o.inicio)} a ${t(o.inicio + o.duracion)}${fxs() ? ' · ' + fxs() : ''}`;
      case 'editar_texto': return `Cambiar ${nameOf(o.id)}${o.texto ? ` a «${o.texto}»` : ''}`;
      case 'animar': return `Animar ${nameOf(o.id)}: ${fxs()}`;
      case 'transicion': return o.tipo === 'none' ? `Quitar la transición después de ${nameOf(o.despues_de)}` : `Transición ${(FX.TRANS.find(x => x[0] === o.tipo) || [, o.tipo])[1].toLowerCase()} después de ${nameOf(o.despues_de)}${o.duracion ? ` (${t(o.duracion)})` : ''}`;
      case 'volumen': return `Volumen de ${nameOf(o.id)}${o.volumen != null ? ` al ${Math.round(o.volumen * 100)} %` : ''}${o.subir ? `, sube en ${t(o.subir)}` : ''}${o.bajar ? `, baja en ${t(o.bajar)}` : ''}`;
      case 'velocidad': return `Velocidad de ${nameOf(o.id)} a ${String(o.velocidad).replace('.', ',')}×`;
      case 'posicion': return `Mover ${nameOf(o.id)} en el cuadro`;
      case 'agregar_audio': { const a = asset(o.archivo); return `Música «${a ? a.name : o.archivo}» desde ${t(o.inicio || 0)}${o.volumen != null ? ` al ${Math.round(o.volumen * 100)} %` : ''}`; }
      case 'subtitulos': return 'Crear los subtítulos desde la transcripción';
      default: return o.op;
    }
  }

  return { SYSTEM, TOOLS, MAX_LEN, OpError, apply, checkLength, summary, timelineWords, sentences, describe, total, find };
});
