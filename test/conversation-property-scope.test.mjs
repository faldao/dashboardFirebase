import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanData, extractData, isGenericCatalogReference } from '../../ViproomerChatbotBackend/lib/guest-assistance/model.mjs';
import { createGuestAssistanceService as createBot } from '../../ViproomerChatbotBackend/lib/guest-assistance/service.mjs';
import { createGuestAssistanceService as createHosts } from '../../dashboard-hosts/lib/integrations/guest-assistance.js';
import { knowledgeFixture } from '../../dashboard-hosts/test/helpers/knowledge-fixture.mjs';

test('las referencias genéricas a la casa no se convierten en selectores de otro alojamiento', () => {
  for (const value of ['la casa', 'mi casa', 'esa casa', 'la casa de mi reserva', 'casas', 'my house', 'our home', 'houses', 'homes', 'el chalet', 'mi cabaña']) {
    assert.equal(isGenericCatalogReference(value), true, value);
    assert.deepEqual(extractData({ data: { property_query: value, department_query: value } }, `Consulto sobre ${value}`), {});
    assert.deepEqual(cleanData({ property_query: value, department_query: value }), {});
  }
});

test('los nombres de propiedades y números de unidad explícitos conservan su significado', () => {
  for (const value of ['Casa Blanca', 'Casa 2', 'Arelauquen', 'Urbana Suites', '109', 'Home 12']) {
    assert.equal(isGenericCatalogReference(value), false, value);
    assert.equal(extractData({ data: { property_query: value } }, `Quiero consultar ${value}`).property_query, value);
  }
});

function connected({ missingCheckinAnswer = false } = {}) {
  const app = knowledgeFixture();
  app.records.set('propiedades/105', { nombre: 'Arelauquen Modern Lodge', checkin_instructions: 'Completá el registro de los ocupantes antes de llegar.', caracteristicas: { Pileta: { available: true, included: false, description: 'Las instalaciones del club requieren contratación adicional.' } } });
  app.records.set('propiedades/105/departamentos/264062', { nombre: 'Casa 1' });
  app.records.set('Reservas/assigned-room', { propiedad_id: '105', rsrvid: '700001', id_zak: '264062', nombre_huesped: 'Ale Ludueña', arrival_iso: '2026-11-26', departure_iso: '2026-11-29', status: 'Confirmed' });
  const datos = { guest_name: 'Ale Ludueña', arrival_date: '2026-11-26' };
  const session = { idioma: 'es', simulation: true, identification: { revision: 1, datos, identification_key: JSON.stringify(['Ale Ludueña', '2026-11-26', '', '', '']), status: 'unique', reservation: { id: '105_700001', property_id: '105', property_name: 'Arelauquen Modern Lodge', wubook_reservation_id: '700001', guest_name: 'Ale Ludueña', arrival_date: '2026-11-26', departure_date: '2026-11-29', room_document_ids: ['assigned-room'], requires_import: false } } };
  const hostsCalls = [], aiCalls = [], knowledgeCalls = [], id = 'conversation-scope-fixture';
  const now = () => Date.parse('2026-11-19T18:00:00Z');
  const hosts = createHosts({ firestore: app.firestore, clock: now });
  const bot = createBot({
    clock: now,
    sessions: { load: async sessionId => { assert.equal(sessionId, id); return structuredClone(session); }, save: async (sessionId, state, revision) => { assert.equal(sessionId, id); assert.equal(session.state?.revision || 0, revision); session.state = structuredClone(state); return true; } },
    hosts: async payload => { hostsCalls.push(payload); return hosts(payload); },
    knowledge: async payload => {
      knowledgeCalls.push(payload);
      assert.equal(payload.operation, 'retrieve', 'una respuesta configurada no debe crear una consulta al host');
      return { status: 'missing', answer: null, sources: [] };
    },
    ai: async input => {
      aiCalls.push(input);
      if (input.phase === 'intent') return { intent: input.context.user_message.includes('check') ? 'checkin' : 'property_info', requires_action: false };
      if (input.phase === 'extract') return { data: input.context.user_message.includes('casa') ? { property_query: 'la casa', department_query: 'la casa' } : {} };
      if (input.context.active_domain === 'checkin' && missingCheckinAnswer) return { respuesta_ia: 'No tengo ese dato confirmado.', needs_host_answer: true };
      return { respuesta_ia: input.context.active_domain === 'checkin' ? 'Completá el registro de los ocupantes antes de llegar.' : 'Las instalaciones del club requieren contratación adicional.', needs_host_answer: false };
    },
  });
  const history = [], guestHistory = [];
  return { session, hostsCalls, aiCalls, knowledgeCalls, writes: app.writes, async send(message) {
    guestHistory.push(message); history.push({ role: 'user', content: message });
    const previous = [...history].reverse().find(item => item.role === 'assistant')?.content || '';
    let result;
    for (const phase of ['intent', 'extract', 'context', 'respond']) result = await bot({ session_id: id, phase, simulation: true, user_message: message, historial_usuario: [...guestHistory], historial_conversacion: structuredClone(history), respuesta_previa: previous });
    history.push({ role: 'assistant', content: result.respuesta_ia });
    return result;
  } };
}

test('de check-in a pileta conserva sesión, reserva y casa aunque la extracción devuelva «la casa»', async () => {
  const app = connected();
  const checkin = await app.send('quería saber cómo es el check in');
  const pool = await app.send('sabes si la casa tiene pileta?');
  assert.equal(pool.session_id, checkin.session_id);
  assert.equal(pool.reservation_verified, true);
  assert.equal(pool.reservation.property_id, '105');
  assert.equal(pool.reservation.arrival_date, '2026-11-26');
  assert.equal(pool.reservation.departure_date, '2026-11-29');
  assert.equal(app.session.state.catalog_scope, 'verified_reservation');
  assert.equal(pool.conversation_variables.property_id, '105');
  assert.deepEqual(pool.conversation_variables.unit_ids, ['264062']);
  assert.equal(pool.conversation_variables.checkin_date, '2026-11-26');
  assert.equal(pool.conversation_variables.checkout_date, '2026-11-29');
  assert.deepEqual(pool.missing_fields, []);
  assert.doesNotMatch(pool.respuesta_ia, /qué propiedad|nombre de la reserva|fecha de ingreso/iu);
  for (const call of app.hostsCalls) {
    assert.equal(call.property_id, '105');
    assert.equal(call.wubook_reservation_id, '700001');
    assert.equal(call.property_query, undefined);
    assert.equal(call.department_query, undefined);
  }
  assert.equal(app.writes.length, 0);
});

test('las instrucciones de ingreso cargadas responden aunque la IA marque por error que falta el dato', async () => {
  const app = connected({ missingCheckinAnswer: true });
  const checkin = await app.send('quería saber cómo es el check in');
  assert.equal(checkin.status, 'answered');
  assert.match(checkin.respuesta_ia, /registro de los ocupantes/iu);
  assert.doesNotMatch(checkin.respuesta_ia, /No tengo|pendiente|consultar al equipo|qué propiedad/iu);
  assert.equal(app.aiCalls.filter(call => call.phase === 'respond').length, 1, 'se conserva la IA conversacional');
  assert.match(app.aiCalls.find(call => call.phase === 'respond').context.respuesta_base, /registro de los ocupantes/iu);
  assert.ok(app.knowledgeCalls.every(call => call.operation === 'retrieve'));
  assert.equal(app.writes.length, 0);
  const pool = await app.send('sabes si la casa tiene pileta?');
  assert.equal(pool.session_id, checkin.session_id);
  assert.equal(pool.conversation_variables.property_name, 'Arelauquen Modern Lodge');
  assert.equal(pool.conversation_variables.checkout_date, '2026-11-29');
  assert.deepEqual(pool.conversation_variables.unit_names, ['Casa 1']);
});
