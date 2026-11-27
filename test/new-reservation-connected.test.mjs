import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimpleConversationWorkspace } from '../lib/studio/simple-conversation-flows.mjs';
import { NEW_RESERVATION_FLOW_ID, NEW_RESERVATION_PROPERTY_FLOW_ID, NEW_RESERVATION_UNIT_FLOW_ID, COMMERCIAL_MANAGEMENT_FLOW_ID } from '../lib/studio/new-reservation-flows.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';
import { getFlowHttpApi } from '../lib/studio/flow-http.mjs';
import { prepareMobileTest, prepareMobileExecution } from '../lib/studio/mobile-tests.mjs';
import { prepareHttpRequest } from '../lib/studio/http-api.mjs';

const SNAPSHOT_ID = 'ae0029f1-c5e9-43ac-bfc1-e58c79dfac00';
const SESSION_ID = `studio_${SNAPSHOT_ID}_19ff8b04-52d0-49c3-90ee-e7ea9996137d`;
const H1 = '/api/chatExtractWithRespuestaIAHandler1';
const H2 = '/api/chatExtractWithRespuestaIAHandler2';
const H3 = '/api/chatExtractWithRespuestaIAHandler3';
const SEARCH = { nombre: 'María Pérez', checkin: '12/12/2026', checkout: '16/12/2026', zona: 'Centro', personas: 2 };
const PROPERTIES = [{ id: 'p-centro', nombre: 'Casa del Centro' }, { id: 'p-lago', nombre: 'Casa del Lago' }];
const UNITS = [{ id: 'u-1', nombre: 'Unidad jardín', roomTypeId: 't1', product_id: 'product1', capacidad: 2, totalRate: '400 USD' },
  { id: 'u-2', nombre: 'Unidad balcón', roomTypeId: 't2', product_id: 'product2', capacidad: 3, totalRate: '480 USD' }];
const h1 = (overrides = {}) => ({ respuesta: '¿Confirmás esta búsqueda para María, del 12 al 16 de diciembre, Centro, dos personas?',
  respuesta_ia: '¿Confirmás esta búsqueda para María, del 12 al 16 de diciembre, Centro, dos personas?',
  datos: structuredClone(SEARCH), completo: 1, confirmado: 0, zonasDisponibles: ['Centro', 'Lago'], propiedades: structuredClone(PROPERTIES), ...overrides });
const h2 = (overrides = {}) => ({ respuesta: 'La propiedad tiene jardín. ¿Querés ver sus departamentos?',
  datos: { nombre: SEARCH.nombre, checkin: SEARCH.checkin, checkout: SEARCH.checkout, personas: SEARCH.personas, propiedad_id: 'p-centro' },
  propiedadInfo: PROPERTIES[0], reiniciar_propiedad: 0, avanzar_departamentos: 0, departamentos: [], intencion: 'ver_mas_info', ...overrides });
const h3 = (overrides = {}) => ({ respuesta: 'La unidad tiene balcón. ¿Querés continuar con la reserva?',
  respuesta_ia: 'La unidad tiene balcón. ¿Querés continuar con la reserva?',
  datos: { nombre: SEARCH.nombre, checkin: SEARCH.checkin, checkout: SEARCH.checkout, personas: SEARCH.personas, propiedad_id: 'p-centro', departamento_id: 'u-2' },
  propiedadInfo: PROPERTIES[0], departamentoInfo: UNITS[1], reiniciar_propiedad: 0, reiniciar_departamento: 0, intencion: 'ver_mas_info_depto', ...overrides });

/** Exercise the saved definition and the mobile request boundary. Every HTTP
 * reply is a fixture; no network, model, availability or reservation API runs. */
function harness() {
  const snapshot = { ...prepareMobileTest(createSimpleConversationWorkspace()), id: SNAPSHOT_ID };
  const fixtures = {}, calls = [], queued = new Map(), probeResponses = [];
  const run = () => simulateFlow({ flow: snapshot.flows.find(flow => flow.id === snapshot.flowId), flows: snapshot.flows,
    genericApis: snapshot.genericApis, stepInputHistory: fixtures, sessionId: SESSION_ID });
  const save = (entry, value) => {
    const key = `${entry.flowId}:${entry.stepId}`;
    (fixtures[key] ||= [])[entry.visitIndex] = structuredClone(value);
  };
  return { snapshot, calls, run,
    queue(path, ...responses) { const pending = queued.get(path) || []; pending.push(...responses); queued.set(path, pending); },
    queueProbe(...responses) { probeResponses.push(...responses); },
    send(message) { const entry = run().trace.at(-1); assert.equal(entry.awaitingInput, 'reply', JSON.stringify(entry)); save(entry, message); },
    drive() {
      for (let index = 0; index < 24; index++) {
        const result = run(), entry = result.trace.at(-1);
        assert.notEqual(result.status, 'error', JSON.stringify(entry));
        assert.notEqual(result.status, 'limit', JSON.stringify(entry));
        if (entry.awaitingInput !== 'http') return result;
        const flow = snapshot.flows.find(item => item.id === entry.flowId), step = flow.steps.find(item => item.id === entry.stepId);
        const config = getFlowHttpApi(flow, step.operation, snapshot.genericApis).request;
        const prepared = prepareMobileExecution(snapshot, config, entry.inputs);
        const materialized = prepareHttpRequest(prepared.config, prepared.variables), path = new URL(materialized.url).pathname;
        const body = JSON.parse(materialized.body);
        const probe = path === H1 && entry.inputs['nr_request.interpretar_cambios'] === true;
        assert.ok(['/api/inicioConversacion', '/api/entryPoint', H1, H2, H3].includes(path), `Unexpected side-effect endpoint ${path}`);
        assert.equal(body[path === '/api/inicioConversacion' ? 'id_sesion' : 'session_id'], SESSION_ID);
        if ([H1, H2, H3].includes(path)) assert.equal(Object.hasOwn(body, 'interpretar_cambios'), false, 'the orchestration marker never changes the existing endpoint contract');
        let response;
        if (path === '/api/inicioConversacion') response = { id_sesion: SESSION_ID, intencion: 'nueva_reserva', respuesta: '', contexto: {} };
        else if (path === '/api/entryPoint') response = { session_id: SESSION_ID, idioma: 'es' };
        else if (probe) {
          assert.equal(body.respuesta_ia, '', 'an interpretation probe cannot confirm a search using the previous unit/property response');
          const current = result.variables.nueva_reserva;
          const properties = current.properties.length ? current.properties : PROPERTIES;
          const units = current.units.length ? current.units : UNITS;
          const fallback = h1({ datos: structuredClone(body.datos), confirmado: 0,
            propiedades: properties.map(property => ({ ...property, departamentos_disponibles: structuredClone(units) })) });
          const next = probeResponses.length ? probeResponses.shift() : fallback;
          response = typeof next === 'function' ? next({ body, state: structuredClone(current), fallback }) : next;
          if (!Object.hasOwn(response, 'status')) assert.equal(response.confirmado, 0, 'a probe result must not authorize advancing the search');
        }
        else {
          const pending = queued.get(path);
          assert.ok(pending?.length, `No fixture queued for ${path}: ${JSON.stringify(body)}`);
          const next = pending.shift();
          response = typeof next === 'function' ? next({ body, state: structuredClone(result.variables.nueva_reserva) }) : next;
        }
        calls.push({ path, body, probe, response: structuredClone(response) });
        save(entry, response?.status !== undefined && Object.hasOwn(response, 'body') ? response : { ok: true, status: 200, body: response });
      }
      assert.fail('Flow did not wait for the guest after 24 mocked HTTP responses');
    },
  };
}

function start(subject, firstResponse = h1()) {
  subject.queue(H1, firstResponse);
  subject.send('Soy María Pérez. Busco alojamiento del 12 al 16 de diciembre de 2026, Centro, dos personas.');
  return subject.drive();
}

function confirmSearch(subject) {
  subject.queue(H1, h1({ confirmado: 1, respuesta: 'Estas son las propiedades para tu búsqueda.' }));
  subject.send('Sí, confirmo la búsqueda.');
  return subject.drive();
}

function showUnits(subject, property = 'p-centro') {
  subject.queue(H2, h2());
  subject.send(property);
  subject.drive();
  subject.queue(H2, h2({ intencion: 'ver_departamentos', avanzar_departamentos: 1, departamentos: structuredClone(UNITS), respuesta: 'Estas son las unidades disponibles.' }));
  subject.send('Quiero ver los departamentos.');
  return subject.drive();
}

test('nueva reserva recorre Inicio, búsqueda, propiedad y unidad con una sesión y termina en gestión comercial sin pagos', () => {
  const subject = harness();
  let result = start(subject);
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_FLOW_ID);
  assert.match(result.trace.at(-1).message, /Confirmás/iu);
  assert.equal(subject.calls.filter(call => call.path === H2).length, 0);
  assert.equal(subject.calls.find(call => call.path === H1).body.user_message, subject.calls[0].body.mensaje_huesped);
  assert.equal(result.variables.conversation_history.some(turn => /derivación.*pendiente/iu.test(turn.content)), false);

  result = confirmSearch(subject);
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_PROPERTY_FLOW_ID);
  assert.match(result.trace.at(-1).message, /Casa del Centro/u);
  assert.match(result.trace.at(-1).message, /Casa del Lago/u);
  assert.equal(subject.calls.filter(call => call.path === H2).length, 0);

  result = showUnits(subject);
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_UNIT_FLOW_ID);
  assert.match(result.trace.at(-1).message, /Unidad jardín/u);
  assert.equal(subject.calls.at(-1).body.propiedad_id, 'p-centro');
  assert.equal(subject.calls.filter(call => call.path === H3).length, 0);

  subject.queue(H3, h3()); subject.send('2'); result = subject.drive();
  assert.equal(subject.calls.at(-1).body.departamento_id, 'u-2');
  assert.equal(subject.calls.at(-1).body.datos.zona, 'Centro');
  assert.match(result.trace.at(-1).message, /balcón/u);
  subject.queue(H3, h3({ intencion: 'proceder_reserva', respuesta: 'Continuemos con la gestión de tu reserva.' }));
  subject.send('Quiero reservar.'); result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
  assert.ok(subject.calls.every(call => !/testProcesadorReserva|stripe|sms|wubookCrearReserva/iu.test(call.path)));
  assert.equal(result.variables.session_id, SESSION_ID);
});

test('una elección ajena o ambigua no selecciona propiedad ni unidad automáticamente', () => {
  const subject = harness(); start(subject); confirmSearch(subject);
  for (const message of ['p-inventada', 'me gustan ambas']) {
    const before = subject.calls.length; subject.send(message); const result = subject.drive();
    assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_PROPERTY_FLOW_ID);
    assert.equal(subject.calls.length, before + 1);
    assert.ok(subject.calls.slice(before).every(call => call.path === H1 && call.probe));
  }
  showUnits(subject, '1');
  for (const message of ['u-ajena', 'cualquiera']) {
    const before = subject.calls.length; subject.send(message); const result = subject.drive();
    assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_UNIT_FLOW_ID);
    assert.equal(subject.calls.length, before + 1);
    assert.ok(subject.calls.slice(before).every(call => call.path === H1 && call.probe));
  }
  subject.queue(H3, h3({ datos: { ...h3().datos, departamento_id: 'u-1' }, departamentoInfo: UNITS[0] }));
  subject.send('u-1'); subject.drive(); assert.equal(subject.calls.at(-1).body.departamento_id, 'u-1');
});

test('HANDLER2 usa respuesta sin alias, conserva zona y no avanza cuando la lista de unidades está vacía', () => {
  const subject = harness(); start(subject); confirmSearch(subject);
  subject.queue(H2, h2()); subject.send('p-centro'); let result = subject.drive();
  assert.match(result.trace.at(-1).message, /jardín/u);
  const visibleReply = result.trace.at(-1).message;
  assert.equal(subject.calls.at(-1).body.datos.zona, 'Centro');
  subject.queue(H2, h2({ intencion: 'ver_departamentos', avanzar_departamentos: 1, departamentos: [], respuesta: 'No pude obtener las unidades para esa propiedad.' }));
  subject.send('Mostrame los departamentos.'); result = subject.drive();
  assert.equal(subject.calls.at(-1).body.respuesta_ia, visibleReply);
  assert.equal(subject.calls.at(-1).body.datos.zona, 'Centro');
  assert.equal(subject.calls.filter(call => call.path === H3).length, 0);
  assert.equal(result.status, 'awaiting_input');
});

test('retroceder desde una unidad permite otra unidad y después otra propiedad sin perder los criterios', () => {
  const subject = harness(); start(subject); confirmSearch(subject); showUnits(subject);
  subject.queue(H3, h3()); subject.send('u-2'); subject.drive();
  subject.queue(H3, h3({ intencion: 'cambiar_departamento', reiniciar_departamento: 1, respuesta: 'Elegí otra unidad.' }));
  subject.send('Quiero cambiar de departamento.'); let result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_UNIT_FLOW_ID);
  subject.queue(H3, h3({ datos: { ...h3().datos, departamento_id: 'u-1' }, departamentoInfo: UNITS[0] }));
  subject.send('1'); subject.drive(); assert.equal(subject.calls.at(-1).body.departamento_id, 'u-1');
  subject.queue(H3, h3({ intencion: 'cambiar_propiedad', reiniciar_propiedad: 1,
    datos: { ...h3().datos, propiedad_id: null, departamento_id: null }, respuesta: 'Podés elegir otra propiedad.' }));
  subject.send('Prefiero cambiar de propiedad.'); result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_PROPERTY_FLOW_ID);
  subject.queue(H2, h2({ propiedadInfo: PROPERTIES[1], datos: { ...h2().datos, propiedad_id: 'p-lago' } }));
  subject.send('2'); subject.drive();
  assert.equal(subject.calls.at(-1).body.propiedad_id, 'p-lago');
  assert.equal(subject.calls.at(-1).body.datos.zona, 'Centro');
  assert.equal(subject.calls.at(-1).body.departamento_id, undefined);
});

test('un error HTTP y una salida inválida conservan los criterios para reintentar sin ejecutar compra', () => {
  const subject = harness(); start(subject); confirmSearch(subject);
  subject.queue(H2, { ok: false, status: 503, body: { error: 'Fixture: temporalmente indisponible' } });
  subject.send('1'); let result = subject.drive();
  assert.equal(result.status, 'awaiting_input');
  subject.queue(H2, h2()); subject.send('/reintentar'); result = subject.drive();
  assert.equal(subject.calls.at(-1).path, H2);
  assert.equal(subject.calls.at(-1).body.propiedad_id, 'p-centro');
  assert.equal(subject.calls.at(-1).body.datos.zona, 'Centro');
  assert.equal(subject.calls.at(-1).body.user_message, '1', 'el reintento conserva la elección que quedó sin respuesta');
  subject.queue(H2, { respuesta: 'No debe alcanzar para avanzar.' }); subject.send('Ver unidades.'); result = subject.drive();
  assert.equal(result.status, 'awaiting_input');
  assert.equal(subject.calls.filter(call => call.path === H3).length, 0);
  assert.notEqual(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
});

test('cambiar fechas desde una unidad vuelve a búsqueda, invalida las elecciones y exige una confirmación nueva', () => {
  const subject = harness(); start(subject); confirmSearch(subject); showUnits(subject);
  subject.queue(H3, h3()); subject.send('u-2'); subject.drive();
  const beforeChange = subject.calls.length;
  subject.send('/cambiar fechas'); let result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_FLOW_ID);
  assert.equal(subject.calls.length, beforeChange);
  assert.match(result.trace.at(-1).message, /nuevas fechas/iu);
  const changed = { ...SEARCH, checkin: '18/12/2026', checkout: '21/12/2026' };
  subject.queue(H1, h1({ datos: changed, respuesta: '¿Confirmás del 18 al 21 de diciembre para dos personas en Centro?' }));
  subject.send('Del 18 al 21 de diciembre de 2026.'); result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_FLOW_ID);
  assert.equal(subject.calls.at(-1).path, H1);
  assert.equal(subject.calls.at(-1).body.datos.zona, 'Centro');
  assert.equal(subject.calls.at(-1).body.datos.personas, 2);
  assert.equal(subject.calls.at(-1).body.datos.checkin, null);
  assert.equal(subject.calls.at(-1).body.datos.checkout, null);
  assert.equal(subject.calls.at(-1).body.datos.propiedad_id, undefined);
  assert.equal(subject.calls.at(-1).body.datos.departamento_id, undefined);
  const before = subject.calls.filter(call => call.path === H2).length;
  subject.queue(H1, h1({ datos: changed, confirmado: 1, respuesta: 'Estas son las propiedades para las nuevas fechas.' }));
  subject.send('Sí, confirmo las nuevas fechas.'); result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_PROPERTY_FLOW_ID);
  assert.equal(subject.calls.filter(call => call.path === H2).length, before);
  subject.queue(H2, h2({ datos: { nombre: changed.nombre, checkin: changed.checkin, checkout: changed.checkout, personas: changed.personas, propiedad_id: 'p-lago' }, propiedadInfo: PROPERTIES[1] }));
  subject.send('p-lago'); subject.drive();
  assert.equal(subject.calls.at(-1).body.propiedad_id, 'p-lago');
  assert.equal(subject.calls.at(-1).body.datos.checkin, '18/12/2026');
  assert.equal(subject.calls.at(-1).body.datos.checkout, '21/12/2026');
  assert.equal(subject.calls.at(-1).body.departamento_id, undefined);
});

test('una intención desconocida del modelo no autoriza avanzar a compra', () => {
  const subject = harness(); start(subject); confirmSearch(subject); showUnits(subject);
  subject.queue(H3, h3({ intencion: 'compra_confirmada_inventada', respuesta: 'La reserva ya está pagada y confirmada.' }));
  subject.send('u-2'); const result = subject.drive();
  assert.equal(result.status, 'awaiting_input');
  assert.notEqual(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
  assert.doesNotMatch(result.trace.at(-1).message, /pagada y confirmada/iu);
  assert.equal(subject.calls.filter(call => call.path === H3).length, 1);
  assert.ok(subject.calls.every(call => [H1, H2, H3, '/api/inicioConversacion', '/api/entryPoint'].includes(call.path)));
});

test('seleccionar una opción no acepta la etapa siguiente aunque la IA devuelva una intención de avance', () => {
  const subject = harness(); start(subject); confirmSearch(subject);
  const available = h2({ intencion: 'ver_departamentos', avanzar_departamentos: 1, departamentos: structuredClone(UNITS) });
  subject.queue(H2, available); subject.send('1'); let result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_PROPERTY_FLOW_ID);
  assert.equal(subject.calls.filter(call => call.path === H3).length, 0);
  subject.queue(H2, available); subject.send('Quiero ver los departamentos.'); result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_UNIT_FLOW_ID);
  subject.queue(H3, h3({ intencion: 'proceder_reserva' })); subject.send('u-2'); result = subject.drive();
  assert.notEqual(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
  subject.queue(H3, h3({ intencion: 'proceder_reserva' })); subject.send('Sí'); result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
});

for (const stage of ['unit', 'properties']) for (const change of [
  { name: 'fechas', message: 'Mejor cambiemos al 18 al 21 de diciembre de 2026.', data: { ...SEARCH, checkin: '18/12/2026', checkout: '21/12/2026' } },
  { name: 'zona', message: 'Prefiero buscar en Catedral.', data: { ...SEARCH, zona: 'Catedral' }, properties: [{ id: 'p-catedral', nombre: 'Refugio Catedral' }] },
  { name: 'personas', message: 'Al final vamos tres personas.', data: { ...SEARCH, personas: 3 } },
]) test(`a natural ${change.name} correction from ${stage} returns to H1 once and invalidates every dependent choice`, () => {
  const subject = harness(); start(subject); confirmSearch(subject);
  if (stage === 'unit') {
    showUnits(subject); subject.queue(H3, h3()); subject.send('u-2'); subject.drive();
  }
  const properties = change.properties || PROPERTIES;
  subject.queueProbe(h1({ datos: change.data, confirmado: 0, propiedades: properties,
    respuesta: 'Revisá los nuevos datos de la búsqueda.' }));
  const before = subject.calls.length;
  subject.send(change.message); let result = subject.drive();
  assert.deepEqual(subject.calls.slice(before).map(call => [call.path, call.probe]), [[H1, true]], 'the original message is neither lost nor sent twice across flow handoffs');
  assert.equal(subject.calls.at(-1).body.user_message, change.message);
  assert.equal(subject.calls.at(-1).body.respuesta_ia, '');
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_FLOW_ID);
  assert.deepEqual(result.variables.nueva_reserva.data, change.data);
  assert.equal(result.variables.nueva_reserva.confirmed, false);
  assert.equal(result.variables.nueva_reserva.propertyId, null);
  assert.equal(result.variables.nueva_reserva.unitId, null);
  assert.equal(result.variables.nueva_reserva.availabilityKey, null);
  assert.equal(result.variables.nueva_reserva.unitsKey, null);
  assert.deepEqual(result.variables.nueva_reserva.properties, []);
  assert.deepEqual(result.variables.nueva_reserva.units, []);
  if (stage === 'unit') assert.equal(result.variables.nueva_reserva.preference.unit.id, 'u-2', 'historical preference is distinct from a current selection');
  const summary = result.trace.at(-1).message;
  subject.queue(H1, h1({ datos: change.data, confirmado: 1, propiedades: properties, respuesta: 'Estas son las opciones para los datos nuevos.' }));
  subject.send('Sí, confirmo esta búsqueda actualizada.'); result = subject.drive();
  assert.equal(subject.calls.at(-1).path, H1); assert.equal(subject.calls.at(-1).probe, false);
  assert.equal(subject.calls.at(-1).body.respuesta_ia, summary);
  assert.deepEqual(subject.calls.at(-1).body.datos, change.data);
  assert.equal(result.trace.at(-1).flowId, NEW_RESERVATION_PROPERTY_FLOW_ID);
  assert.deepEqual(result.variables.nueva_reserva.properties.map(property => property.id), properties.map(property => property.id));
  assert.equal(result.variables.nueva_reserva.unitId, null);
});

const STUDIOS = [
  { id: '103', nombre: 'Studio 103 con balcón', descripcion_corta: 'Monoambiente con balcón y vista al jardín.', capacidad: 2, roomTypeId: 't103', product_id: 'prod103', totalRate: '600 USD' },
  { id: '105', nombre: 'Studio 105 luminoso', descripcion_corta: 'Monoambiente luminoso con cocina equipada.', capacidad: 3, roomTypeId: 't105', product_id: 'prod105', totalRate: '800 USD' },
];
function studioList(subject) {
  start(subject); confirmSearch(subject);
  subject.queue(H2, h2()); subject.send('p-centro'); subject.drive();
  subject.queue(H2, h2({ intencion: 'ver_departamentos', avanzar_departamentos: 1, departamentos: STUDIOS }));
  subject.send('Quiero ver los departamentos.'); return subject.drive();
}
const selectedStudioResponse = ({ body }) => h3({
  datos: { ...body.datos, propiedad_id: body.propiedad_id, departamento_id: body.departamento_id },
  departamentoInfo: STUDIOS.find(unit => unit.id === body.departamento_id),
  intencion: 'ver_mas_info_depto', respuesta: 'Esta unidad tiene cocina equipada y espacio para tu estadía.',
});

test('natural selection 103 → 105 → 103 rechecks current availability and closes only after a later explicit purchase intention', () => {
  const subject = harness(); let result = studioList(subject);
  assert.match(result.trace.at(-1).message, /Monoambiente con balcón y vista al jardín\./u);
  assert.match(result.trace.at(-1).message, /Monoambiente luminoso con cocina equipada\./u);
  assert.match(result.trace.at(-1).message, /Tarifa: USD 600 más impuestos/u);
  assert.match(result.trace.at(-1).message, /Tarifa: USD 800 más impuestos/u);
  for (const [message, unitId] of [['Elijo el Studio 103 con balcón.', '103'], ['Prefiero el Studio 105 luminoso.', '105'], ['Vuelvo al Studio 103 con balcón.', '103']]) {
    const before = subject.calls.length;
    subject.queue(H3, selectedStudioResponse); subject.send(message); result = subject.drive();
    assert.deepEqual(subject.calls.slice(before).map(call => [call.path, call.probe]), [[H1, true], [H3, false]]);
    assert.equal(subject.calls.at(-1).body.user_message, message);
    assert.equal(subject.calls.at(-1).body.departamento_id, unitId);
    assert.equal(result.variables.nueva_reserva.unitId, unitId);
    assert.equal(result.variables.nueva_reserva.stage, 'unit');
    assert.notEqual(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
    assert.doesNotMatch(result.trace.at(-1).message, /¿Querés continuar con la gestión de la reserva\?/u);
  }
  assert.deepEqual(subject.calls.filter(call => call.path === H3).map(call => call.body.departamento_id), ['103', '105', '103']);
  subject.queue(H3, ({ body }) => ({ ...selectedStudioResponse({ body }), intencion: 'proceder_reserva', respuesta: 'Continuemos con tu elección.' }));
  subject.send('Quiero reservar esta unidad.'); result = subject.drive();
  assert.equal(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
  assert.equal(result.variables.gestion_comercial.departamento.id, '103');
  assert.equal(result.variables.gestion_comercial.departamento.totalRate, '600 USD');
  assert.deepEqual(result.variables.gestion_comercial.datos, SEARCH);
  assert.match(result.trace.at(-1).message, /todavía no está creada ni confirmada/u);
});

test('a remembered unit missing from refreshed H1 availability is never selected or described as currently available', () => {
  const subject = harness(); studioList(subject);
  subject.queue(H3, selectedStudioResponse); subject.send('Elijo el Studio 103 con balcón.'); subject.drive();
  subject.queueProbe(h1({ datos: SEARCH, propiedades: [{ ...PROPERTIES[0], departamentos_disponibles: [STUDIOS[1]] }] }));
  subject.queue(H2, h2({ intencion: 'ver_departamentos', avanzar_departamentos: 1, departamentos: [STUDIOS[1]] }));
  const before = subject.calls.length;
  subject.send('Quiero volver al Studio 103 con balcón.'); let result = subject.drive();
  assert.deepEqual(subject.calls.slice(before).map(call => call.path), [H1, H2]);
  assert.equal(result.variables.nueva_reserva.unitId, null);
  assert.equal(result.variables.nueva_reserva.preference.unit.id, '103');
  assert.deepEqual(result.variables.nueva_reserva.units.map(unit => unit.id), ['105']);
  assert.doesNotMatch(result.trace.at(-1).message, /^\d+\. Studio 103/mu);
  assert.match(result.trace.at(-1).message, /Studio 103.*ya no figura/u);
  const beforeSecond = subject.calls.length;
  subject.send('Elijo el Studio 103 con balcón.'); result = subject.drive();
  assert.ok(subject.calls.slice(beforeSecond).every(call => call.path === H1 && call.probe));
  assert.equal(result.variables.nueva_reserva.unitId, null);
  assert.notEqual(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
});

test('availability questions use a real fresh H1 result and do not produce a false claim that the system cannot check', () => {
  const subject = harness(); studioList(subject);
  subject.queue(H3, selectedStudioResponse); subject.send('Elijo el Studio 103 con balcón.'); subject.drive();
  const before = subject.calls.length;
  subject.send('¿Sigue disponible para estas fechas?'); let result = subject.drive();
  assert.deepEqual(subject.calls.slice(before).map(call => [call.path, call.probe]), [[H1, true]]);
  assert.match(result.trace.at(-1).message, /Consulté la disponibilidad.*12\/12\/2026.*16\/12\/2026/u);
  assert.match(result.trace.at(-1).message, /Studio 103 con balcón.*figura disponible/u);
  assert.doesNotMatch(result.trace.at(-1).message, /no puedo.*(?:consultar|verificar)|no tengo acceso/iu);
  subject.queue(H3, ({ body }) => ({ ...selectedStudioResponse({ body }), respuesta: 'No puedo consultar disponibilidad en tiempo real. Consultá con el anfitrión.' }));
  subject.send('Contame más de la unidad.'); result = subject.drive();
  assert.match(result.trace.at(-1).message, /Consulté la disponibilidad/u);
  assert.doesNotMatch(result.trace.at(-1).message, /no puedo.*consultar|consultá con el anfitrión/iu);
  assert.equal(result.variables.nueva_reserva.stage, 'unit');
});

test('a failed interpretation probe retries the original message once and then resumes its original unit handler', () => {
  const subject = harness(); studioList(subject);
  subject.queue(H3, selectedStudioResponse); subject.send('Elijo el Studio 103 con balcón.'); subject.drive();
  const message = 'Contame más de esta unidad.';
  subject.queueProbe({ ok: false, status: 503, body: { error: 'Fixture: unavailable interpretation' } });
  const beforeFailure = subject.calls.length;
  subject.send(message); let result = subject.drive();
  assert.deepEqual(subject.calls.slice(beforeFailure).map(call => [call.path, call.probe]), [[H1, true]]);
  assert.equal(result.variables.nueva_reserva.unitId, '103');
  assert.equal(result.variables.nueva_reserva.retryRequest.request.user_message, message);
  assert.equal(result.variables.nueva_reserva.retryRequest.request.interpretar_cambios, true);
  subject.queue(H3, selectedStudioResponse);
  const beforeRetry = subject.calls.length;
  subject.send('/reintentar'); result = subject.drive();
  const retried = subject.calls.slice(beforeRetry);
  assert.deepEqual(retried.map(call => [call.path, call.probe]), [[H1, true], [H3, false]]);
  assert.ok(retried.every(call => call.body.user_message === message));
  assert.equal(retried[0].body.respuesta_ia, '');
  assert.equal(result.variables.nueva_reserva.unitId, '103');
  assert.equal(result.variables.nueva_reserva.retryRequest, null);
  assert.equal(result.variables.nueva_reserva.stage, 'unit');
});

test('requesting a newly unavailable different unit cannot silently preserve and purchase the previous unit', () => {
  const subject = harness(); studioList(subject);
  subject.queue(H3, selectedStudioResponse); subject.send('Elijo el Studio 103 con balcón.'); subject.drive();
  subject.queueProbe(h1({ datos: SEARCH, propiedades: [{ ...PROPERTIES[0], departamentos_disponibles: [STUDIOS[0]] }] }));
  subject.queue(H2, h2({ intencion: 'ver_departamentos', avanzar_departamentos: 1, departamentos: [STUDIOS[0]] }));
  const before = subject.calls.length;
  subject.send('Prefiero el Studio 105 luminoso.'); let result = subject.drive();
  assert.deepEqual(subject.calls.slice(before).map(call => call.path), [H1, H2]);
  assert.equal(result.variables.nueva_reserva.unitId, null);
  assert.deepEqual(result.variables.nueva_reserva.units.map(unit => unit.id), ['103']);
  assert.match(result.trace.at(-1).message, /Studio 105.*ya no figura/u);
  assert.doesNotMatch(result.trace.at(-1).message, /^\d+\. Studio 105/mu);
  assert.notEqual(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
  const beforeAttempt = subject.calls.length;
  subject.send('Quiero reservar el Studio 105 luminoso.'); result = subject.drive();
  assert.ok(subject.calls.slice(beforeAttempt).every(call => call.path === H1 && call.probe));
  assert.equal(result.variables.nueva_reserva.unitId, null);
  assert.notEqual(result.trace.at(-1).flowId, COMMERCIAL_MANAGEMENT_FLOW_ID);
});
