import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleConversationHistory } from '../lib/studio/visible-conversation-history.mjs';

const turns = Array.from({ length: 22 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `Turno visible ${index + 1}` }));
const destination = { role: 'assistant', content: 'La preparación del ingreso está en desarrollo en esta prueba.' };

test('el inspector conserva 22 mensajes de API y agrega el destino23 aunque native retenga20', () => {
  const visible = [...turns, destination];
  const result = visibleConversationHistory(turns, visible.slice(-20));
  assert.deepEqual(result, visible);
  assert.equal(result.length, 23);
});

test('una respuesta generada pero oculta al final del servidor se reemplaza por el destino visible', () => {
  const hidden = { role: 'assistant', content: 'Esta respuesta nunca se mostró.' };
  const visible = [...turns, destination];
  const result = visibleConversationHistory([...turns, hidden], visible.slice(-20));
  assert.deepEqual(result, visible);
  assert.equal(result.some(item => item.content === hidden.content), false);
});

test('sin coincidencia no mezcla otra conversación y respeta las repeticiones visibles legítimas', () => {
  const question = { role: 'assistant', content: '¿En qué puedo ayudarte?' };
  const repeated = [{ role: 'user', content: 'hola' }, question, { role: 'user', content: 'hola' }, question];
  assert.deepEqual(visibleConversationHistory(repeated.slice(0, 2), repeated), repeated);
  assert.deepEqual(visibleConversationHistory(turns, repeated), repeated);
  assert.deepEqual(visibleConversationHistory(turns, []), []);
});

test('la proyección no modifica sus entradas y conserva el historial completo cuando no hay destino nuevo', () => {
  const before = structuredClone(turns);
  assert.deepEqual(visibleConversationHistory(turns, turns.slice(-20)), turns);
  assert.deepEqual(turns, before);
});
