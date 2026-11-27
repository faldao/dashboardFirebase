import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialMobileWorkspace } from '../lib/studio/mobile-default.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';
import { getFlowHttpApi } from '../lib/studio/flow-http.mjs';
import { prepareHttpRequest } from '../lib/studio/http-api.mjs';
import { prepareConversationHttpRequest } from '../lib/studio/conversation-http.mjs';
import { createIdentificationService } from '../../ViproomerChatbotBackend/lib/reservation-identification/service.mjs';
import { createReservationGuestService } from '../../ViproomerChatbotBackend/lib/reservation-identification/guest-service.mjs';
import { createGuestAssistanceService as createBot } from '../../ViproomerChatbotBackend/lib/guest-assistance/service.mjs';
import { collectConversationProfile } from '../../ViproomerChatbotBackend/lib/conversation/guest-profile.mjs';
import { createGuestAssistanceService as createHosts } from '../../dashboard-hosts/lib/integrations/guest-assistance.js';
import { knowledgeFixture } from '../../dashboard-hosts/test/helpers/knowledge-fixture.mjs';

const SESSION = 'profile-connected-fixture';
const NOW = () => Date.parse('2026-11-19T18:00:00Z');
const OLD = { phone: '+5491112345678', email: 'reserva@example.com' };
const NEW_EMAIL = 'ale@example.com';
const CHECKIN_QUESTION = 'Quería saber cómo hacer el check in. La reserva está a nombre de mi hermana Mariela Perez.';
const CHOICE = 'Conservá el teléfono de la reserva y usá el correo que te pasé';
const CHECKIN = 'Antes de llegar, completá el registro de todas las personas de la estadía.';
const POOL = 'La pileta del club no está incluida en la estadía y requiere contratación adicional.';

function connected() {
  const workspace = createInitialMobileWorkspace(), fixtures = {}, calls = [], aiCalls = [], searches = [], contactReads = [], reservationWrites = [];
  const session = { idioma: 'es', simulation: true, conversation_profile: {} };
  const data = knowledgeFixture();
  data.records.set('propiedades/105', { nombre: 'Arelauquen Modern Lodge', checkin_instructions: CHECKIN,
    faq: [{ question: '¿La estadía incluye pileta?', answer: POOL }] });
  data.records.set('propiedades/105/departamentos/264062', { nombre: 'Casa 1' });
  data.records.set('Reservas/profile-room-fixture', { propiedad_id: '105', rsrvid: '700001', id_zak: '264062', nombre_huesped: 'Mariela Perez', arrival_iso: '2026-11-26', departure_iso: '2026-11-29', status: 'Confirmed' });
  const reservation = { id: '105_700001', property_id: '105', property_name: 'Arelauquen Modern Lodge', wubook_reservation_id: '700001',
    guest_name: 'Mariela Perez', arrival_date: '2026-11-26', departure_date: '2026-11-29', room_document_ids: ['profile-room-fixture'], requires_import: false, source: 'hosts' };
  const profileStore = { load: async () => structuredClone(session.conversation_profile), save: async (id, next, revision) => {
    assert.equal(id, SESSION); assert.equal(session.conversation_profile.revision || 0, revision); session.conversation_profile = structuredClone(next); return true;
  } };
  const collectProfile = input => collectConversationProfile(input, { clock: NOW, store: profileStore, extract: async ({ user_message }) => ({
    contact_name: user_message.includes('soy Ale') ? 'Ale' : null,
    email: user_message.includes(NEW_EMAIL) ? NEW_EMAIL : null, phone: null,
  }) });
  const identitySessions = {
    load: async id => { assert.equal(id, SESSION); return { idioma: session.idioma, simulation: true, state: structuredClone(session.reservation_identification), profile: structuredClone(session.conversation_profile), assistance: structuredClone(session.guest_assistance) }; },
    save: async (id, state, revision) => { assert.equal(id, SESSION); assert.equal(session.reservation_identification?.revision || 0, revision); session.reservation_identification = structuredClone(state); return true; },
  };
  const identify = createIdentificationService({ sessions: identitySessions, clock: NOW,
    extract: async ({ user_message }) => ({ guest_name: user_message.includes('Mariela Perez') ? 'Mariela Perez' : null,
      arrival_date: user_message.includes('26 de noviembre de 2026') ? '26 de noviembre de 2026' : null }),
    search: async payload => { searches.push(payload); assert.equal(payload.guest_name, 'Mariela Perez'); assert.equal(payload.arrival_date, '2026-11-26');
      return { ok: true, status: 'unique', count: 1, candidates: [], reservation }; },
  });
  const guest = createReservationGuestService({ sessions: identitySessions, clock: NOW, extract: async () => ({}),
    inspectGuest: async payload => { contactReads.push(payload); assert.equal(payload.read_only, true); assert.deepEqual(payload.guest, {});
      assert.equal(payload.expected_guest_name, 'Mariela Perez'); return { session_id: SESSION, status: 'ready', read_only: true, write_performed: false, guest: OLD, reservation, revision: 1 }; },
    updateGuest: async payload => { reservationWrites.push(payload); assert.fail('la simulación no puede modificar los contactos reales'); },
    selectContacts: async context => context.user_message === CHOICE ? { phone: 'existing', email: 'provided', confidence: 'clear', requested_change: true, evidence: CHOICE }
      : { phone: 'unknown', email: 'unknown', confidence: 'unclear', evidence: '' },
  });
  const hosts = createHosts({ firestore: data.firestore, clock: NOW });
  const bot = createBot({ clock: NOW, collectProfile,
    sessions: { load: async id => { assert.equal(id, SESSION); return { idioma: session.idioma, simulation: true, state: structuredClone(session.guest_assistance), identification: structuredClone(session.reservation_identification), profile: structuredClone(session.conversation_profile) }; },
      save: async (id, state, revision) => { assert.equal(id, SESSION); assert.equal(session.guest_assistance?.revision || 0, revision); session.guest_assistance = structuredClone(state); return true; } },
    hosts: async payload => { assert.equal(payload.operation, 'context', 'no se ejecutan gestiones sobre la reserva'); return hosts(payload); },
    ai: async input => {
      aiCalls.push(input);
      if (input.phase === 'intent') {
        const message = input.context.user_message;
        if (message === CHOICE) return { intent: 'other', contact_reply: true, requires_action: false };
        return { intent: message.includes('pileta') ? 'property_info' : message.includes('check in') ? 'checkin' : 'other', contact_reply: false, requires_action: false };
      }
      if (input.phase === 'extract') return { data: input.context.user_message.includes('la casa') ? { property_query: 'la casa' } : {} };
      if (input.prompt_id === 'RESERVATION_IDENTIFICATION_CONVERSATIONAL') return { respuesta_ia: input.context.respuesta_base };
      const reply = input.context.active_domain === 'checkin' ? input.context.facts?.property?.checkin_instructions || input.context.respuesta_base
        : input.context.active_domain === 'property_info' ? input.context.facts?.property?.faq?.[0]?.answer || input.context.respuesta_base : input.context.respuesta_base;
      return { respuesta_ia: reply, needs_host_answer: false };
    },
  });
  const source = workspace.flows.find(flow => flow.id === workspace.flowId);
  const run = () => simulateFlow({ flow: source, flows: workspace.flows, genericApis: workspace.genericApis, sessionId: SESSION, stepInputHistory: fixtures });
  const save = (entry, value) => { (fixtures[`${entry.flowId}:${entry.stepId}`] ||= [])[entry.visitIndex] = value; };
  const send = async message => {
    const pending = run().trace.at(-1); assert.equal(pending.awaitingInput, 'reply'); save(pending, message);
    for (let i = 0; i < 100; i++) {
      const result = run(), current = result.trace.at(-1); if (current.awaitingInput !== 'http') return result;
      const active = workspace.flows.find(flow => flow.id === current.flowId), step = active.steps.find(step => step.id === current.stepId);
      const api = getFlowHttpApi(active, step.operation, workspace.genericApis);
      const prepared = prepareConversationHttpRequest(api.request, current.inputs);
      const request = prepareHttpRequest(prepared.config, prepared.variables), body = { ...JSON.parse(request.body), simulation: true };
      assert.equal(body.session_id, SESSION); const path = new URL(request.url).pathname; calls.push({ path, body });
      let response;
      if (path === '/api/entryPoint') response = { session_id: SESSION, idioma: 'es' };
      else if (path === '/api/chatExtractWithRespuestaIAHandler0') {
        // Stub only the H0 HTTP boundary. Its real profile collector and CAS
        // merge run here; classification text remains a deterministic fixture.
        await collectProfile({ ...body, idioma: 'es' });
        response = { intencion: body.user_message.includes('reserva') ? 'consulta_reserva_existente' : 'saludo', respuesta_ia: body.user_message.includes('reserva') ? '' : 'Hola, Ale. ¿En qué puedo ayudarte?' };
      } else if (path === '/api/identifyReservation') response = await identify(body);
      else if (path === '/api/reservationGuest') response = await guest(body);
      else if (path === '/api/guestAssistance') response = await bot(body);
      else assert.fail(`API inesperada: ${path}`);
      save(current, { status: 200, body: response });
    }
    assert.fail('El flujo entró en un bucle de pasos ocultos');
  };
  return { send, session, calls, aiCalls, searches, contactReads, reservationWrites, hostsWrites: data.writes };
}

test('el recorrido móvil conserva contacto distinto del titular, preferencia y reserva entre check-in y pileta', async () => {
  const app = connected();
  const hello = await app.send(`Hola, soy Ale, mi correo es ${NEW_EMAIL}`);
  assert.match(hello.trace.at(-1).message, /Ale/);
  assert.equal(app.session.conversation_profile.contact_name, 'Ale');
  assert.equal(app.session.conversation_profile.email, NEW_EMAIL);
  assert.equal(app.session.reservation_identification, undefined);

  const missing = await app.send(CHECKIN_QUESTION);
  assert.equal(missing.status, 'awaiting_input');
  assert.equal(app.session.reservation_identification.datos.contact_name, 'Ale');
  assert.equal(app.session.reservation_identification.datos.guest_name, 'Mariela Perez');
  assert.match(missing.trace.at(-1).message, /fecha|día|ingreso/iu);
  assert.equal(app.searches.length, 0);

  const choose = await app.send('el 26 de noviembre de 2026');
  assert.equal(choose.status, 'awaiting_input');
  assert.equal(app.session.reservation_identification.contact_preferences.fields.email, 'unresolved');
  const question = choose.trace.at(-1).message;
  assert.match(question, /correo|mail|email/iu);
  assert.equal(choose.trace.filter(entry => entry.message === question).length, 1, 'la elección se pregunta una vez aunque haya un salto entre flujos');
  assert.equal(app.session.guest_assistance.original_message, CHECKIN_QUESTION);
  assert.equal(app.reservationWrites.length, 0);

  const checked = await app.send(CHOICE);
  assert.equal(checked.status, 'awaiting_input');
  assert.equal(checked.trace.at(-1).message, CHECKIN);
  assert.equal(app.session.guest_assistance.intent, 'checkin');
  assert.equal(app.session.guest_assistance.original_message, CHECKIN_QUESTION, 'elegir contactos no reemplaza la consulta original');
  assert.equal(checked.variables.session_id, SESSION);
  assert.equal(checked.variables.telefono, OLD.phone);
  assert.equal(checked.variables.email, NEW_EMAIL, 'en simulación el contacto elegido debe ser la variable aunque Hosts no se modifique');
  assert.deepEqual(checked.variables.variables_conversacion.unit_ids, ['264062']);
  assert.equal(checked.variables.variables_conversacion.checkout_date, '2026-11-29');

  const pool = await app.send('¿Sabés si la casa tiene pileta?');
  assert.equal(pool.trace.at(-1).message, POOL);
  assert.equal(pool.variables.session_id, SESSION);
  assert.equal(pool.variables.variables_conversacion.property_id, '105');
  assert.equal(pool.variables.variables_conversacion.contact_name, 'Ale');
  assert.equal(pool.variables.variables_conversacion.reservation_holder_name, 'Mariela Perez');
  assert.equal(pool.variables.variables_conversacion.phone, OLD.phone);
  assert.equal(pool.variables.variables_conversacion.email, NEW_EMAIL);
  assert.deepEqual(pool.variables.variables_conversacion.unit_names, ['Casa 1']);
  assert.equal(app.searches.length, 1);
  assert.equal(app.reservationWrites.length, 0);
  assert.equal(app.hostsWrites.length, 0);
  assert.ok(app.contactReads.length > 0);
  const visible = pool.trace.filter(entry => entry.message).map(entry => entry.message);
  assert.equal(visible.filter(message => message === question).length, 1);
  assert.equal(visible.filter(message => /identifiqué tu reserva/iu.test(message)).length, 1);
  assert.ok(visible.every((message, index) => index === 0 || message !== visible[index - 1]), 'sin respuestas consecutivas duplicadas');
});
