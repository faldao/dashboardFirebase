import test from 'node:test';
import assert from 'node:assert/strict';
import { crearConversacionSimple } from '../../ViproomerChatbotBackend/lib/conversacion-simple/service.mjs';
import { crearBusquedaReservaSimple } from '../../ViproomerChatbotBackend/lib/conversacion-simple/buscar-service.mjs';
import { crearReservaFutura } from '../../ViproomerChatbotBackend/lib/conversacion-simple/futuro-service.mjs';
import { createSimpleConversationWorkspace, RESERVATION_SEARCH_FLOW_ID, FUTURE_RESERVATION_FLOW_ID, FUTURE_RESERVATION_DESTINATIONS } from '../lib/studio/simple-conversation-flows.mjs';
import { prepareMobileTest, prepareMobileExecution } from '../lib/studio/mobile-tests.mjs';
import { prepareHttpRequest } from '../lib/studio/http-api.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';
import { visibleConversationHistory } from '../lib/studio/visible-conversation-history.mjs';
import { SIMPLE_TEST_PHONE } from '../lib/studio/simulation-context.mjs';
import { adaptSimpleSnapshotRuntime } from '../lib/studio/mobile-runtime-compatibility.mjs';

const SNAPSHOT = '397af827-46dc-4124-908d-b1ad6330ce31';
const SESSION = `studio_${SNAPSHOT}_84d0d760-1fca-4538-98a4-55358ca50159`;
const HIDDEN = 'RESPUESTA INTERNA QUE NUNCA DEBE MOSTRARSE NI GUARDARSE EN EL HISTORIAL';
const ORIGINAL_NEED = 'Tengo una reserva y quiero saber cómo hacer el check-in';
const reservation = { id: '106_42', property_id: '106', property_name: 'Casa de prueba', wubook_reservation_id: '42',
  guest_name: 'Ale Ludueña', arrival_date: '2026-11-26', departure_date: '2026-11-29', room_document_ids: [], guest_count:4, requires_import: true, source: 'wubook' };
const routes = [
  ['consultar_reserva', '¿Para qué fechas quedó mi reserva?'],
  ['preparar_ingreso', '¿Cómo hago para ingresar?'],
  ['consultar_alojamiento', '¿La casa tiene pileta?'],
  ['solicitar_servicio_previo', 'Quiero pedir una cuna antes de llegar'],
  ['modificar_reserva', 'Quiero cambiar las fechas de mi reserva'],
  ['cancelar_reserva', 'Quiero cancelar mi reserva'],
  ['hablar_con_persona', 'Quiero hablar con una persona'],
];
const canonical=intention=>({consultar_reserva:'consultar',preparar_ingreso:'consultar',consultar_alojamiento:'consultar',cancelar_reserva:'modificar_reserva'})[intention]||intention;
const legacyDestination=(snapshot,intention)=>snapshot.flows.find(flow=>flow.name===({consultar:'Consultar reserva',modificar_reserva:'Modificar reserva',solicitar_servicio_previo:'Solicitar servicio previo',hablar_con_persona:'Hablar con una persona'})[canonical(intention)]);

function model(id, input) {
  const message = input.mensaje_huesped;
  if (id === 'INICIO_CONVERSACION_SILENCIOSO') return { intencion: /reserva/iu.test(message) ? 'identificar_reserva' : 'sin_definir', datos: /soy Ale/iu.test(message) ? { nombre_usuario: 'Ale Ludueña' } : {} };
  if (id === 'INICIO_CONVERSACION_CONVERSACIONAL') return { respuesta: input.intencion === 'sin_definir' ? 'Hola, Ale. ¿En qué puedo ayudarte?' : HIDDEN };
  if (id === 'DATOS_USUARIO_SILENCIOSO') return { intencion: input.confirmacion_pendiente && /^sí/iu.test(message) ? 'datos_confirmados' : 'continuar',
    datos: message === 'Está a mi nombre' ? { nombre_titular: input.contexto.nombre_usuario } : message === 'ale@example.com' ? { correo: 'ale@example.com' } : {} };
  if (id === 'DATOS_USUARIO_CONVERSACIONAL') return { respuesta: input.pregunta_confirmacion || (!input.contexto.nombre_titular ? '¿La reserva está a tu nombre, Ale?' : '¿Qué correo preferís usar?') };
  if (id === 'BUSQUEDA_RESERVA_SILENCIOSO') return { intencion: 'continuar', datos: message === 'para el 26' ? { fecha_ingreso: '26' } : {},
    confirmar_fecha: input.pendientes.fecha && /^sí/iu.test(message), confirmar_reserva: input.pendientes.reserva && /^sí/iu.test(message), confirmar_contactos: input.pendientes.contactos && /^sí/iu.test(message), evidencia: message };
  if (id === 'BUSQUEDA_RESERVA_CONVERSACIONAL') return { respuesta: input.intencion === 'reserva_identificada' ? HIDDEN : input.pregunta || input.resultado.texto_base };
  if (id === 'RESERVA_FUTURA_SILENCIOSO') {
    let intencion = routes.find(([, phrase]) => phrase === message)?.[0] || (message === 'volver atrás' ? 'volver_atras' : 'sin_definir');
    if (input.recuperar_consulta_pendiente && /^sí/iu.test(message) && input.historial_conversacion.some(turn => turn.role === 'user' && turn.content === ORIGINAL_NEED)) intencion = 'preparar_ingreso';
    return { intencion };
  }
  assert.equal(id, 'RESERVA_FUTURA_CONVERSACIONAL');
  if(input.intencion==='volver_atras')return {respuesta:'Volvemos a revisar tu reserva. ¿Qué dato querés corregir?',datos_solicitados:[]};
  return { respuesta: input.intencion === 'sin_definir' ? 'Ale, ¿qué necesitás revisar o hacer con tu reserva?' : HIDDEN };
}

function visibleTranscript(result) {
  return result.trace.flatMap(entry => [
    ...(entry.message?.trim() ? [{ role: 'assistant', content: entry.message }] : []),
    ...(entry.reply === undefined || entry.reusedCurrentMessage ? [] : [{ role: 'user', content: entry.reply }]),
  ]);
}

function app() {
  const snapshot = adaptSimpleSnapshotRuntime({ ...prepareMobileTest(createSimpleConversationWorkspace({version:3})), id: SNAPSHOT }).snapshot;
  const fixtures = {}, states = new Map(), calls = [], llms = [], searches = [], reads = [];
  const sesiones = {
    cargar: async id => states.has(id) ? structuredClone(states.get(id)) : null,
    guardar: async (id, next, revision, create) => {
      if ((!states.has(id) && !create) || (states.get(id)?.revision || 0) !== revision) return false;
      states.set(id, structuredClone(next)); return true;
    },
  };
  const llamarIA = async (id, input) => { llms.push({ id, input: structuredClone(input) }); return model(id, input); };
  const simple = crearConversacionSimple({ sesiones, llamarIA });
  const buscar = crearBusquedaReservaSimple({ sesiones, llamarIA, clock: () => Date.UTC(2026, 10, 20, 15),
    buscarReservas: async input => {
      searches.push(structuredClone(input)); assert.equal(input.property, undefined);
      return { ok: true, status: 'unique', count: 1, candidates: [reservation], reservation, requires_channel_code: false };
    },
    leerReserva: async input => {
      reads.push(structuredClone(input)); assert.equal(input.read_only, true); assert.equal(input.guest, undefined);
      return { ok: true, session_id: SESSION, status: 'ready', read_only: true, write_performed: false,
        reservation: { ...reservation, units: [{ id: 'u1', name: 'Departamento 109', code: '109' }] },
        guest: { phone: SIMPLE_TEST_PHONE, email: 'ale@example.com' }, wubook_guest: { phone: SIMPLE_TEST_PHONE, email: 'ale@example.com' } };
    },
  });
  const futura = crearReservaFutura({ sesiones, llamarIA });
  const run = () => simulateFlow({ flow: snapshot.flows.find(flow => flow.id === snapshot.flowId), flows: snapshot.flows,
    genericApis: snapshot.genericApis, stepInputHistory: fixtures, sessionId: SESSION, initialContext: { telefono_conversacion: SIMPLE_TEST_PHONE } });
  const save = (entry, value) => { (fixtures[`${entry.flowId}:${entry.stepId}`] ||= []).push(value); };
  return { snapshot, calls, llms, searches, reads, states, run,
    send(message) { const entry = run().trace.at(-1); assert.equal(entry.awaitingInput, 'reply'); save(entry, message); },
    async drive() {
      for (let index = 0; index < 16; index++) {
        const result = run(), entry = result.trace.at(-1);
        if (entry.awaitingInput !== 'http') return result;
        const flow = snapshot.flows.find(item => item.id === entry.flowId), step = flow.steps.find(item => item.id === entry.stepId);
        const request = flow.apis.find(item => item.id === step.operation).request;
        const prepared = prepareMobileExecution(snapshot, request, entry.inputs), materialized = prepareHttpRequest(prepared.config, prepared.variables);
        const body = JSON.parse(materialized.body), path = new URL(materialized.url).pathname;
        assert.deepEqual(Object.keys(body), ['id_sesion', 'mensaje_huesped', 'respuesta_anterior', 'historial_conversacion', 'contexto']);
        assert.equal(body.id_sesion, SESSION);
        const before = llms.length;
        let output;
        if (path === '/api/inicioConversacion') output = await simple('inicio', body);
        else if (path === '/api/datosUsuario') output = await simple('datos', body);
        else if (path === '/api/buscarReserva') output = await buscar(body);
        else { assert.equal(path, '/api/reservaFutura', 'No se permiten APIs operativas ni red en este recorrido'); output = await futura(body); }
        assert.equal(llms.length - before, 2, `Dos llamadas IA por handler: ${path}`);
        assert.deepEqual(Object.keys(output), ['id_sesion', 'intencion', 'respuesta', 'contexto', 'historial_conversacion']);
        calls.push({ path, body, output: structuredClone(output) }); save(entry, { ok: true, status: 200, body: output });
      }
      assert.fail('El recorrido hizo un bucle sin esperar al huésped');
    },
  };
}

async function identify(subject, originalNeed = ORIGINAL_NEED) {
  let result;
  for (const message of ['Hola, soy Ale Ludueña', originalNeed, 'Está a mi nombre', 'para el 26', 'sí, esa fecha', 'sí, confirmo la reserva', 'sí, confirmo los contactos']) {
    subject.send(message); result = await subject.drive();
  }
  assert.equal(subject.searches.length, 1); assert.equal(subject.reads.length, 1);
  assert.equal(result.variables.contexto.contactos_confirmados, true);
  return result;
}

function assertContext(subject, result, expected) {
  assert.equal(result.variables.id_sesion, SESSION); assert.equal(result.variables.session_id, SESSION);
  assert.deepEqual(result.variables.contexto, expected); assert.equal(subject.states.size, 1);
  assert.equal(subject.searches.length, 1); assert.equal(subject.reads.length, 1);
  assert.deepEqual(visibleConversationHistory(result.variables.historial_conversacion, result.variables.conversation_history), visibleTranscript(result));
  assert.equal(visibleTranscript(result).some(turn => turn.content.includes(HIDDEN)), false);
}

test('Buscar deriva a Reserva futura y recupera el pedido original de ingreso con un único mensaje del destino', async () => {
  const subject = app(), result = await identify(subject);
  const destination = legacyDestination(subject.snapshot,'preparar_ingreso');
  assert.equal(result.status, 'awaiting_input'); assert.equal(result.trace.at(-1).flowId, destination.id);
  assert.equal(result.trace.at(-1).stepId, destination.steps[0].id); assert.equal(result.trace.at(-1).awaitingInput, 'reply');
  const handoff = subject.calls.filter(call => call.path === '/api/buscarReserva').at(-1), future = subject.calls.at(-1);
  assert.equal(handoff.output.intencion, 'reserva_identificada'); assert.equal(handoff.output.respuesta, '');
  assert.equal(future.path, '/api/reservaFutura'); assert.equal(future.output.intencion, 'consultar'); assert.equal(future.output.respuesta, '');
  assert.equal(future.body.mensaje_huesped, 'sí, confirmo los contactos'); assert.equal(future.body.respuesta_anterior, handoff.body.respuesta_anterior);
  const detector = subject.llms.find(call => call.id === 'RESERVA_FUTURA_SILENCIOSO');
  assert.equal(detector.input.recuperar_consulta_pendiente, true);
  assert.ok(detector.input.historial_conversacion.some(turn => turn.role === 'user' && turn.content === ORIGINAL_NEED));
  assert.equal(result.trace.filter(entry=>entry.flowId===destination.id&&entry.message?.trim()).length,1);
  const summary = visibleTranscript(result).filter(turn => turn.role === 'assistant' && /Identifiqué una reserva a nombre de Ale Ludueña/iu.test(turn.content));
  assert.equal(summary.length,1);assert.match(summary[0].content,/Casa de prueba/u);assert.match(summary[0].content,/Departamento 109/u);assert.match(summary[0].content,/26.*noviembre.*2026/iu);assert.match(summary[0].content,/29.*noviembre.*2026/iu);assert.match(summary[0].content,/personas: 4/u);
  assertContext(subject, result, handoff.output.contexto);
});

test('las siete intenciones recorren destinos editables en una sola sesión sin reconsultar ni cambiar la reserva', async () => {
  const subject = app(); let result = await identify(subject);
  const expected = structuredClone(result.variables.contexto);
  for (const [intention, message] of routes) {
    const beforeCalls = subject.calls.length, beforeMessages = visibleTranscript(result).length;
    const previousVisible = visibleTranscript(result).at(-1).content;
    subject.send(message); result = await subject.drive();
    const destination = legacyDestination(subject.snapshot,intention), call = subject.calls.at(-1);
    assert.equal(subject.calls.length, beforeCalls + 1); assert.equal(call.path, '/api/reservaFutura');
    assert.equal(call.body.respuesta_anterior, previousVisible); assert.equal(call.body.mensaje_huesped, message);
    assert.equal(call.output.intencion, canonical(intention)); assert.equal(call.output.respuesta, '');
    assert.equal(result.trace.at(-1).flowId, destination.id); assert.equal(result.trace.at(-1).awaitingInput, 'reply');
    assert.equal(result.status, 'awaiting_input'); assert.equal(visibleTranscript(result).length, beforeMessages + 2);
    assertContext(subject, result, expected);
  }
  assert.ok(visibleTranscript(result).length > 20, 'Se verifica también el historial anterior a la ventana nativa de 20 mensajes');
  assert.equal(subject.llms.length, subject.calls.length * 2);
  assert.ok(subject.llms.filter(call => call.id === 'RESERVA_FUTURA_SILENCIOSO').slice(1).every(call => call.input.recuperar_consulta_pendiente === false));
});

test('sin_definir espera e itera y volver_atras sólo entra en Buscar después de otro mensaje, conservando toda la prueba', async () => {
  const subject = app(); let result = await identify(subject);
  const expected = structuredClone(result.variables.contexto), beforeUnknown = subject.calls.length;
  subject.send('No sé todavía'); result = await subject.drive();
  assert.equal(subject.calls.length, beforeUnknown + 1); assert.equal(result.variables.intencion, 'sin_definir');
  assert.equal(result.trace.at(-1).flowId, FUTURE_RESERVATION_FLOW_ID); assert.equal(result.trace.at(-1).awaitingInput, 'reply');
  assert.match(result.trace.at(-1).message, /qué necesitás/iu); assertContext(subject, result, expected);
  subject.send('Sigo pensando'); result = await subject.drive();
  assert.equal(subject.calls.length, beforeUnknown + 2); assert.equal(result.variables.intencion, 'sin_definir'); assertContext(subject, result, expected);
  const beforeBack = subject.calls.length, searches = subject.searches.length, reads = subject.reads.length;
  subject.send('volver atrás'); result = await subject.drive();
  assert.equal(subject.calls.length, beforeBack + 1); assert.equal(subject.calls.at(-1).path, '/api/reservaFutura');
  assert.equal(result.variables.intencion, 'volver_atras'); assert.equal(result.trace.at(-1).flowId, FUTURE_RESERVATION_FLOW_ID);
  assert.match(result.trace.at(-1).stepName, /Volver a Buscar/iu); assert.equal(result.trace.at(-1).awaitingInput, 'reply');
  assert.match(result.trace.at(-1).message,/volvemos.*reserva/iu,'El retorno que espera otra entrada muestra el acuse conversacional');
  assert.equal(subject.calls.filter(call => call.path === '/api/buscarReserva').at(-1).output.intencion, 'reserva_identificada');
  assertContext(subject, result, expected);
  subject.send(routes[0][1]); result = await subject.drive();
  assert.deepEqual(subject.calls.slice(beforeBack + 1).map(call => call.path), ['/api/buscarReserva', '/api/reservaFutura']);
  assert.equal(subject.searches.length, searches); assert.equal(subject.reads.length, reads);
  assert.equal(subject.calls.at(-2).body.mensaje_huesped, routes[0][1]);
  assert.equal(result.trace.at(-1).flowId, legacyDestination(subject.snapshot,'consultar_reserva').id);
  assert.ok(result.trace.some(entry => entry.flowId === RESERVATION_SEARCH_FLOW_ID)); assertContext(subject, result, expected);
});
