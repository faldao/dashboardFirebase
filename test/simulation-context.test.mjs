import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimulationContext, SIMPLE_TEST_PHONE, SIMPLE_TEST_PHONE_DISPLAY } from '../lib/studio/simulation-context.mjs';
import { createFlow } from '../lib/studio/flow-model.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';

test('la semilla permite contexto de contacto y no reemplaza las variables del sistema', () => {
  const raw = { telefono_conversacion: SIMPLE_TEST_PHONE_DISPLAY, session_id: 'ajeno', user_message: 'inventado', conversation_history: ['oculto'], respuesta: 'oculta' };
  const context = createSimulationContext(raw);
  assert.deepEqual(context, { telefono_conversacion: SIMPLE_TEST_PHONE });
  assert.ok(Object.isFrozen(context));
  raw.telefono_conversacion = '+5491100000000';
  assert.equal(context.telefono_conversacion, SIMPLE_TEST_PHONE);
  const flow = createFlow();
  const result = simulateFlow({ flow, sessionId: 'sesion-activa', initialContext: context });
  assert.equal(result.variables.session_id, 'sesion-activa');
  assert.equal(result.variables.user_message, '');
  assert.deepEqual(result.variables.conversation_history, []);
  assert.deepEqual(result.variables.contexto, { telefono_conversacion: SIMPLE_TEST_PHONE });
});

test('sin semilla se conserva el comportamiento de las simulaciones anteriores', () => {
  for (const input of [undefined, null, [], { telefono_conversacion: 'sin-numero', intencion_inicial: 'inventada' }]) {
    const result = simulateFlow({ flow: createFlow(), sessionId: 'sesion-activa', initialContext: input });
    assert.equal(Object.hasOwn(result.variables, 'contexto'), false);
  }
});
