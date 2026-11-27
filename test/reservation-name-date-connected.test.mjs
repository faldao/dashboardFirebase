import test from 'node:test';
import assert from 'node:assert/strict';
import { createIdentificationService } from '../../ViproomerChatbotBackend/lib/reservation-identification/service.mjs';
import { createGuestAssistanceService } from '../../ViproomerChatbotBackend/lib/guest-assistance/service.mjs';
import { createReservationSearch } from '../../dashboard-hosts/lib/integrations/reservation-search.js';

const ID = 'near-name-date-connected';
const NOW = () => Date.parse('2026-11-19T20:00:00Z');
const property = { id: '105', data: () => ({ nombre: 'Arelauquen Modern Lodge', api_key: 'fixture-only' }) };
const liveRow = { id: 'room-fixture', live: true, liveRoomCount: 1, data: () => ({ propiedad_id: '105', rsrvid: '700001', id_human: 'AL-TEST', nombre_huesped: 'Ale Ludueña', arrival_iso: '2026-11-26', departure_iso: '2026-11-29', status: 'Confirmed' }) };
function harness() {
  const session = { idioma: 'es', profile: { revision: 1, contact_name: 'Alejandro lidueña' }, assistance: { revision: 1, intent: 'other', route: 'identify_reservation', status: 'needs_identification', requires_reservation: true, reservation_summary_requested: true, original_message: 'tengo una reserva y quería confirmar que esté todo bien', data: {}, facts: {}, sources: [], queue: [] } };
  const requests = [], aiCalls = [];
  const chain = result => ({ select() { return this; }, where() { return this; }, limit() { return this; }, get: async () => result });
  const firestore = { collection(name) { if (name === 'propiedades') return chain({ docs: [property] }); if (name === 'Reservas') return chain({ docs: [] }); throw new Error(`Unexpected collection ${name}`); } };
  const hosts = createReservationSearch({ firestore, getReservationGroupKey: data => `${data.propiedad_id}_${data.rsrvid}`, readWuBook: async () => ({ rows: [liveRow], accounts: 1, customers: 0 }) });
  const identify = createIdentificationService({ clock: NOW,
    sessions: { load: async () => ({ idioma: session.idioma, profile: session.profile, state: structuredClone(session.identification), assistance: structuredClone(session.assistance) }), save: async (_id, state, revision) => { assert.equal(session.identification?.revision || 0, revision); session.identification = structuredClone(state); return true; } },
    extract: async ({ user_message }) => ({ contact_name: null, guest_name: null, arrival_date: null, property: user_message.includes('Arelauquen') ? 'Arelauquen' : null }),
    search: async input => { requests.push(input); return hosts(input); },
  });
  const assist = createGuestAssistanceService({ clock: NOW,
    sessions: { load: async () => ({ idioma: session.idioma, profile: session.profile, state: structuredClone(session.assistance), identification: structuredClone(session.identification) }), save: async (_id, state, revision) => { assert.equal(session.assistance.revision, revision); session.assistance = structuredClone(state); return true; } },
    ai: async input => { aiCalls.push(input); return { intent: input.context.user_message.includes('pileta') ? 'property_info' : 'other', requires_action: false, identification_reply: !input.context.user_message.includes('pileta') }; },
    hosts: async () => ({ ok: true, status: 'ready', facts: {}, sources: [], missing_fields: [] }),
  });
  let visible = '¿A nombre de quién está y cuál es la fecha de ingreso?';
  const users = [];
  return { session, requests, aiCalls, async identify(message, route = true) {
    users.push(message);
    if (route) {
      const routed = await assist({ session_id: ID, phase: 'intent', user_message: message, respuesta_previa: visible, historial_usuario: [...users] });
      assert.equal(routed.route, 'identify_reservation');
    }
    const result = await identify({ session_id: ID, user_message: message, respuesta_ia: visible, historial_usuario: [...users] });
    const rendered = await assist({ session_id: ID, phase: 'render_identification', user_message: message, respuesta_previa: visible, historial_usuario: [...users] });
    visible = rendered.respuesta_ia;
    return { result, rendered };
  }, async newTopic(message) {
    return assist({ session_id: ID, phase: 'intent', user_message: message, respuesta_previa: visible, historial_usuario: [...users, message] });
  }, async extractNewTopic(message) { return assist({ session_id: ID, phase: 'extract', domain: 'property_info', user_message: message, respuesta_previa: visible, historial_usuario: [...users, message] }); } };
}

test('la frase de la captura propone fecha enseguida y valida propiedad/nombre parecido antes de identificar', async () => {
  const app = harness();
  const date = await app.identify('está a mi nombre para el 26 de este mes', false);
  assert.equal(date.result.arrival_date_proposal.date, '2026-11-26');
  assert.match(date.rendered.respuesta_ia, /26 de noviembre de 2026/);
  assert.equal(app.requests.length, 0);
  const similar = await app.identify('si');
  assert.equal(similar.result.name_confirmation_status, 'awaiting_property');
  assert.equal(similar.result.reservation, undefined);
  assert.match(similar.rendered.respuesta_ia, /nombre parecido/);
  assert.doesNotMatch(JSON.stringify(similar.result), /Ale Ludueña|700001|room-fixture/);
  const propertyReply = await app.identify('Arelauquen');
  assert.equal(propertyReply.result.name_confirmation_status, 'awaiting_confirmation');
  assert.match(propertyReply.rendered.respuesta_ia, /Ale L\./);
  assert.doesNotMatch(propertyReply.rendered.respuesta_ia, /¿.*fecha|Booking|Airbnb/iu);
  const confirmed = await app.identify('Sí, así figura');
  assert.equal(confirmed.result.status, 'unique');
  assert.equal(confirmed.result.reservation.guest_name, 'Ale Ludueña');
  assert.equal(confirmed.result.datos.contact_name, 'Alejandro lidueña');
  assert.equal(confirmed.result.reservation.arrival_date, '2026-11-26');
  assert.equal(confirmed.result.requires_channel_code, false);
  assert.equal(app.requests.at(-1).guest_name, 'Ale Ludueña');
  assert.equal(app.requests.at(-1).property, '105');
  assert.match(confirmed.rendered.respuesta_ia, /identifiqué tu reserva/iu);
  assert.equal((confirmed.rendered.respuesta_ia.match(/\?/g) || []).length, 0);
  assert.equal(app.session.profile.contact_name, 'Alejandro lidueña');
});

test('una nueva consulta informativa puede salir de la aclaración sin aceptar el candidato parecido', async () => {
  const app = harness();
  await app.identify('está a mi nombre para el 26 de este mes', false);
  await app.identify('si');
  const response = await app.newTopic('¿La casa tiene pileta?');
  assert.equal(response.route, 'property_info');
  assert.equal(response.reservation_verified, false);
  const extracted = await app.extractNewTopic('¿La casa tiene pileta?');
  assert.equal(extracted.route, 'property_info');
  assert.equal(app.session.identification.reservation, undefined);
});
