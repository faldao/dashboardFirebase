import test from 'node:test';
import assert from 'node:assert/strict';
import { createReservationGuestService } from '../../ViproomerChatbotBackend/lib/reservation-identification/guest-service.mjs';
import { createGuestAssistanceService as createBot } from '../../ViproomerChatbotBackend/lib/guest-assistance/service.mjs';
import { createGuestAssistanceService as createHosts } from '../../dashboard-hosts/lib/integrations/guest-assistance.js';
import { knowledgeFixture } from '../../dashboard-hosts/test/helpers/knowledge-fixture.mjs';

const ID = 'checkin-no-assigned-unit-connected';
const NOW = () => Date.parse('2026-11-19T21:00:00Z');
const QUESTION = 'los datos de contacto los vemos después, ahora quería saber cómo hacer el check-in';
const INSTRUCTIONS = 'Antes de ingresar a Arelauquen Golf & Country Club se debe completar el formulario de registro con los datos de todas las personas de la estadía, para que la seguridad del club habilite el acceso. El equipo del alojamiento facilita el formulario si todavía no lo recibiste, consultalo con el equipo. Después del ingreso al club se continúa hacia la casa asignada. Las indicaciones particulares de apertura se coordinan por mensaje privado con el equipo del alojamiento.';
const reservation = { id: '105_700001', property_id: '105', property_name: 'Arelauquen Modern Lodge', wubook_reservation_id: '700001', guest_name: 'Ale Ludueña', arrival_date: '2026-11-26', departure_date: '2026-11-29', room_document_ids: [], requires_import: true, source: 'wubook' };

test('la conversación real de check-in usa instrucciones generales sin asignar casa ni escalar por contacto pendiente', async () => {
  const fixture = knowledgeFixture();
  fixture.records.set('propiedades/105', { nombre: reservation.property_name, checkin_instructions: INSTRUCTIONS });
  for (let index = 1; index <= 8; index++) fixture.records.set(`propiedades/105/departamentos/fixture-casa-${index}`, {
    nombre: `Casa ${index}`, checkin_time: '15:00', checkin_instructions: `Instrucción exclusiva de Casa ${index}.`,
  });
  const session = { idioma: 'es', simulation: true, profile: { revision: 1, contact_name: 'Alejandro lidueña', email: null },
    identification: { revision: 2, status: 'unique', datos: { guest_name: reservation.guest_name, contact_name: 'Alejandro lidueña', arrival_date: reservation.arrival_date },
      reservation, identification_key: JSON.stringify([reservation.guest_name, reservation.arrival_date, '', '', '']) },
    state: { revision: 1, intent: 'other', route: 'verify_contact', status: 'contact_review', original_message: 'tengo una reserva y quería confirmar que esté todo bien', data: {}, facts: {}, sources: [], requires_action: false },
  };
  const reservationWrites = [], hostCalls = [], knowledgeCalls = [], outboxCalls = [];
  const identitySessions = { load: async id => { assert.equal(id, ID); return { idioma: session.idioma, simulation: true, profile: session.profile, state: structuredClone(session.identification), assistance: structuredClone(session.state) }; },
    save: async (id, state, revision) => { assert.equal(id, ID); assert.equal(session.identification.revision, revision); session.identification = structuredClone(state); return true; } };
  const guest = createReservationGuestService({ sessions: identitySessions, clock: NOW, extract: async () => ({}),
    inspectGuest: async payload => { assert.equal(payload.read_only, true); return { session_id: ID, status: 'missing_contact', read_only: true, write_performed: false, guest: { phone: '+5491112345015', email: null }, reservation, revision: 1 }; },
    selectContacts: async () => ({ phone: 'unclear', email: 'unclear', confidence: 'unclear', evidence: '' }),
    updateGuest: async payload => { reservationWrites.push(payload); assert.fail('no se modifican reservas en la prueba'); },
  });
  const hosts = createHosts({ firestore: fixture.firestore, clock: NOW });
  const bot = createBot({ clock: NOW, sessions: { load: async id => { assert.equal(id, ID); return structuredClone(session); },
    save: async (id, state, revision) => { assert.equal(id, ID); assert.equal(session.state.revision, revision); session.state = structuredClone(state); return true; } },
    hosts: async payload => { hostCalls.push(payload); assert.equal(payload.operation, 'context'); return hosts(payload); },
    knowledge: async payload => { knowledgeCalls.push(payload); return payload.operation === 'retrieve' ? { status: 'missing', sources: [] }
      : { status: 'pending_configuration', query: { id: payload.query_id, status: 'pending_configuration' } }; },
    outbox: { enqueue: async payload => { outboxCalls.push(payload); return { id: 'unexpected-outbox', status: 'pending_configuration' }; } },
    ai: async input => input.phase === 'intent' ? { intent: 'checkin', contact_reply: false, requires_action: false }
      : input.phase === 'extract' ? { data: {} }
      : { respuesta_ia: 'No tengo ese dato confirmado. Puedo consultar al equipo.', needs_host_answer: true },
  });

  const contact = await guest({ session_id: ID, user_message: 'sí, así figura', respuesta_ia: '¿Puede figurar así en la confirmación de tu reserva?', simulation: true });
  assert.equal(contact.contact_stage, 'choose');
  assert.match(contact.respuesta_ia, /falta un correo de contacto/iu);
  assert.doesNotMatch(contact.respuesta_ia, /null|undefined|correo que me pasaste/iu);
  const render = await bot({ session_id: ID, phase: 'render_identification', user_message: 'sí, así figura', respuesta_previa: '¿Puede figurar así en la confirmación de tu reserva?', simulation: true });
  assert.doesNotMatch(render.respuesta_ia, /null|undefined|correo que me pasaste/iu);
  const turn = { session_id: ID, user_message: QUESTION, respuesta_previa: render.respuesta_ia,
    historial_usuario: ['soy Alejandro lidueña', 'está a mi nombre para el 26 de este mes', 'sí', 'Arelauquen', 'sí, así figura', QUESTION], simulation: true };
  const routed = await bot({ ...turn, phase: 'intent' });
  assert.equal(routed.route, 'checkin');
  assert.equal(routed.reservation_verified, true);
  await bot({ ...turn, phase: 'extract', domain: 'checkin' });
  const context = await bot({ ...turn, phase: 'context', domain: 'checkin' });
  assert.equal(context.facts.property.id, '105');
  assert.equal(context.facts.departments.length, 8);
  const reply = await bot({ ...turn, phase: 'respond', domain: 'checkin' });
  assert.equal(reply.respuesta_ia, INSTRUCTIONS);
  assert.equal(reply.status, 'answered');
  assert.equal(reply.session_id, ID);
  assert.equal(reply.conversation_variables.contact_name, 'Alejandro lidueña');
  assert.equal(reply.conversation_variables.reservation_holder_name, 'Ale Ludueña');
  assert.equal(reply.conversation_variables.property_id, '105');
  assert.equal(reply.conversation_variables.checkin_date, '2026-11-26');
  assert.equal(reply.conversation_variables.checkout_date, '2026-11-29');
  assert.deepEqual(reply.conversation_variables.unit_ids, []);
  assert.doesNotMatch(reply.respuesta_ia, /Casa [1-8]|15:00|pendiente|guardada|enviad|registrad|null|undefined/iu);
  assert.equal(hostCalls.length, 1);
  assert.equal(hostCalls[0].property_id, '105');
  assert.equal(hostCalls[0].wubook_reservation_id, undefined, 'sin importar no se simula la prueba de una unidad asignada');
  assert.equal(knowledgeCalls.filter(call => call.operation === 'query').length, 0, 'no crea una consulta al equipo cuando ya existen instrucciones');
  assert.equal(outboxCalls.length, 0);
  assert.equal(reservationWrites.length, 0);
  assert.equal(fixture.writes.length, 0);
});
