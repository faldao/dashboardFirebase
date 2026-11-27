import test from 'node:test';
import assert from 'node:assert/strict';
import { MANUALS } from '../tools/import-areluquen-manual-knowledge.mjs';
import { createGuestAssistanceService as createBot } from '../../ViproomerChatbotBackend/lib/guest-assistance/service.mjs';
import { createGuestAssistanceService as createHosts } from '../../dashboard-hosts/lib/integrations/guest-assistance.js';
import { knowledgeFixture } from '../../dashboard-hosts/test/helpers/knowledge-fixture.mjs';

// Small contract fixtures. No dependency on private local import plans or data.
const plan = { houses: MANUALS.map(manual => {
  const scope = { scope: 'unit', property_id: '105', unit_id: manual.unit_id, scope_key: JSON.stringify(['unit', '105', manual.unit_id]) };
  const id = `fixture-parking-${manual.house}`, versionId = `fixture-version-${manual.house}`;
  const entry = { ...scope, id, topic: 'manual_estacionamiento_ubicacion', question: '¿Dónde debo estacionar?', revision: 1, current_version_id: versionId };
  const version = { ...entry, id: versionId, entry_id: id, answer: 'Estacioná frente a la vivienda.', source: { type: 'document', reference: `Manual Casa ${manual.house}, diapositiva 10` }, valid_from: null, valid_until: null };
  const document = { kind: 'guest_manual', property_id: '105', unit_id: manual.unit_id, manual_id: manual.manual_id, title: `ARE23 - GUEST BOOK ${manual.house}`, url: `https://docs.google.com/presentation/d/${manual.manual_id}/view`, slides: [10] };
  return { ...manual, actions: [{ entry, version }], manualDocument: { after: document } };
}) };
function connected(house = 1, verified = true) {
  const data = knowledgeFixture(), row = plan.houses.find(item => item.house === house);
  data.records.set('propiedades/105', { nombre: 'Arelauquen Modern Lodge' });
  for (const item of plan.houses) {
    data.records.set(`propiedades/105/departamentos/${item.unit_id}`, { nombre: `Casa ${item.house}` });
    data.records.set(`guest_manual_documents/105_${item.unit_id}`, item.manualDocument.after);
    for (const action of item.actions) {
      data.records.set(`guest_knowledge_entries/${action.entry.id}`, action.entry);
      data.records.set(`guest_knowledge_versions/${action.version.id}`, action.version);
    }
  }
  const sessionId = `manual-connected-${house}`, roomId = `manual-fixture-room-${house}`;
  data.records.set(`Reservas/${roomId}`, { propiedad_id: '105', rsrvid: '700001', id_zak: row.unit_id, nombre_huesped: 'Persona Prueba', arrival_iso: '2026-11-26', departure_iso: '2026-11-29', status: 'Confirmed' });
  const reservation = { id: '105_700001', property_id: '105', property_name: 'Arelauquen Modern Lodge', wubook_reservation_id: '700001', guest_name: 'Persona Prueba', arrival_date: '2026-11-26', departure_date: '2026-11-29', room_document_ids: [roomId], requires_import: false, source: 'hosts' };
  const datos = { guest_name: reservation.guest_name, arrival_date: reservation.arrival_date };
  const session = { idioma: 'es', simulation: true, ...(verified ? { identification: { status: 'unique', reservation, datos, identification_key: JSON.stringify([datos.guest_name, datos.arrival_date, '', '', '']) } } : {}) };
  const now = () => Date.parse('2026-11-19T18:00:00Z');
  const host = createHosts({ firestore: data.firestore, clock: now });
  const aiCalls = [], apiCalls = [];
  const service = createBot({
    clock: now,
    sessions: { load: async id => { assert.equal(id, sessionId); return structuredClone(session); }, save: async (id, next, revision) => { assert.equal(id, sessionId); assert.equal(session.state?.revision || 0, revision); session.state = structuredClone(next); return true; } },
    hosts: async payload => { apiCalls.push(payload); return host(payload); },
    knowledge: async payload => data.service.integration(payload),
    ai: async input => {
      aiCalls.push(input);
      assert.doesNotMatch(JSON.stringify(input.context), /docs\.google\.com/);
      if (input.phase === 'intent') return { intent: 'apartment_info', requires_action: false };
      if (input.phase === 'extract') return { data: {} };
      return { respuesta_ia: input.context.respuesta_base, needs_host_answer: false };
    },
  });
  const history = [], guests = []; let previous = '';
  async function send(message) {
    guests.push(message); history.push({ role: 'user', content: message });
    let result;
    for (const phase of ['intent', 'extract', 'context', 'respond']) {
      result = await service({ session_id: sessionId, user_message: message, phase, simulation: true, historial_usuario: [...guests], historial_conversacion: structuredClone(history), respuesta_previa: previous });
      if (result.status === 'needs_identification') return result;
    }
    previous = result.respuesta_ia; history.push({ role: 'assistant', content: previous });
    return result;
  }
  return { send, session, sessionId, row, aiCalls, apiCalls, writes: data.writes };
}

test('el contrato de los ocho manuales conecta Hosts y bot y conserva la casa y sesión', async () => {
  for (let house = 1; house <= 8; house++) {
    const app = connected(house);
    const reply = await app.send('Pasame el manual de mi casa');
    assert.equal(reply.session_id, app.sessionId);
    assert.match(reply.respuesta_ia, new RegExp(`Manual de la Casa ${house}:`));
    assert.ok(reply.respuesta_ia.includes(app.row.manualDocument.after.url));
    assert.equal(app.aiCalls.length, 0);
    assert.equal(app.writes.length, 0);
  }
});

test('elegir una casa ajena no comparte su manual y sin reserva inicia identificación', async () => {
  const app = connected(1);
  const wrong = await app.send('Pasame el manual de la Casa 2');
  assert.doesNotMatch(wrong.respuesta_ia, /docs\.google\.com/);
  const guest = connected(1, false);
  const missing = await guest.send('Pasame el manual de mi casa');
  assert.equal(missing.status, 'needs_identification');
  assert.equal(missing.route, 'identify_reservation');
  assert.doesNotMatch(JSON.stringify(missing), /docs\.google\.com/);
});

test('una pregunta natural usa la respuesta publicada y adjunta sólo su manual fuera de la IA', async () => {
  const app = connected(1);
  const result = await app.send('¿Dónde estaciono?');
  assert.match(result.respuesta_ia, /frente a la vivienda/iu);
  assert.ok(result.respuesta_ia.includes(app.row.manualDocument.after.url));
  assert.equal(result.session_id, app.sessionId);
  assert.ok(app.aiCalls.length > 0);
  assert.equal(app.writes.length, 0);
});
