import test from 'node:test';
import assert from 'node:assert/strict';
import { runNewReservation as run, NEW_RESERVATION_OPERATION, isNewReservationStep } from '../lib/studio/new-reservation-logic.mjs';

const datos = { nombre: 'Ale Ludueña', checkin: '01/12/2026', checkout: '05/12/2026', zona: 'Centro', personas: 2 };
const propiedades = [{ id: 'p1', nombre: 'Casa del Lago', api_key: 'PRIVATE', chatbot_rate: 'SECRET', departamentos_disponibles: [] }, { id: 'p2', nombre: 'Otra Casa', token: 'PRIVATE' }];
const departamentos = [{ id: 'u1', nombre: 'Departamento 1', product_id: 'prod1', roomTypeId: 77, totalRate: '400 USD', api_key: 'PRIVATE' }, { id: 'u2', nombre: 'Departamento 2', totalRate: 'Consultar' }];
const search = (overrides = {}) => ({ respuesta: 'Confirmada la búsqueda. Elegí propiedad.', datos, completo: 1, confirmado: 1, propiedades, ...overrides });
const property = (overrides = {}) => ({ respuesta: 'Información de la propiedad.', datos: { nombre: datos.nombre, checkin: datos.checkin, checkout: datos.checkout, personas: 2 }, intencion: 'ninguna', reiniciar_propiedad: 0, avanzar_departamentos: 0, departamentos: [], ...overrides });
const unit = (overrides = {}) => ({ respuesta: 'Información de la unidad.', datos: { nombre: datos.nombre, checkin: datos.checkin, checkout: datos.checkout, personas: 2 }, intencion: 'ninguna', reiniciar_propiedad: 0, reiniciar_departamento: 0, ...overrides });
// Legacy phase assertions resolve the new preliminary H1 check separately.
// Dedicated tests below exercise the preliminary boundary and changed criteria.
const apply = (current, action, extras = {}) => {
  const next = run(action, { state: current.state, ...extras });
  if (action !== 'input' || !next.state.probe) return next;
  const propiedades = current.state.properties.map(item => ({ ...item,
    departamentos_disponibles: current.state.units.map(unit => ({ ...unit })) }));
  return run('result', { state: next.state, response: search({ datos: current.state.data, propiedades, confirmado: 0 }) });
};
function propertiesReady() { return apply(run('enter', { message: 'Quiero reservar' }), 'result', { response: search() }); }
function propertyReady() { return apply(apply(propertiesReady(), 'input', { message: '1' }), 'result', { response: property() }); }
function unitsReady() { return apply(apply(propertyReady(), 'input', { message: 'Quiero ver departamentos' }), 'result', { response: property({ intencion: 'ver_departamentos', avanzar_departamentos: 1, departamentos }) }); }
function unitReady() { return apply(apply(unitsReady(), 'input', { message: '1' }), 'result', { response: unit() }); }

test('operation detection and pure calls use only the agreed input contract', () => {
  assert.equal(NEW_RESERVATION_OPERATION, 'new-reservation');
  assert.equal(isNewReservationStep({ type: 'api', apiMode: 'local', operation: NEW_RESERVATION_OPERATION }), true);
  assert.equal(isNewReservationStep({ type: 'api', apiMode: 'http', operation: NEW_RESERVATION_OPERATION }), false);
  const original = { stage: 'search', data: datos, api_key: 'PRIVATE' }, frozen = structuredClone(original);
  const output = run('input', { state: original, message: 'sí' });
  assert.deepEqual(original, frozen);
  assert.equal(output.route, 'call_search');
  assert.deepEqual(output.request, { datos, user_message: 'sí' });
  assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
});

test('H1 needs confirmed, complete, valid canonical data AND properties before it advances', () => {
  for (const response of [search({ confirmado: 0 }), search({ completo: 0 }), search({ propiedades: [] }), search({ confirmado: true }), search({ datos: { ...datos, checkout: '01/12/2026' } })]) {
    const result = apply(run('enter', { message: 'quiero reservar' }), 'result', { response });
    assert.equal(result.route, 'wait_search');
    assert.equal(result.state.confirmed, false);
  }
  const ready = propertiesReady();
  assert.equal(ready.route, 'wait_properties');
  assert.equal(ready.state.confirmed, true);
  assert.match(ready.message, /1\. Casa del Lago/u);
  assert.equal(JSON.stringify(ready).includes('PRIVATE'), false);
  assert.equal(JSON.stringify(ready).includes('SECRET'), false);
});

test('invalid and ambiguous selections cannot call a property/unit handler or choose an arbitrary option', () => {
  const ready = propertiesReady();
  for (const message of ['99', 'p9', 'Casa', 'quiero la mejor']) assert.equal(apply(ready, 'input', { message }).route, 'wait_properties');
  const ambiguous = { ...ready.state, properties: [{ id: 'a', nombre: 'Igual' }, { id: 'b', nombre: 'Igual' }] };
  assert.equal(apply({ state: ambiguous }, 'input', { message: 'Igual' }).route, 'wait_properties');
  for (const message of ['1', 'p1', 'casa del lago']) assert.equal(apply(ready, 'input', { message }).request.propiedad_id, 'p1');
});

test('selection alone cannot skip the property conversation even if H2 says advance', () => {
  const selected = apply(propertiesReady(), 'input', { message: '1' });
  const resumed = apply(selected, 'resume', { message: 'stale message' });
  assert.equal(resumed.route, 'call_property');
  assert.deepEqual(resumed.request, selected.request);
  const result = apply(selected, 'result', { response: property({ intencion: 'ver_departamentos', avanzar_departamentos: 1, departamentos }) });
  assert.equal(result.route, 'wait_property');
  assert.equal(result.state.data.zona, 'Centro');
  assert.equal(result.state.pending, null);
  assert.equal(result.state.selectionOnly, false);
});

test('units require matching intention, matching flag and a usable list', () => {
  for (const response of [property({ intencion: 'ver_departamentos', departamentos }), property({ avanzar_departamentos: 1, departamentos }), property({ intencion: 'ver_departamentos', avanzar_departamentos: 1 })]) {
    const result = apply(apply(propertyReady(), 'input', { message: 'unidades' }), 'result', { response });
    assert.equal(result.route, 'wait_property');
    assert.equal(result.state.unitId, null);
  }
  const result = unitsReady();
  assert.equal(result.route, 'wait_units');
  assert.equal(result.state.units[0].roomTypeId, '77');
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
});

test('H3 retains unit for information and blocks accidental commercial progression', () => {
  const selected = apply(unitsReady(), 'input', { message: '1' });
  assert.equal(selected.request.departamento_id, 'u1');
  const result = apply(selected, 'result', { response: unit({ intencion: 'proceder_reserva' }) });
  assert.equal(result.route, 'wait_unit');
  assert.equal(result.handoff, undefined);
  for (const intention of ['ninguna', 'ver_mas_info_depto', 'ver_mas_info_propiedad', 'unexpected']) {
    const informed = apply(apply(unitReady(), 'input', { message: 'más información' }), 'result', { response: unit({ intencion: intention }) });
    assert.equal(informed.route, 'wait_unit');
    assert.equal(informed.state.unitId, 'u1');
  }
  const denied = apply(apply(unitReady(), 'input', { message: 'No quiero reservar' }), 'result', { response: unit({ intencion: 'proceder_reserva' }) });
  assert.equal(denied.route, 'wait_unit');
});

test('explicit purchase intent yields a public commercial summary without creating a reservation', () => {
  const ready = unitReady(), called = apply(ready, 'input', { message: 'quiero reservar' });
  const result = apply(called, 'result', { response: unit({ intencion: 'proceder_reserva' }) });
  assert.equal(result.route, 'commercial');
  assert.equal(result.request, null);
  assert.deepEqual(result.handoff.datos, datos);
  assert.equal(result.handoff.propiedad.id, 'p1');
  assert.equal(result.handoff.departamento.id, 'u1');
  assert.match(result.message, /todavía no está creada ni confirmada/u);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
});

test('backtracking and classified changes clear dependent selections and rates', () => {
  const ready = unitReady();
  const toUnits = apply(ready, 'input', { message: '/volver' });
  assert.equal(toUnits.route, 'wait_units'); assert.equal(toUnits.state.unitId, null); assert.equal(toUnits.state.propertyId, 'p1');
  const propertyBack = apply(apply(ready, 'input', { message: 'otra propiedad' }), 'result', { response: unit({ intencion: 'cambiar_propiedad', reiniciar_propiedad: 1 }) });
  assert.equal(propertyBack.route, 'wait_properties'); assert.equal(propertyBack.state.propertyId, null); assert.deepEqual(propertyBack.state.units, []);
  const deptBack = apply(apply(ready, 'input', { message: 'otro departamento' }), 'result', { response: unit({ intencion: 'cambiar_departamento', reiniciar_departamento: 1 }) });
  assert.equal(deptBack.route, 'wait_units'); assert.equal(deptBack.state.unitId, null);
});

test('explicit corrections invalidate confirmation, lists and selections without calling H1', () => {
  for (const [command, keys] of [['fechas', ['checkin', 'checkout']], ['zona', ['zona']], ['personas', ['personas']], ['nombre', ['nombre']]]) {
    const result = apply(unitReady(), 'input', { message: `/cambiar ${command}` });
    assert.equal(result.route, 'wait_search'); assert.equal(result.request, null); assert.equal(result.state.confirmed, false);
    assert.deepEqual(result.state.properties, []); assert.deepEqual(result.state.units, []); assert.equal(result.state.propertyId, null); assert.equal(result.state.unitId, null);
    for (const key of keys) assert.equal(result.state.data[key], null);
    const entered = apply(result, 'enter', { message: `/cambiar ${command}` });
    assert.equal(entered.route, 'wait_search'); assert.equal(entered.request, null); assert.equal(entered.state.returningToSearch, false);
    assert.equal(apply(entered, 'input', { message: 'nuevo dato' }).route, 'call_search');
  }
});

test('errors retry the original request, while malformed responses never advance', () => {
  const request = apply(unitsReady(), 'input', { message: '1' });
  for (const action of ['error', 'result']) {
    const failed = apply(request, action, { response: { respuesta: 'broken' } });
    assert.equal(failed.route, 'wait_unit'); assert.equal(failed.state.pending, null);
    assert.equal(apply(failed, 'resume').route, 'wait_unit');
    const retried = apply(failed, 'input', { message: '/reintentar' });
    assert.equal(retried.route, 'call_unit'); assert.deepEqual(retried.request, request.request); assert.equal(retried.request.user_message, '1');
    assert.equal(retried.state.selectionOnly, true);
  }
});

test('rendering stays within WhatsApp limit while retaining the full catalog for ten-card pages', () => {
  const many = Array.from({ length: 100 }, (_, index) => ({ id: `p${index}`, nombre: `Propiedad ${index} ${'a'.repeat(190)}` }));
  const result = apply(run('enter', { message: 'reservar' }), 'result', { response: search({ propiedades: many }) });
  assert.ok(result.message.length <= 4096); assert.equal(result.state.properties.length, 100); assert.equal(result.attachments[0].items.length,10);
  assert.equal(apply(result, 'input', { message: 'p99' }).route, 'wait_properties');
  const longReply = apply(apply(unitReady(), 'input', { message: 'info' }), 'result', { response: unit({ respuesta: 'a'.repeat(9000) }) });
  assert.ok(longReply.message.length <= 4096);
  assert.equal(longReply.state.data.nombre, datos.nombre); assert.equal(longReply.state.data.checkin, datos.checkin);
});

test('exit preserves the draft and ending cannot silently start requests', () => {
  const ready = unitReady(), exited = apply(ready, 'input', { message: '/inicio' });
  assert.equal(exited.route, 'exit'); assert.equal(exited.request, null); assert.deepEqual(exited.state.data, datos);
  const ended = apply(ready, 'input', { message: '/salir' });
  assert.equal(ended.route, 'end'); assert.equal(apply(ended, 'input', { message: 'sí' }).route, 'end');
  assert.match(ended.message, /Dejamos la búsqueda acá/u);
});

test('contradictory intent flags cannot advance or record commercial intent', () => {
  const inconsistent = apply(apply(unitReady(), 'input', { message: 'quiero reservar' }), 'result', {
    response: unit({ intencion: 'proceder_reserva', reiniciar_propiedad: 1 }),
  });
  assert.equal(inconsistent.route, 'wait_unit');
  assert.equal(inconsistent.handoff, undefined);
  assert.equal(inconsistent.state.pending, null);
  assert.ok(inconsistent.state.retryRequest);
});

test('unknown intent does not expose an invented commercial response', () => {
  const incoming = { intencion: 'inventada', respuesta: 'La reserva ya está pagada y confirmada.' };
  for (const [ready, response, route] of [[propertyReady(), property(incoming), 'wait_property'], [unitReady(), unit(incoming), 'wait_unit']]) {
    const result = apply(apply(ready, 'input', { message: 'información' }), 'result', { response });
    assert.equal(result.route, route);
    assert.doesNotMatch(result.message, /pagada|confirmada/u);
    assert.equal(result.handoff, undefined);
  }
});

test('H3 remains the intent detector for natural confirmations in other phrasings', () => {
  for (const message of ['book it', 'avancemos', 'reservalo', 'por supuesto']) {
    const result = apply(apply(unitReady(), 'input', { message }), 'result', { response: unit({ intencion: 'proceder_reserva' }) });
    assert.equal(result.route, 'commercial');
  }
});

test('a changed complete search cannot reuse its previous confirmation', () => {
  const called = run('input', { state: { stage: 'search', data: datos }, message: 'mejor para tres' });
  const result = apply(called, 'result', { response: search({ datos: { ...datos, personas: 3 } }) });
  assert.equal(result.route, 'wait_search');
  assert.equal(result.state.confirmed, false);
  assert.equal(result.state.data.personas, 3);
});

test('literal controls also work without slash, and ending still permits returning to Inicio', () => {
  const ended = apply(unitReady(), 'input', { message: 'salir' });
  assert.equal(ended.route, 'end');
  assert.equal(apply(ended, 'input', { message: 'inicio' }).route, 'exit');
  assert.equal(apply(unitReady(), 'input', { message: 'cambiar fechas' }).route, 'wait_search');
  const failed = apply(apply(unitsReady(), 'input', { message: '1' }), 'error');
  assert.equal(apply(failed, 'input', { message: 'reintentar' }).request.user_message, '1');
});

test('a known literal contact name is reused initially but is not restored after clearing it', () => {
  const entered = run('enter', { message: 'busco alojamiento', context: { nombre_usuario: 'Ale Ludueña' } });
  assert.equal(entered.request.datos.nombre, 'Ale Ludueña');
  const cleared = apply(entered, 'input', { message: 'cambiar nombre' });
  const resumed = run('enter', { state: cleared.state, message: 'cambiar nombre', context: { nombre_usuario: 'Ale Ludueña' } });
  assert.equal(resumed.state.data.nombre, null);
});

test('commercial controls preserve the recorded choice instead of restarting a hidden search', () => {
  const commercial = apply(apply(unitReady(), 'input', { message: 'quiero reservar' }), 'result', { response: unit({ intencion: 'proceder_reserva' }) });
  for (const message of ['/cambiar fechas', '/cambiar zona', 'cambiar personas', 'cambiar nombre', '/reintentar', '/volver']) {
    const result = apply(commercial, 'input', { message });
    assert.equal(result.route, 'commercial');
    assert.equal(result.state.stage, 'commercial');
    assert.equal(result.state.propertyId, commercial.state.propertyId);
    assert.equal(result.state.unitId, commercial.state.unitId);
    assert.deepEqual(result.state.data, commercial.state.data);
    assert.equal(result.request, null);
  }
  assert.equal(apply(commercial, 'input', { message: '/inicio' }).route, 'exit');
  assert.equal(apply(commercial, 'input', { message: '/salir' }).route, 'end');
});

test('only reentry can restart an ended search, keeping known data without old confirmation or choices', () => {
  const ended = apply(unitReady(), 'input', { message: '/salir' });
  for (const action of ['input', 'resume']) assert.equal(apply(ended, action, { message: 'otra reserva' }).route, 'end');
  const restarted = apply(ended, 'enter', { message: 'quiero otra reserva' });
  assert.equal(restarted.route, 'call_search');
  assert.deepEqual(restarted.request.datos, datos);
  assert.equal(restarted.state.confirmed, false);
  assert.equal(restarted.state.propertyId, null);
  assert.equal(restarted.state.unitId, null);
  assert.deepEqual(restarted.state.properties, []);
  assert.deepEqual(restarted.state.units, []);
});

const checkedSearch = (ready, overrides = {}) => search({ datos: ready.state.data, confirmado: 0,
  propiedades: ready.state.properties.map(item => ({ ...item, departamentos_disponibles: ready.state.units })), ...overrides });

test('natural date, zone and guest-count changes from any selection stage return to search and invalidate old choices', () => {
  for (const [ready, message, changed] of [
    [unitReady(), 'Ahora entro el 12 y salgo el 18 de diciembre de 2026.', { checkin: '12/12/2026', checkout: '18/12/2026' }],
    [propertyReady(), 'Prefiero otra propiedad en Catedral.', { zona: 'Catedral' }],
    [unitsReady(), 'Al final somos 4 personas.', { personas: 4 }],
    [propertiesReady(), 'Mejor busquemos en Catedral.', { zona: 'Catedral' }],
  ]) {
    const pending = run('input', { state: ready.state, message });
    assert.equal(pending.route, 'call_search');
    assert.equal(pending.request.interpretar_cambios, true);
    const next = run('result', { state: pending.state, response: checkedSearch(ready, { datos: { ...ready.state.data, ...changed }, confirmado: 1 }) });
    assert.equal(next.route, 'wait_search'); assert.equal(next.state.confirmed, false);
    assert.deepEqual(next.state.data, { ...ready.state.data, ...changed });
    assert.equal(next.state.propertyId, null); assert.equal(next.state.unitId, null);
    assert.deepEqual(next.state.units, []); assert.deepEqual(next.state.properties, []);
    assert.equal(next.state.availabilityKey, null); assert.equal(next.state.unitsKey, null);
    assert.match(next.message, /Confirmás/u); assert.equal(next.handoff, undefined);
    const resumed = run('resume', { state: next.state });
    assert.equal(resumed.route, 'wait_search');
  }
});

test('preliminary interpretation never replaces a literal name or exposes its conversational reply on an unchanged search', () => {
  const ready = unitReady(), pending = run('input', { state: ready.state, message: '¿Tiene balcón?' });
  const continued = run('result', { state: pending.state, response: checkedSearch(ready, {
    datos: { ...datos, nombre: 'Ale' }, respuesta: 'NO MOSTRAR ESTA RESPUESTA DEL SONDEO', confirmado: 1,
  }) });
  assert.equal(continued.route, 'call_unit'); assert.deepEqual(continued.state.data, datos);
  assert.equal(continued.request.user_message, '¿Tiene balcón?'); assert.equal(continued.message, '');
  assert.equal(continued.state.probe, null); assert.equal(continued.state.unitId, 'u1');
});

test('a failed preliminary request retries the exact guest correction and retains the preliminary marker', () => {
  const ready = unitReady(), pending = run('input', { state: ready.state, message: 'Ahora somos tres.' });
  const failed = run('error', { state: pending.state });
  const retry = run('input', { state: failed.state, message: '/reintentar' });
  assert.equal(retry.route, 'call_search'); assert.deepEqual(retry.request, pending.request);
  assert.equal(retry.request.interpretar_cambios, true); assert.ok(retry.state.probe);
  const fixed = run('result', { state: retry.state, response: checkedSearch(ready, { datos: { ...datos, personas: 3 } }) });
  assert.equal(fixed.route, 'wait_search'); assert.equal(fixed.state.data.personas, 3); assert.equal(fixed.handoff, undefined);
});

test('current availability loss invalidates a remembered unit instead of treating its past choice as current cupo', () => {
  const ready = unitReady(), pending = run('input', { state: ready.state, message: 'Quiero reservar.' });
  const changed = run('result', { state: pending.state, response: checkedSearch(ready, {
    propiedades: ready.state.properties.map(item => ({ ...item, departamentos_disponibles: [departamentos[1]] })),
  }) });
  assert.equal(changed.route, 'call_property'); assert.equal(changed.state.unitId, null);
  assert.equal(changed.state.preference.unit.id, 'u1'); assert.equal(changed.handoff, undefined);
  const empty = run('result', { state: pending.state, response: checkedSearch(ready, { propiedades: [], respuesta: 'No encontramos opciones para estas fechas.' }) });
  assert.equal(empty.route, 'wait_search'); assert.equal(empty.state.confirmed, false); assert.equal(empty.state.unitId, null);
});

test('natural positive selections bind to one actual option, while negation and multiple names never select', () => {
  const ready = unitsReady();
  for (const message of ['Elijo el Departamento 1.', 'Me quedo con Departamento 1.']) {
    const pending = run('input', { state: ready.state, message });
    const next = run('result', { state: pending.state, response: checkedSearch(ready) });
    assert.equal(next.route, 'call_unit'); assert.equal(next.request.departamento_id, 'u1');
    assert.equal(next.state.selectionOnly, true);
  }
  for (const message of ['No quiero Departamento 1.', 'Prefiero Departamento 1 o Departamento 2.', '¿Qué tiene Departamento 1?']) {
    const pending = run('input', { state: ready.state, message });
    const next = run('result', { state: pending.state, response: checkedSearch(ready) });
    assert.equal(next.route, 'wait_units'); assert.equal(next.state.unitId, null);
  }
});

test('returning to a previous currently offered unit selects it without recording commercial intent in that same turn', () => {
  const ready = unitReady(), other = { ...ready.state, unitId: 'u2' };
  const pending = run('input', { state: other, message: 'Me arrepentí, vuelvo al Departamento 1.' });
  const selected = run('result', { state: pending.state, response: checkedSearch({ state: other }) });
  assert.equal(selected.route, 'call_unit'); assert.equal(selected.state.unitId, 'u1');
  assert.equal(selected.state.selectionOnly, true);
  const result = run('result', { state: selected.state, response: unit({ intencion: 'proceder_reserva' }) });
  assert.equal(result.route, 'wait_unit'); assert.equal(result.handoff, undefined);
});

test('availability requests use the observed search result and do not invent a lack of real-time access', () => {
  const ready = unitReady(), pending = run('input', { state: ready.state, message: '¿Tiene disponibilidad?' });
  const actual = run('result', { state: pending.state, response: checkedSearch(ready) });
  assert.equal(actual.route, 'wait_unit'); assert.match(actual.message, /figura disponible/u);
  assert.match(actual.message, /01\/12\/2026 al 05\/12\/2026/u);
  const info = run('input', { state: ready.state, message: 'Contame sobre este departamento.' });
  const continued = run('result', { state: info.state, response: checkedSearch(ready) });
  const reply = run('result', { state: continued.state, response: unit({ respuesta: 'No tengo acceso desde aquí al sistema de disponibilidad en tiempo real.' }) });
  assert.match(reply.message, /figura disponible/u); assert.doesNotMatch(reply.message, /no tengo acceso/iu);
});

test('H2 and H3 cannot replace canonical search data or advance with a tariff bound to other criteria', () => {
  const ready = unitReady(), called = apply(ready, 'input', { message: 'quiero reservar' });
  const contradictory = run('result', { state: called.state, response: unit({ datos: { ...datos, checkin: '02/12/2026' }, intencion: 'proceder_reserva' }) });
  assert.equal(contradictory.handoff, undefined); assert.deepEqual(contradictory.state.data, datos);
  const stale = run('result', { state: { ...called.state, unitsKey: 'old-range' }, response: unit({ intencion: 'proceder_reserva' }) });
  assert.equal(stale.handoff, undefined); assert.notEqual(stale.route, 'commercial');
});

test('Argentine output keeps names, removes retired additions, and preserves other languages', () => {
  const ready = unitReady(), called = apply(ready, 'input', { message: 'información' });
  const answer = 'Puedes elegir otra opción. ¿Cuál prefieres?\n\n¿Querés continuar con la gestión de la reserva?';
  const result = run('result', { state: called.state, response: unit({ respuesta: answer }) });
  assert.match(result.message, /Podés elegir/u); assert.match(result.message, /preferís/u);
  assert.doesNotMatch(result.message, /continuar con la gestión/u);
  const english = run('result', { state: { ...called.state, language: 'en' }, response: unit({ respuesta: 'You can ask about the apartment.' }) });
  assert.equal(english.message, 'You can ask about the apartment.');
});

test('an explicit available alternative survives the disappearance of the previously selected property', () => {
  const ready = propertyReady();
  const pending = run('input', { state: ready.state, message: 'Prefiero Otra Casa.' });
  const next = run('result', { state: pending.state, response: checkedSearch(ready, { propiedades: [propiedades[1]] }) });
  assert.equal(next.route, 'call_property'); assert.equal(next.request.propiedad_id, 'p2');
  assert.equal(next.state.confirmed, true); assert.equal(next.state.selectionOnly, true);
  assert.deepEqual(next.state.data, datos);
});

test('a factual availability reply respects the stored English and Portuguese languages', () => {
  for (const [language, expected] of [['en', /I checked availability/u], ['pt', /Consultei a disponibilidade/u]]) {
    const ready = unitReady();
    const pending = run('input', { state: { ...ready.state, language }, message: '¿Tiene disponibilidad?' });
    const next = run('result', { state: pending.state, response: checkedSearch(ready) });
    assert.equal(next.route, 'wait_unit'); assert.match(next.message, expected);
    assert.doesNotMatch(next.message, /Consulté la disponibilidad/u);
  }
});

test('the legacy detector cannot undo a newly resolved named selection by classifying its departure from the previous option', () => {
  const ready = unitReady(), other = { ...ready.state, unitId: 'u2' };
  const pending = run('input', { state: other, message: 'Me arrepentí: quiero volver al Departamento 1 que había elegido antes.' });
  const selected = run('result', { state: pending.state, response: checkedSearch({ state: other }) });
  assert.equal(selected.request.departamento_id, 'u1');
  for (const response of [unit({ intencion: 'cambiar_departamento', reiniciar_departamento: 1 }), unit({ intencion: 'cambiar_propiedad', reiniciar_propiedad: 1 })]) {
    const next = run('result', { state: selected.state, response });
    assert.equal(next.route, 'wait_unit'); assert.equal(next.state.unitId, 'u1');
    assert.match(next.message, /Elegiste Departamento 1/u); assert.match(next.message, /USD 400 más impuestos/u);
    assert.doesNotMatch(next.message, /Elegí una unidad|continuar con la gestión/u); assert.equal(next.handoff, undefined);
  }
  const propertySelected = run('input', { state: propertiesReady().state, message: '2' });
  const propertyResult = run('result', { state: propertySelected.state, response: property({ intencion: 'cambiar_propiedad', reiniciar_propiedad: 1 }) });
  assert.equal(propertyResult.route, 'wait_property'); assert.equal(propertyResult.state.propertyId, 'p2');
});
