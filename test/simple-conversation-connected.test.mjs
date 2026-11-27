import test from 'node:test';
import assert from 'node:assert/strict';
import { crearConversacionSimple } from '../../ViproomerChatbotBackend/lib/conversacion-simple/service.mjs';
import { createSimpleConversationWorkspace, INITIAL_CONVERSATION_FLOW_ID, USER_DATA_FLOW_ID } from '../lib/studio/simple-conversation-flows.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';
import { prepareMobileTest, prepareMobileExecution } from '../lib/studio/mobile-tests.mjs';
import { prepareHttpRequest } from '../lib/studio/http-api.mjs';
import { SIMPLE_TEST_PHONE } from '../lib/studio/simulation-context.mjs';

const SNAPSHOT = '02190433-baf6-4cc5-98b4-8b92750741a4';
const SESSION = `studio_${SNAPSHOT}_455c03a1-b646-4765-becf-6bc6ecef6df1`;
const FINAL = 'Quedaron confirmados el titular y tus datos de contacto. La búsqueda de reserva queda pendiente en esta prueba.';
const HIDDEN = 'ESTA RESPUESTA DE INICIO NO DEBE MOSTRARSE NI ENTRAR EN EL HISTORIAL';

function testLLM(promptId, input) {
  if (promptId === 'INICIO_CONVERSACION_SILENCIOSO') return { intencion: /reserva/iu.test(input.mensaje_huesped) ? 'identificar_reserva' : 'sin_definir' };
  if (promptId === 'INICIO_CONVERSACION_CONVERSACIONAL') return { respuesta: input.intencion === 'sin_definir' ? 'Hola, soy el asistente de Viproomer. ¿En qué puedo ayudarte?' : HIDDEN };
  if (promptId === 'DATOS_USUARIO_SILENCIOSO') {
    if (/volver atr[aá]s/iu.test(input.mensaje_huesped)) return { intencion: 'volver_atras', datos: {} };
    if (input.mensaje_huesped === 'sí, esos datos están bien') return { intencion: 'datos_confirmados', datos: {} };
    const datos = input.mensaje_huesped === 'está a nombre de Mariela Pérez' ? { nombre_titular: 'Mariela Pérez' }
      : input.mensaje_huesped === 'mi teléfono es +54 9 11 1234 5678' ? { telefono: '+54 9 11 1234 5678' }
      : input.mensaje_huesped === 'mi correo es mariela@example.com' ? { correo: 'mariela@example.com' } : {};
    return { intencion: 'continuar', datos };
  }
  assert.equal(promptId, 'DATOS_USUARIO_CONVERSACIONAL');
  if (input.intencion === 'volver_atras') return { respuesta: 'Volvemos al inicio y conservamos los datos que ya me diste.' };
  if (input.intencion === 'datos_confirmados') return { respuesta: FINAL };
  if (input.pregunta_confirmacion) return { respuesta: input.pregunta_confirmacion };
  const question = input.datos_faltantes.includes('nombre_titular') ? '¿A nombre de quién está la reserva?'
    : input.datos_faltantes.includes('telefono') ? '¿Qué teléfono con código de país preferís que usemos?'
      : '¿Qué correo querés que usemos?';
  return { respuesta: question };
}

function app(initialContext) {
  const snapshot = { ...prepareMobileTest(createSimpleConversationWorkspace({version: 1})), id: SNAPSHOT };
  const fixtures = {}, sessions = new Map(), calls = [], llmCalls = [];
  const service = crearConversacionSimple({
    sesiones: {
      cargar: async id => sessions.has(id) ? structuredClone(sessions.get(id)) : null,
      guardar: async (id, state, revision, create) => {
        assert.equal(id, SESSION);
        if ((!sessions.has(id) && !create) || (sessions.get(id)?.revision || 0) !== revision) return false;
        sessions.set(id, structuredClone(state)); return true;
      },
    },
    llamarIA: async (promptId, input) => {
      llmCalls.push({ promptId, input: structuredClone(input) });
      assert.equal(input.historial_conversacion.some(item => item.content === HIDDEN), false);
      return testLLM(promptId, input);
    },
  });
  const run = () => simulateFlow({ flow: snapshot.flows.find(flow => flow.id === snapshot.flowId), flows: snapshot.flows,
    genericApis: snapshot.genericApis, stepInputHistory: fixtures, sessionId: SESSION, initialContext });
  const save = (entry, value) => { const key = `${entry.flowId}:${entry.stepId}`; (fixtures[key] ||= []).push(value); };
  return { sessions, calls, llmCalls, run,
    send(message) { const entry = run().trace.at(-1); assert.equal(entry.awaitingInput, 'reply'); save(entry, message); },
    async drive() {
      for (let index = 0; index < 15; index++) {
        const result = run(), entry = result.trace.at(-1);
        if (entry.awaitingInput !== 'http') return result;
        const flow = snapshot.flows.find(item => item.id === entry.flowId), step = flow.steps.find(item => item.id === entry.stepId);
        const request = flow.apis.find(api => api.id === step.operation).request;
        const prepared = prepareMobileExecution(snapshot, request, entry.inputs);
        const materialized = prepareHttpRequest(prepared.config, prepared.variables);
        const body = JSON.parse(materialized.body);
        assert.deepEqual(Object.keys(body), ['id_sesion', 'mensaje_huesped', 'respuesta_anterior', 'historial_conversacion', 'contexto']);
        assert.equal(body.id_sesion, SESSION);
        const endpoint = new URL(materialized.url).pathname;
        assert.ok(['/api/inicioConversacion', '/api/datosUsuario'].includes(endpoint));
        const tipo = endpoint === '/api/inicioConversacion' ? 'inicio' : 'datos';
        const before = llmCalls.length;
        const output = await service(tipo, body);
        assert.equal(llmCalls.length - before, 2, 'cada handler normal ejecuta sólo silencioso y conversacional');
        calls.push({ tipo, body, output });
        save(entry, { status: 200, ok: true, body: output });
      }
      assert.fail('El recorrido no puede iterar sin otro mensaje de huésped');
    },
  };
}

test('la copia v1 de Inicio y Datos conserva sesión, contexto y handoff sin ejecutar búsqueda', async () => {
  const subject = app();
  const initial = subject.run();
  assert.equal(initial.trace.at(-1).awaitingInput, 'reply');
  assert.equal(subject.llmCalls.length, 0);
  subject.send('hola');
  let result = await subject.drive();
  assert.match(result.trace.at(-1).message, /^Hola/);
  subject.send('tengo una reserva y quiero saber si está todo bien');
  result = await subject.drive();
  assert.equal(result.trace.at(-1).flowId, USER_DATA_FLOW_ID);
  assert.equal(result.trace.at(-1).message, '¿A nombre de quién está la reserva?');
  const handoff = subject.calls.at(-1);
  assert.equal(handoff.tipo, 'datos');
  assert.equal(handoff.body.respuesta_anterior, 'Hola, soy el asistente de Viproomer. ¿En qué puedo ayudarte?');
  assert.equal(handoff.body.historial_conversacion.filter(item => item.role === 'user' && item.content === handoff.body.mensaje_huesped).length, 1);
  assert.equal(handoff.body.historial_conversacion.some(item => item.content === HIDDEN), false);
  assert.equal(subject.calls.at(-2).output.respuesta, '');

  subject.send('está a nombre de Mariela Pérez');
  result = await subject.drive();
  assert.equal(result.status, 'finished');
  assert.equal(result.variables.intencion, 'datos_confirmados');
  assert.equal(result.trace.at(-1).message, '');
  assert.equal(result.variables.user_message, 'está a nombre de Mariela Pérez');
  assert.equal(result.variables.session_id, SESSION);assert.equal(result.variables.id_sesion, SESSION);
  assert.deepEqual(result.variables.contexto, { consulta_pendiente: 'tengo una reserva y quiero saber si está todo bien', intencion_inicial: 'identificar_reserva', nombre_titular: 'Mariela Pérez' });assert.notEqual(result.variables.contexto.contactos_confirmados,true);
  assert.equal(subject.calls.length, 4);
  assert.equal(subject.llmCalls.length, 8);
  assert.equal(subject.llmCalls.at(-2).input.objetivo_datos, 'titular_para_buscar_reserva');
  assert.equal(subject.sessions.size, 1);
  assert.deepEqual(subject.sessions.get(SESSION).historial_conversacion, result.variables.conversation_history);
  assert.equal(result.variables.conversation_history.filter(item => item.role === 'user').length, 3);
  assert.equal(result.variables.conversation_history.some(item => item.content === HIDDEN), false);
  assert.equal(result.trace.some(entry => /buscar|importar|knowledge|guestAssistance/iu.test(entry.operation || '')), false);
});

test('el teléfono ficticio del canal llega a Inicio y Datos sin escribirlo en el chat y admite corrección', async () => {
  const subject = app({ telefono_conversacion: SIMPLE_TEST_PHONE });
  subject.send('tengo una reserva');
  let result = await subject.drive();
  assert.equal(subject.calls[0].body.contexto.telefono_conversacion, SIMPLE_TEST_PHONE);
  assert.equal(subject.calls[1].body.contexto.telefono_conversacion, SIMPLE_TEST_PHONE);
  assert.equal(result.variables.contexto.telefono, SIMPLE_TEST_PHONE);
  subject.send('mi teléfono es +54 9 11 1234 5678');
  result = await subject.drive();
  assert.equal(result.variables.contexto.telefono, '+5491112345678');
  assert.equal(result.variables.contexto.telefono_conversacion, SIMPLE_TEST_PHONE);
  assert.equal(result.status,'awaiting_input');assert.match(result.trace.at(-1).message,/a nombre/iu);
  subject.send('está a nombre de Mariela Pérez');
  result = await subject.drive();
  assert.equal(result.status, 'finished');
  assert.equal(result.variables.id_sesion, SESSION);
  assert.equal(result.variables.contexto.telefono, '+5491112345678', 'replay no debe pisar la preferencia con la semilla del canal');
});

test('volver atrás pasa al receptor de Inicio, mantiene los datos aportados y espera otro mensaje antes de llamar de nuevo', async () => {
  const subject = app();
  subject.send('tengo una reserva'); await subject.drive();
  subject.send('mi teléfono es +54 9 11 1234 5678'); await subject.drive();
  const before = subject.calls.length, llmBefore = subject.llmCalls.length;
  subject.send('quiero volver atrás');
  let result = await subject.drive();
  assert.equal(subject.calls.length, before + 1);
  assert.equal(subject.llmCalls.length, llmBefore + 2);
  assert.equal(result.trace.at(-1).flowId, INITIAL_CONVERSATION_FLOW_ID);
  assert.equal(result.trace.at(-1).awaitingInput, 'reply');
  assert.equal(result.variables.contexto.telefono, '+5491112345678');
  assert.equal(result.variables.contexto.intencion_inicial, 'identificar_reserva');
  assert.equal(result.variables.session_id, SESSION);
  assert.equal(result.variables.conversation_history.at(-1).content, 'Volvemos al inicio y conservamos los datos que ya me diste.');
  assert.deepEqual(subject.sessions.get(SESSION).historial_conversacion, result.variables.conversation_history);
  subject.send('tengo una reserva, seguimos');
  result = await subject.drive();
  assert.equal(subject.calls.length, before + 3);
  assert.equal(subject.llmCalls.length, llmBefore + 6);
  assert.equal(result.trace.at(-1).flowId, USER_DATA_FLOW_ID);
  assert.equal(result.trace.at(-1).awaitingInput, 'reply');
  assert.match(result.trace.at(-1).message, /a nombre de qui[eé]n/iu);
  assert.doesNotMatch(result.trace.at(-1).message, /teléfono|correo/iu);
  assert.equal(result.variables.contexto.telefono, '+5491112345678');
  assert.equal(result.variables.session_id, SESSION);
  assert.equal(subject.sessions.size, 1);
});
