// Prompt building and title clean-up for AI titles. No Electron here, so tests can load it.
const LANG_NAMES = { es: 'español', en: 'inglés', pt: 'portugués', fr: 'francés', it: 'italiano', de: 'alemán' };
const TONES = {
  informativo: 'informativo: dice con claridad de qué trata el clip',
  curioso: 'curioso: despierta la curiosidad sin engañar',
  directo: 'directo: corto y contundente, va al grano',
  divertido: 'divertido: con un toque de humor, sin perder el tema',
};
function buildPrompt({ transcript, language, maxChars, tone, instruction }) {
  const lang = LANG_NAMES[language] || language || 'el mismo idioma de la transcripción';
  const system = [
    'Eres editor de videos cortos para redes sociales.',
    'Escribe el título en pantalla de un clip a partir de lo que se dice en él.',
    `El título debe estar en ${lang}, tener como máximo ${maxChars} caracteres, ser específico de este clip (no genérico) y fiel a su contenido.`,
    tone && TONES[tone] ? `Tono: ${TONES[tone]}.` : '',
    'Responde solo con el título: sin comillas, sin emojis salvo que se pidan, sin explicación.',
  ].filter(Boolean).join('\n');
  const user = `${instruction ? `Indicación del usuario: ${instruction}\n\n` : ''}Transcripción del clip:\n${transcript}`;
  return { system, user };
}

// Keep one line, drop wrapping quotes, cut at a word boundary inside the limit.
function cleanTitle(text, maxChars) {
  let t = String(text || '').split('\n').map(s => s.trim()).find(Boolean) || '';
  t = t.replace(/^(t[íi]tulo\s*:\s*)/i, '').replace(/^["“”'«»]+|["“”'«»]+$/g, '').trim();
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars + 1);
    t = (cut.lastIndexOf(' ') > maxChars * 0.6 ? cut.slice(0, cut.lastIndexOf(' ')) : cut.slice(0, maxChars)).replace(/[\s,;:.-]+$/, '');
  }
  return t;
}

// No AI: the first sentence of the clip, trimmed to the limit.
function localTitle({ transcript, maxChars }) {
  const first = (String(transcript).match(/[^.!?…]+[.!?…]?/) || [''])[0].trim();
  const t = cleanTitle(first.charAt(0).toUpperCase() + first.slice(1), maxChars);
  return t || 'Clip sin voz';
}

module.exports = { LANG_NAMES, TONES, buildPrompt, cleanTitle, localTitle };
