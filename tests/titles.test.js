const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../lib/titles.js');

test('cleanTitle keeps one line, strips quotes and labels, cuts at a word within the limit', () => {
  assert.equal(T.cleanTitle('"¿Qué es un prompt?"\nExplicación extra', 60), '¿Qué es un prompt?');
  assert.equal(T.cleanTitle('Título: Cómo entrenar tu primer modelo', 60), 'Cómo entrenar tu primer modelo');
  const long = T.cleanTitle('Las tres reglas que cambian por completo cómo escribes instrucciones para la IA', 40);
  assert.ok(long.length <= 40, long);
  assert.ok(!/\s$/.test(long));
  assert.ok('Las tres reglas que cambian por completo cómo'.startsWith(long));
});

test('localTitle uses the first sentence when there is no AI provider', () => {
  assert.equal(T.localTitle({ transcript: 'hoy vemos los transformers. Luego practicamos.', maxChars: 60 }), 'Hoy vemos los transformers.');
  assert.ok(T.localTitle({ transcript: 'a'.repeat(200), maxChars: 30 }).length <= 30);
});

test('buildPrompt carries language, limit, tone and the user instruction', () => {
  const p = T.buildPrompt({ transcript: 'texto del clip', language: 'pt', maxChars: 45, tone: 'curioso', instruction: 'empieza con una pregunta' });
  assert.match(p.system, /portugués/);
  assert.match(p.system, /45 caracteres/);
  assert.match(p.system, /curioso/);
  assert.match(p.user, /empieza con una pregunta/);
  assert.match(p.user, /texto del clip/);
  const plain = T.buildPrompt({ transcript: 'x', language: 'es', maxChars: 60 });
  assert.doesNotMatch(plain.system, /Tono/);
  assert.doesNotMatch(plain.user, /Indicación/);
});
