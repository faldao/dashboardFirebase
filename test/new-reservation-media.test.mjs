import test from 'node:test';
import assert from 'node:assert/strict';
import { runNewReservation as run } from '../lib/studio/new-reservation-logic.mjs';
import { publicReservationOption } from '../lib/studio/new-reservation-presentation.mjs';
import { publicReservationGallery, publicReservationLocation, reservationImageUrl } from '../lib/studio/reservation-media-data.mjs';
import { RESERVATION_CAROUSEL_SIZE, reservationAttachments, reservationCollectionId, encodeReservationInteraction, decodeReservationInteraction, normalizeReservationInteraction, reservationInteractionReply } from '../lib/studio/reservation-media.mjs';
import { createNewReservationFamily } from '../lib/studio/new-reservation-flows.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';
import fs from 'node:fs/promises';
import { createSimpleConversationWorkspace } from '../lib/studio/simple-conversation-flows.mjs';
import { NEW_RESERVATION_FLOW_ID, NEW_RESERVATION_PROPERTY_FLOW_ID } from '../lib/studio/new-reservation-flows.mjs';
import { mobileTestPayload } from '../lib/studio/mobile-test-payload.mjs';
import { prepareMobileTest } from '../lib/studio/mobile-tests.mjs';
import { adaptSimpleSnapshotRuntime } from '../lib/studio/mobile-runtime-compatibility.mjs';
import { flowSimulationMessages } from '../src/studio/useFlowSimulation.js';

const DATA = { nombre: 'Ana de Prueba', checkin: '01/12/2026', checkout: '05/12/2026', zona: 'Todas', personas: 2 };
const photo = (name, index) => `https://a0.muscache.com/im/pictures/${name}-${index}.jpg`;
const gallery = (name, count = 14) => Array.from({ length: count }, (_, index) => ({ url: photo(name, index), tag: `Foto ${index + 1}` }));
const properties = count => Array.from({ length: count }, (_, index) => ({ id: `p${index + 1}`, nombre: `Propiedad ${index + 1}`, descripcion_corta: 'Cocina equipada y espacios comunes.',
  ubicacion: { zona: index % 2 ? 'Catedral' : 'Centro' }, galeria: gallery(`property-${index + 1}`), api_key: 'PRIVATE-KEY' }));
const units = count => Array.from({ length: count }, (_, index) => ({ id: `u${index + 1}`, nombre: `Departamento ${index + 1}`, totalRate: `${100 + index} USD`, capacidad: 2,
  caracteristicas: { Ambientes: 1, codigo_puerta: 'PRIVATE-CODE' }, galeria: gallery(`unit-${index + 1}`) }));
const searchReply = (list, data = DATA) => ({ respuesta: 'Opciones disponibles para esta búsqueda.', datos: structuredClone(data), completo: 1, confirmado: 1, propiedades: list });
const propertyReply = (list = [], advance = false) => ({ respuesta: 'Información de la propiedad seleccionada.', datos: structuredClone(DATA), intencion: advance ? 'ver_departamentos' : 'ver_mas_info',
  reiniciar_propiedad: 0, avanzar_departamentos: Number(advance), departamentos: list });
const unitReply = () => ({ respuesta: 'Información de la unidad seleccionada.', datos: structuredClone(DATA), intencion: 'ver_mas_info_depto', reiniciar_propiedad: 0, reiniciar_departamento: 0 });
const input = (result, message, interaction) => run('input', { state: result.state, message, ...(interaction ? { interaction } : {}) });
const act = (result, interaction) => input(result, interaction.label || 'Elegir esta opción', interaction);
const carousel = result => result.attachments.find(item => item.type === 'carousel');
const galleryAttachment = result => result.attachments.find(item => item.type === 'gallery');
const selectAction = card => card.actions.find(action => action.type === 'select');
const galleryAction = card => card.actions.find(action => action.type === 'gallery');

test('property cards prefer their own complete gallery over representative unit photos',()=>{
 const ready=propertiesReady([{...properties(1)[0],departamentos_disponibles:units(2)}]);
 const card=carousel(ready).items[0];
 assert.deepEqual(card.images.map(item=>item.url),gallery('property-1').map(item=>item.url));
 assert.equal(card.imageCaption,undefined);assert.equal(ready.state.properties[0].gallerySource,undefined);
});

test('a property without its own photos labels all photos from its own available unit in cards and gallery',()=>{
 const raw={...properties(1)[0],galeria:[],departamentos_disponibles:[{...units(1)[0],propiedad_id:'another-property'},{...units(1)[0],id:'own-unit',nombre:'Studio del lago',propiedad_id:'p1'}]};
 const ready=propertiesReady([raw]),card=carousel(ready).items[0];
 assert.equal(card.images.length,14);assert.match(card.imageCaption,/Studio del lago.*Propiedad 1/u);
 assert.deepEqual(ready.state.properties[0].gallerySource,{entityType:'unit',parentId:'p1',id:'own-unit',title:'Studio del lago'});
 const opened=act(ready,galleryAction(card)),attachment=galleryAttachment(opened);
 assert.equal(attachment.images.length,14);assert.equal(attachment.imageCaption,card.imageCaption);
 assert.deepEqual(attachment.images.map(item=>item.url),card.images.map(item=>item.url));
 assert.equal(opened.state.propertyId,null);assert.equal(opened.request,null);
 const resumed=run('resume',{state:structuredClone(opened.state)});
 assert.deepEqual(resumed.attachments,opened.attachments);assert.match(resumed.message,/Studio del lago/u);
});

test('a property never borrows images from an explicitly different parent or another property option',()=>{
 const first={...properties(1)[0],galeria:[],departamentos_disponibles:[{...units(1)[0],property_id:'foreign-property'}]};
 const second={...properties(1)[0],id:'p2',nombre:'Otra propiedad',galeria:gallery('other-property')};
 const ready=propertiesReady([first,second]);
 assert.deepEqual(carousel(ready).items[0].images,[]);assert.equal(carousel(ready).items[1].images.length,14);
 assert.equal(carousel(ready).items[0].imageCaption,undefined);
});

function propertiesReady(list = properties(2)) {
  const pending = run('enter', { message: 'Quiero consultar disponibilidad.' });
  assert.equal(pending.route, 'call_search');
  return run('result', { state: pending.state, response: searchReply(list) });
}

function unitsReady(list = units(2), propertyList = properties(2)) {
  const ready = propertiesReady(propertyList);
  const selected = act(ready, selectAction(carousel(ready).items[0]));
  assert.equal(selected.route, 'call_property');
  const informed = run('result', { state: selected.state, response: propertyReply() });
  const probe = input(informed, 'Quiero ver los departamentos.');
  assert.equal(probe.route, 'call_search');
  const refreshed = run('result', { state: probe.state, response: { ...searchReply(propertyList.map(property => ({ ...property, departamentos_disponibles: list }))), confirmado: 0 } });
  assert.equal(refreshed.route, 'call_property');
  return run('result', { state: refreshed.state, response: propertyReply(list, true) });
}

function unitSelected(list = units(2)) {
  const ready = unitsReady(list);
  const selected = act(ready, selectAction(carousel(ready).items[0]));
  assert.equal(selected.route, 'call_unit');
  return run('result', { state: selected.state, response: unitReply() });
}

function assertLocalMedia(result, route, selection) {
  assert.equal(result.route, route);
  assert.equal(result.request, null);
  assert.equal(result.state.pending, null);
  assert.equal(result.state.probe, null);
  assert.equal(result.state.propertyId, selection.propertyId);
  assert.equal(result.state.unitId, selection.unitId);
  assert.equal(result.handoff, undefined);
}

for (const count of [0, 1, 10, 11, 21]) {
  test(`propiedades: ${count} opciones conservadas con un máximo de diez tarjetas por página`, () => {
    let result = propertiesReady(properties(count));
    assert.equal(RESERVATION_CAROUSEL_SIZE, 10);
    assert.equal(result.state.properties.length, count);
    assert.equal(result.state.propertyId, null);
    if (!count) { assert.equal(result.route, 'wait_search'); assert.deepEqual(result.attachments, []); return; }
    const all = [];
    for (let page = 0; page < Math.ceil(count / 10); page++) {
      const attachment = carousel(result);
      assert.equal(attachment.page, page); assert.equal(attachment.total, count);
      assert.equal(attachment.items.length, Math.min(10, count - page * 10));
      assert.deepEqual(attachment.items.map(item => item.number), Array.from({ length: attachment.items.length }, (_, index) => index + 1));
      all.push(...attachment.items.map(item => item.id));
      const next = attachment.actions.find(action => action.type === 'page' && action.page === page + 1);
      if (page + 1 < Math.ceil(count / 10)) {
        assert.ok(next); result = act(result, next);
        assertLocalMedia(result, 'wait_properties', { propertyId: null, unitId: null });
      } else assert.equal(next, undefined);
    }
    assert.deepEqual(all, properties(count).map(item => item.id));
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE-KEY/u);
  });

  test(`departamentos: ${count} opciones conservadas sin selección automática ni pérdida al paginar`, () => {
    let result = unitsReady(units(count));
    assert.equal(result.state.units.length, count); assert.equal(result.state.unitId, null);
    if (!count) { assert.equal(result.route, 'wait_property'); assert.ok(result.attachments.every(item => item.entityType !== 'unit')); return; }
    const all = [];
    for (let page = 0; page < Math.ceil(count / 10); page++) {
      const attachment = carousel(result);
      assert.equal(attachment.entityType, 'unit'); assert.equal(attachment.total, count);
      assert.equal(attachment.items.length, Math.min(10, count - page * 10));
      all.push(...attachment.items.map(item => item.id));
      if (page + 1 < Math.ceil(count / 10)) {
        const next = attachment.actions.find(action => action.type === 'page' && action.page === page + 1);
        assert.ok(next); result = act(result, next);
        assertLocalMedia(result, 'wait_units', { propertyId: 'p1', unitId: null });
      }
    }
    assert.deepEqual(all, units(count).map(item => item.id));
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE-KEY|PRIVATE-CODE/u);
  });
}

test('el número 1 en la segunda página elige la undécima propiedad o unidad de la oferta completa', () => {
  for (const entityType of ['property', 'unit']) {
    const ready = entityType === 'unit' ? unitsReady(units(21)) : propertiesReady(properties(21));
    const page = act(ready, carousel(ready).actions.find(action => action.page === 1));
    assert.match(page.message, /1\. (?:Propiedad|Departamento) 11/u);
    const selected = input(page, '1');
    assert.equal(selected.route, entityType === 'unit' ? 'call_unit' : 'call_property');
    assert.equal(selected.request[entityType === 'unit' ? 'departamento_id' : 'propiedad_id'], entityType === 'unit' ? 'u11' : 'p11');
    assert.equal(selected.state.properties.length, entityType === 'unit' ? 2 : 21);
    if (entityType === 'unit') assert.equal(selected.state.units.length, 21);
  }
});

test('las acciones eligen IDs numéricos exactos y no los interpretan como índices', () => {
  const list = [{ ...properties(1)[0], id: '2', nombre: 'Casa con ID dos' }, { ...properties(1)[0], id: '1', nombre: 'Casa con ID uno' }];
  const ready = propertiesReady(list), byId = act(ready, selectAction(carousel(ready).items[1]));
  assert.equal(byId.request.propiedad_id, '1');
  const byIndex = input(ready, '1'); assert.equal(byIndex.request.propiedad_id, '2');
  const unitList = [{ ...units(1)[0], id: 2, nombre: 'Unidad dos' }, { ...units(1)[0], id: 1, nombre: 'Unidad uno' }];
  const readyUnits = unitsReady(unitList), unitById = act(readyUnits, selectAction(carousel(readyUnits).items[1]));
  assert.equal(unitById.request.departamento_id, '1'); assert.equal(unitById.request.propiedad_id, 'p1');
});

test('acciones con padre ajeno, ID inexistente o colección vencida no seleccionan ni consultan handlers', () => {
  const ready = unitsReady(units(11)), valid = selectAction(carousel(ready).items[0]);
  for (const action of [{ ...valid, parentId: 'p-other' }, { ...valid, id: 'u-not-offered' }, { ...valid, collectionId: 'c0000000000000000' }]) {
    const denied = act(ready, action);
    assertLocalMedia(denied, 'wait_units', { propertyId: 'p1', unitId: null });
  }
  const propertiesList = propertiesReady(properties(11)), old = galleryAction(carousel(propertiesList).items[0]);
  const changed = input(propertiesList, '/cambiar fechas');
  const denied = act(changed, old);
  assertLocalMedia(denied, 'wait_search', { propertyId: null, unitId: null });
  const newData = { ...DATA, checkin: '10/12/2026', checkout: '14/12/2026' };
  const pending = input(changed, 'Del 10 al 14 de diciembre.');
  const confirmed = run('result', { state: pending.state, response: searchReply(properties(11), newData) });
  assert.equal(confirmed.route, 'wait_properties');
  assert.notEqual(reservationCollectionId(confirmed.state, 'property'), old.collectionId);
  assertLocalMedia(act(confirmed, old), 'wait_properties', { propertyId: null, unitId: null });
});

test('la galería preserva todas las fotos distintas válidas en orden y elimina metadata y URLs privadas', () => {
  const source = gallery('fourteen');
  source[0] = { ...source[0], alt: '<b>Cocina</b>\n equipada', storagePath: 'PRIVATE-STORAGE', api_key: 'PRIVATE-KEY' };
  source.splice(3, 0, { url: source[0].url, alt: 'Duplicada' }, null, { url: 'javascript:alert(1)' }, { url: 'http://example.test/image.jpg' }, { url: 'https://user:secret@example.test/image.jpg' }, { url: 'https://127.0.0.1/image.jpg' }, { url: 'https://images.example.test/image.jpg?api_key=PRIVATE' });
  const actual = publicReservationGallery(source);
  assert.equal(actual.length, 14); assert.deepEqual(actual.map(item => item.url), gallery('fourteen').map(item => item.url));
  assert.deepEqual(actual[0], { url: photo('fourteen', 0), alt: 'Cocina equipada' });
  assert.ok(actual.every(item => Object.keys(item).every(key => ['url', 'alt'].includes(key))));
  assert.doesNotMatch(JSON.stringify(actual), /PRIVATE|storagePath|javascript:|user:secret|127\.0\.0\.1/u);
  assert.equal(reservationImageUrl('https://firebasestorage.googleapis.com/v0/b/public/o/photo.jpg?alt=media&token=public-image-token'), 'https://firebasestorage.googleapis.com/v0/b/public/o/photo.jpg?alt=media&token=public-image-token');
  assert.deepEqual(publicReservationLocation({ zona: '<b>Centro</b>', ciudad: 'Bariloche', direccion: 'PRIVATE-ADDRESS', lat: -41, lng: -71 }), { zona: 'Centro', ciudad: 'Bariloche' });
});

test('abrir fotos o recorrer páginas es local y no elige, no avanza ni consulta disponibilidad', () => {
  const ready = unitsReady(units(21)), first = carousel(ready).items[0];
  const before = structuredClone(ready.state);
  const opened = act(ready, galleryAction(first));
  assertLocalMedia(opened, 'wait_units', { propertyId: 'p1', unitId: null });
  assert.equal(galleryAttachment(opened).images.length, 14);
  assert.equal(galleryAttachment(opened).id, 'u1');
  assert.deepEqual(ready.state, before, 'la entrada del motor permanece inmutable');
  const back = act(opened, galleryAttachment(opened).actions.find(action => action.type === 'page'));
  assertLocalMedia(back, 'wait_units', { propertyId: 'p1', unitId: null });
  const page = act(back, carousel(back).actions.find(action => action.page === 1));
  assertLocalMedia(page, 'wait_units', { propertyId: 'p1', unitId: null });
  assert.equal(carousel(page).page, 1); assert.equal(page.state.units.length, 21);
});

test('más fotos usa la unidad elegida, pide aclaración ante varias y no reutiliza otra galería', () => {
  const ready = unitsReady(units(2));
  const ambiguous = input(ready, 'más fotos');
  assertLocalMedia(ambiguous, 'wait_units', { propertyId: 'p1', unitId: null });
  assert.equal(galleryAttachment(ambiguous), undefined); assert.match(ambiguous.message, /de cuál departamento/iu);
  assert.equal(carousel(ambiguous).replaceText, true);
  assert.match(carousel(ambiguous).text, /de cuál departamento/iu, 'la presentación del carrusel no oculta la aclaración');
  const selected = unitSelected(units(2));
  const current = input(selected, 'más fotos');
  assertLocalMedia(current, 'wait_unit', { propertyId: 'p1', unitId: 'u1' });
  assert.equal(galleryAttachment(current).id, 'u1');
  assert.equal(galleryAttachment(current).images[0].url, photo('unit-1', 0));
  const other = input(current, 'Quiero más fotos del departamento 2.');
  assertLocalMedia(other, 'wait_unit', { propertyId: 'p1', unitId: 'u1' });
  assert.equal(galleryAttachment(other).id, 'u2');
  assert.equal(galleryAttachment(other).images[0].url, photo('unit-2', 0));
  assert.ok(galleryAttachment(other).images.every(item => !item.url.includes('unit-1-')));
  const chosen = act(other, galleryAttachment(other).actions.find(action => action.type === 'select'));
  assert.equal(chosen.route, 'call_unit'); assert.equal(chosen.request.departamento_id, 'u2');
});

test('propiedad elegida, fotos y Volver a opciones conservan vigencia y permiten una nueva selección por tarjeta', () => {
  const ready = propertiesReady(properties(11));
  const selected = act(ready, selectAction(carousel(ready).items[0]));
  const informed = run('result', { state: selected.state, response: propertyReply() });
  assert.equal(informed.route, 'wait_property');
  const expectedKey = informed.state.availabilityKey;
  const opened = act(informed, galleryAction(carousel(informed).items[0]));
  assertLocalMedia(opened, 'wait_property', { propertyId: 'p1', unitId: null });
  const back = act(opened, galleryAttachment(opened).actions.find(action => action.type === 'page'));
  assertLocalMedia(back, 'wait_properties', { propertyId: null, unitId: null });
  assert.equal(back.state.availabilityKey, expectedKey);
  const changed = act(back, selectAction(carousel(back).items[1]));
  assert.equal(changed.route, 'call_property'); assert.equal(changed.request.propiedad_id, 'p2');
  assert.equal(changed.state.selectionOnly, true);
  const commandBack = input(informed, '/volver');
  assert.equal(commandBack.state.availabilityKey, expectedKey);
  assert.equal(act(commandBack, selectAction(carousel(commandBack).items[1])).request.propiedad_id, 'p2');
});

test('el carrusel mantiene el aviso factual cuando una propiedad deja de figurar en la disponibilidad actual', () => {
  const list = properties(3), ready = propertiesReady(list);
  const selected = act(ready, selectAction(carousel(ready).items[0]));
  const informed = run('result', { state: selected.state, response: propertyReply() });
  const probe = input(informed, '¿Sigue disponible?');
  assert.equal(probe.route, 'call_search');
  const refreshed = run('result', { state: probe.state, response: { ...searchReply(list.slice(1)), confirmado: 0 } });
  assertLocalMedia(refreshed, 'wait_properties', { propertyId: null, unitId: null });
  assert.match(refreshed.message, /Propiedad 1 ya no figura/u);
  assert.equal(carousel(refreshed).replaceText, true);
  assert.match(carousel(refreshed).text, /Propiedad 1 ya no figura/u);
  assert.deepEqual(carousel(refreshed).items.map(item => item.id), ['p2', 'p3']);
});

test('payload nativo nr1 conserva IDs con dos puntos y rechaza acciones inválidas', () => {
  const collectionId = reservationCollectionId(propertiesReady().state, 'property');
  for (const entityType of ['property', 'unit']) for (const type of ['select', 'gallery']) {
    const action = { type, entityType, collectionId, id: 'catalog:100:unit.11-2' };
    const encoded = encodeReservationInteraction(action);
    assert.match(encoded, /^nr1:/u); assert.deepEqual(decodeReservationInteraction(encoded), action);
    const reply = reservationInteractionReply({ ...action, label: '<b>Ver fotos</b>\n de la unidad' });
    assert.deepEqual(reply, { text: 'Ver fotos de la unidad', interaction: action });
  }
  const page = { type: 'page', entityType: 'property', collectionId, page: 2 };
  assert.deepEqual(decodeReservationInteraction(encodeReservationInteraction(page)), page);
  for (const raw of ['nr1:c0000000000000000:x:u:1', 'nr1:c0000000000000000:p:p:-1', 'nr1:forged:s:u:1', 'nr1:c0000000000000000:s:u:unit/id']) assert.equal(decodeReservationInteraction(raw), null);
  assert.equal(normalizeReservationInteraction({ ...page, page: 1.5 }), null);
  assert.equal(reservationInteractionReply({ ...page, collectionId: 'forged' }), null);
});

test('una galería actual explícitamente vacía no revive room_image_url o imagen_principal antiguos', () => {
  const fallback = photo('stale', 0);
  assert.deepEqual(publicReservationGallery([], fallback), []);
  assert.deepEqual(publicReservationGallery(undefined, fallback), [{ url: fallback, alt: '' }]);
  const option = publicReservationOption({ id: 'u1', nombre: 'Unidad con galería eliminada', galeria: [], room_image_url: fallback }, true);
  assert.deepEqual(option.galeria || [], []);
  const ready = unitsReady([{ ...units(1)[0], galeria: [], room_image_url: fallback }]);
  const opened = act(ready, galleryAction(carousel(ready).items[0]));
  assert.deepEqual(galleryAttachment(opened).images, []);
  assert.match(opened.message, /no tengo fotos cargadas/u);
});

test('flow-preview conserva acciones y galerías al reejecutar el historial sin HTTP adicional para fotos o páginas', () => {
  const flows = createNewReservationFamily(), flow = flows[0], history = {};
  const replay = () => simulateFlow({ flow, flows, stepInputHistory: history, sessionId: 'studio_media_fixture' });
  const save = (result, value) => {
    const entry = result.trace.at(-1), key = `${entry.flowId}:${entry.stepId}`;
    (history[key] ||= [])[entry.visitIndex] = structuredClone(value);
    return replay();
  };
  const reply = (result, value) => { assert.equal(result.trace.at(-1).awaitingInput, 'reply'); return save(result, value); };
  let result = reply(replay(), 'Quiero consultar disponibilidad.');
  assert.equal(result.trace.at(-1).awaitingInput, 'http');
  result = save(result, { ok: true, status: 200, body: searchReply(properties(21)) });
  const first = result.trace.at(-1).attachments[0];
  assert.equal(first.type, 'carousel'); assert.equal(first.items.length, 10); assert.equal(first.total, 21);
  let action = galleryAction(first.items[0]);
  result = reply(result, { text: action.label, interaction: action });
  const opened = result.trace.at(-1).attachments[0];
  assert.equal(opened.type, 'gallery'); assert.equal(opened.images.length, 14);
  assert.equal(result.trace.filter(entry => entry.httpMethod).length, 1);
  assert.equal(result.variables.nueva_reserva.propertyId, null);
  action = opened.actions.find(item => item.type === 'page');
  result = reply(result, { text: action.label, interaction: action });
  action = result.trace.at(-1).attachments[0].actions.find(item => item.page === 1);
  result = reply(result, { text: action.label, interaction: action });
  assert.equal(result.trace.at(-1).attachments[0].page, 1);
  assert.equal(result.trace.filter(entry => entry.httpMethod).length, 1);
  const saved = structuredClone(result), rebuilt = replay();
  assert.deepEqual(structuredClone(rebuilt), saved, 'una recarga reconstituye la página y las acciones exactas');
  result = reply(result, '1');
  assert.equal(result.trace.at(-1).awaitingInput, 'http');
  assert.equal(result.variables.nueva_reserva.propertyId, 'p11');
  assert.equal(result.trace.filter(entry => entry.httpMethod).length, 2, 'sólo la selección consulta H2');
  assert.equal(result.variables.nueva_reserva.pending, 'property');
});

function mobileMediaSnapshot(selector = 'canonical') {
  const workspace = createSimpleConversationWorkspace();
  workspace.flowId = NEW_RESERVATION_FLOW_ID;
  const property = workspace.flows.find(flow => flow.id === NEW_RESERVATION_PROPERTY_FLOW_ID);
  const receive = property.steps.find(step => step.type === 'whatsapp' && step.waitForReply);
  if (selector === 'receive-only') workspace.flows = workspace.flows.map(flow => flow === property ? {
    ...flow, startStepId: receive.id, steps: [{ ...receive, defaultNextStepId: '' }],
  } : flow);
  if (selector === 'literal-in-family') workspace.flows = workspace.flows.map(flow => flow === property ? {
    ...flow, steps: flow.steps.map(step => step.id === receive.id ? { ...step, message: 'Mensaje propio del operador, ajeno a las opciones.' } : step),
  } : flow);
  if (selector === 'unrelated-flow') {
    const unrelatedId = 'e8af3bd2-e110-44aa-861b-93262cb87001';
    workspace.flows = workspace.flows.map(flow => flow.id === NEW_RESERVATION_FLOW_ID ? {
      ...flow, steps: flow.steps.map(step => ({ ...step, conditions: step.conditions.map(condition =>
        condition.value === 'wait_properties' ? { ...condition, nextStepId: `flow:${unrelatedId}` } : condition) })),
    } : flow);
    workspace.flows.push({ id: unrelatedId, name: 'Flujo propio del operador', startStepId: receive.id, variables: [], apis: [],
      steps: [{ ...receive, message: 'Mensaje de otro flujo. No mostrar opciones de reserva.', outputs: [], defaultNextStepId: '' }] });
  }
  // Exercise both real serialization boundaries and immutable runtime adaptation.
  return adaptSimpleSnapshotRuntime(prepareMobileTest(mobileTestPayload(workspace))).snapshot;
}

function mobileMediaReplay(snapshot) {
  const history = {};
  const replay = () => simulateFlow({ flow: snapshot.flows.find(flow => flow.id === snapshot.flowId), flows: snapshot.flows,
    genericApis: snapshot.genericApis, stepInputHistory: history, sessionId: 'studio_mobile_media_regression' });
  const save = (result, value) => {
    const current = result.trace.at(-1), key = `${current.flowId}:${current.stepId}`;
    (history[key] ||= [])[current.visitIndex] = structuredClone(value);
    return replay();
  };
  const reply = (result, value) => { assert.equal(result.trace.at(-1).awaitingInput, 'reply'); return save(result, value); };
  let result = reply(replay(), 'Busco alojamiento en Todas las zonas para dos personas.');
  assert.equal(result.trace.at(-1).awaitingInput, 'http');
  result = save(result, { status: 200, body: { ...searchReply(properties(1)), confirmado: 0 } });
  result = reply(result, 'Sí, confirmo estos datos.');
  assert.equal(result.trace.at(-1).awaitingInput, 'http');
  result = save(result, { status: 200, body: searchReply(properties(1)) });
  return { result, replay, save, reply };
}

test('el snapshot móvil conserva el carrusel de NR al entregar nr_message a un selector personalizado receive-only', () => {
  const snapshot = mobileMediaSnapshot('receive-only');
  const custom = snapshot.flows.find(flow => flow.id === NEW_RESERVATION_PROPERTY_FLOW_ID);
  assert.equal(custom.steps.length, 1);
  assert.equal(custom.steps[0].message, '{{nr_message}}');
  assert.equal(custom.steps.some(step => step.apiMode === 'local' && step.operation === 'new-reservation'), false);
  const { result, replay } = mobileMediaReplay(snapshot), current = result.trace.at(-1);
  assert.equal(result.status, 'awaiting_input');
  assert.equal(current.flowId, custom.id);
  assert.equal(result.variables.nueva_reserva.stage, 'properties');
  assert.equal(result.variables.nr_attachments.length, 1, 'el runtime anterior produjo una oferta multimedia vigente');
  assert.deepEqual(current.attachments, result.variables.nr_attachments, 'el selector no necesita un paso NR local para entregar su mensaje');
  assert.equal(flowSimulationMessages(result.trace).at(-1).attachments[0].type, 'carousel');
  assert.match(flowSimulationMessages(result.trace).at(-1).text, /Propiedades disponibles/u);
  assert.deepEqual(replay(), result, 'el replay mantiene los mismos attachments sin reconstruirlos en la UI');
});

for (const selector of ['literal-in-family', 'unrelated-flow']) test(`un mensaje ajeno no hereda medios NR persistentes: ${selector}`, () => {
  const { result } = mobileMediaReplay(mobileMediaSnapshot(selector));
  const current = result.trace.at(-1), visible = flowSimulationMessages(result.trace).at(-1);
  assert.equal(result.variables.nueva_reserva.stage, 'properties');
  assert.equal(result.variables.nr_attachments.length, 1);
  assert.ok(result.variables.nr_message.includes('Elegí una propiedad'));
  assert.equal(current.attachments, undefined, 'sólo el mensaje con procedencia NR puede transportar su carrusel');
  assert.equal(visible.attachments, undefined);
  assert.match(visible.text, selector === 'literal-in-family' ? /Mensaje propio del operador/u : /Mensaje de otro flujo/u);
});

async function mobileMediaHook(snapshot) {
  const modulePath = new URL('../src/studio/useFlowSimulation.js', import.meta.url), bridge = `mediaHook_${crypto.randomUUID()}`;
  const react = 'data:text/javascript;base64,' + Buffer.from(['useState', 'useRef', 'useMemo', 'useEffect'].map(name =>
    `export const ${name} = (...args) => globalThis[${JSON.stringify(bridge)}].${name}(...args);`).join('\n')).toString('base64');
  const source = (await fs.readFile(modulePath, 'utf8')).replace('from "react"', `from ${JSON.stringify(react)}`)
    .replace(/from (["'])(\.[^"']+)\1/gu, (_match, _quote, relative) => `from ${JSON.stringify(new URL(relative, modulePath).href)}`);
  const { useFlowSimulation } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const slots = []; let cursor = 0;
  globalThis[bridge] = {
    useState(initial) { const index = cursor++; if (!Object.hasOwn(slots, index)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
    useRef(initial) { const index = cursor++; return slots[index] ||= { current: initial }; },
    useMemo(factory) { cursor++; return factory(); }, useEffect() { cursor++; },
  };
  const options = { flow: snapshot.flows.find(flow => flow.id === snapshot.flowId), flows: snapshot.flows, genericApis: snapshot.genericApis,
    initialMode: 'manual', createSessionId: () => 'studio_actual_media_hook' };
  const render = () => { cursor = 0; const hook = useFlowSimulation(options); assert.deepEqual(hook.errors, []); return hook; };
  return { render, dispose() { delete globalThis[bridge]; } };
}

test('snapshot móvil y hook real transportan H2, galería local y elección H3 sin perder fotos ni tarifa', async () => {
  const subject = await mobileMediaHook(mobileMediaSnapshot());
  const list = units(2), available = properties(1).map(property => ({ ...property, departamentos_disponibles: list }));
  const push = (hook, fixture) => { assert.equal(hook.recordInput(fixture), true); return subject.render(); };
  try {
    let hook = subject.render();
    hook = push(hook, 'Busco alojamiento para dos personas en Todas las zonas.');
    hook = push(hook, { status: 200, body: { ...searchReply(available), confirmado: 0 } });
    hook = push(hook, 'Sí, confirmo.');
    hook = push(hook, { status: 200, body: searchReply(available) });
    hook = push(hook, reservationInteractionReply(selectAction(hook.messages.at(-1).attachments[0].items[0])));
    assert.equal(hook.result.variables.nueva_reserva.pending, 'property');
    hook = push(hook, { status: 200, body: propertyReply() });
    hook = push(hook, 'Quiero ver los departamentos disponibles.');
    assert.equal(hook.result.variables.nueva_reserva.pending, 'search');
    hook = push(hook, { status: 200, body: { ...searchReply(available), confirmado: 0 } });
    assert.equal(hook.result.variables.nueva_reserva.pending, 'property');
    hook = push(hook, { status: 200, body: propertyReply(list, true) });
    const cards = hook.messages.at(-1).attachments[0];
    assert.equal(hook.result.variables.nueva_reserva.stage, 'units');
    assert.equal(cards.entityType, 'unit');
    assert.deepEqual(cards.items.map(item => item.id), ['u1', 'u2']);
    assert.deepEqual(cards.items[1].images.map(item => item.url), gallery('unit-2').map(item => item.url));
    assert.match(cards.items[1].priceText, /USD 101 más impuestos/u);
    const queries = hook.result.trace.filter(entry => entry.httpMethod).length;
    hook = push(hook, reservationInteractionReply(galleryAction(cards.items[1])));
    assert.equal(hook.current.awaitingInput, 'reply');
    assert.equal(hook.result.trace.filter(entry => entry.httpMethod).length, queries, 'más fotos es local');
    const opened = hook.messages.at(-1).attachments[0];
    assert.equal(opened.type, 'gallery'); assert.equal(opened.id, 'u2'); assert.equal(opened.images.length, 14);
    hook = push(hook, reservationInteractionReply(opened.actions.find(action => action.type === 'select')));
    assert.equal(hook.result.variables.nueva_reserva.pending, 'unit');
    assert.equal(hook.current.inputs['nr_request.departamento_id'], 'u2');
    hook = push(hook, { status: 200, body: unitReply() });
    assert.equal(hook.result.variables.nueva_reserva.stage, 'unit');
    assert.equal(hook.messages.at(-1).attachments[0].items[0].id, 'u2');
    assert.equal(hook.result.variables.gestion_comercial, undefined);
  } finally { subject.dispose(); }
});
