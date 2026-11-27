import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureGuestAssistanceWorkspace } from '../lib/studio/guest-assistance-flows.mjs';
import { ensureGuestProfileWorkspace, GUEST_PROFILE_FLOW_KEY } from '../lib/studio/guest-profile-flow.mjs';
import { validateFlow } from '../lib/studio/flow-model.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';
import { getFlowHttpApi } from '../lib/studio/flow-http.mjs';
import { prepareHttpRequest } from '../lib/studio/http-api.mjs';
import { publishFlowVersion, restoreFlowVersionAsDraft } from '../lib/studio/flow-versions.mjs';
import { migrateReservationWorkspace, GUEST_PROFILE_WORKSPACE_MIGRATION } from '../lib/studio/workspace-migrations.mjs';
import { createHandler0Demo } from '../lib/studio/handler0-demo.mjs';
import { OSVALDOBOT_FLOW_ID } from '../lib/studio/osvaldobot-reservations.mjs';

const SESSION = 'guest-profile-simulation';
const profile = { contact_name: 'Ale', phone: '+5491112345678', email: 'ale@example.com', property_id: '105', property_name: 'Arelauquen', unit_ids: ['264062'], unit_names: ['Casa 1'], checkin_date: '2026-11-26', checkout_date: '2026-11-29' };
const response = extra => ({ session_id: SESSION, intent: 'checkin', route: 'checkin', status: 'ready', data: {}, facts: {}, respuesta_ia: '', requires_reservation: true, reservation_verified: true, requires_action: false, conversation_variables: profile, ...extra });
const workspace = () => ensureGuestAssistanceWorkspace({ flows: [], genericApis: [] }).workspace;

function simulation(ws) {
  const flow = ws.flows.find(f => f.guestAssistanceDomain === 'other'), fixtures = {}, calls = [];
  const run = () => simulateFlow({ flow, flows: ws.flows, genericApis: ws.genericApis, stepInputHistory: fixtures, sessionId: SESSION });
  const save = (entry, value) => { const key = `${entry.flowId}:${entry.stepId}`; (fixtures[key] ||= [])[entry.visitIndex] = value; };
  return { run, calls, submit(message) { const pending = run().trace.at(-1); assert.equal(pending.awaitingInput, 'reply'); save(pending, message); },
    drive(handler) { for (let i = 0; i < 100; i++) { const result = run(), pending = result.trace.at(-1); if (pending.awaitingInput !== 'http') return result;
      const active = ws.flows.find(f => f.id === pending.flowId), step = active.steps.find(s => s.id === pending.stepId);
      const api = getFlowHttpApi(active, step.operation, ws.genericApis), request = prepareHttpRequest(api.request, pending.inputs);
      const call = { path: new URL(request.url).pathname, body: JSON.parse(request.body), flowId: active.id }; calls.push(call);
      save(pending, { status: 200, body: handler(call) });
    } assert.fail('Bucle oculto de contacto'); },
  };
}

test('instala un flujo de contacto reutilizable y todas las conexiones y variables son válidas', () => {
  const original = workspace(), before = structuredClone(original);
  const result = ensureGuestProfileWorkspace(original, { now: 100 });
  assert.equal(result.changed, true); assert.deepEqual(result.warnings, []); assert.deepEqual(original, before);
  assert.equal(result.workspace.flows.filter(f => f.exampleKey === GUEST_PROFILE_FLOW_KEY).length, 1);
  for (const flow of result.workspace.flows) assert.deepEqual(validateFlow(flow, result.workspace.flows, result.workspace.genericApis), [], flow.name);
  const contact = result.workspace.flows.find(f => f.id === result.contactFlowId);
  assert.equal(contact.steps.find(s => s.id === contact.startStepId).operation, contact.apis[0].id);
  for (const variable of ['variables_conversacion', 'nombre_contacto', 'telefono_contacto', 'email_contacto', 'propiedad_id', 'unidades_id', 'fecha_ingreso', 'fecha_salida']) assert.equal(contact.variables.find(v => v.name === variable).scope, 'session');
  const repeat = ensureGuestProfileWorkspace(result.workspace, { now: 200 }); assert.equal(repeat.changed, false); assert.equal(repeat.workspace, result.workspace);
});

test('archiva antes de cambiar las conexiones y conserva el puntero de producción', () => {
  const original = workspace();
  const published = original.flows.map(f => publishFlowVersion(f, { now: 50 }));
  const source = { ...original, flows: published };
  const result = ensureGuestProfileWorkspace(source, { now: 100 });
  for (const old of published) { const next = result.workspace.flows.find(f => f.id === old.id); assert.equal(next.productionVersion, old.productionVersion); assert.deepEqual(next.versions, old.versions); }
  const identification = result.workspace.flows.find(f => f.id === result.identificationFlowId);
  const register = identification.steps.find(s => s.name === 'Importar y completar contacto del huésped');
  assert.equal(register.conditions.find(c => c.value === 'collecting_contact').nextStepId, `flow:${result.contactFlowId}`);
});

test('espera una elección natural y retoma la consulta original con el mismo session_id', () => {
  const ws = ensureGuestProfileWorkspace(workspace()).workspace, app = simulation(ws);
  let selected = false;
  const handler = ({ path, body }) => {
    assert.equal(body.session_id, SESSION);
    if (path === '/api/reservationGuest') {
      assert.equal(body.historial_usuario.at(-1), body.user_message);
      selected ||= body.user_message.includes('correo nuevo');
      return response({ status: selected ? 'unique' : 'collecting_contact', contact_stage: selected ? 'complete' : 'choose', datos: {},
        guest: selected ? { phone: profile.phone, email: profile.email } : {}, contact_preferences: {},
        respuesta_ia: selected ? 'Preferencia conservada.' : '¿Preferís conservar el correo de la reserva o usar el que me pasaste?' });
    }
    if (body.phase === 'intent') return response({ route: 'verify_contact' });
    if (body.phase === 'resume') return response({ route: 'checkin' });
    return response({ respuesta_ia: body.phase === 'respond' ? 'Para ingresar, completá el registro de los ocupantes.' : '' });
  };
  app.submit('Quiero revisar mis datos');
  const pending = app.drive(handler);
  assert.match(pending.trace.at(-1).message, /correo de la reserva/);
  app.submit('Conservá el teléfono y usá el correo nuevo');
  const answered = app.drive(handler);
  assert.equal(answered.trace.at(-1).message, 'Para ingresar, completá el registro de los ocupantes.');
  assert.equal(answered.variables.session_id, SESSION);
  assert.equal(answered.variables.nombre_contacto, 'Ale');
  assert.equal(answered.variables.telefono_contacto, profile.phone);
  assert.equal(answered.variables.telefono, profile.phone);
  assert.equal(answered.variables.email, profile.email);
  assert.deepEqual(answered.variables.unidades_id, ['264062']);
  assert.equal(app.calls.filter(c => c.path === '/api/reservationGuest').length, 2);
  assert.equal(app.calls.some(c => c.path === '/api/identifyReservation'), false);
});

test('una nueva pregunta durante la elección permite seguir con asistencia sin imponer los contactos', () => {
  const ws = ensureGuestProfileWorkspace(workspace()).workspace, app = simulation(ws);
  const handler = ({ path, body }) => {
    if (path === '/api/reservationGuest') return response({ status: 'collecting_contact', contact_stage: 'choose', datos: {}, respuesta_ia: '¿Qué correo preferís usar?' });
    if (body.phase === 'intent') return response({ intent: body.user_message.includes('pileta') ? 'property_info' : 'other', route: body.user_message.includes('pileta') ? 'property_info' : 'verify_contact' });
    return response({ intent: 'property_info', route: 'property_info', respuesta_ia: body.phase === 'respond' ? 'Las instalaciones del club requieren contratación adicional.' : '' });
  };
  app.submit('Revisemos el contacto'); app.drive(handler); app.submit('Antes decime si la casa tiene pileta');
  const result = app.drive(handler);
  assert.match(result.trace.at(-1).message, /contratación adicional/);
  assert.equal(app.calls.filter(c => c.path === '/api/reservationGuest').length, 1);
  assert.equal(result.variables.session_id, SESSION);
});

test('preserva conexiones personalizadas de identificación y APIs ajenas', () => {
  const original = workspace();
  const identification = original.flows.find(f => f.exampleKey === 'hosts-reservation-identification-v1');
  const register = identification.steps.find(s => s.name === 'Importar y completar contacto del huésped');
  register.conditions.find(c => c.value === 'collecting_contact').nextStepId = identification.steps.find(s => s.name === 'Responder y esperar una nueva consulta').id;
  const result = ensureGuestProfileWorkspace(original);
  assert.equal(result.changed, false); assert.equal(result.workspace, original); assert.ok(result.warnings.length);
  const standalone = ensureGuestProfileWorkspace({ flows: [createHandler0Demo()], genericApis: [] }); assert.equal(standalone.changed, false);
});

test('los receipts impiden reaplicar el contacto cuando se restaura deliberadamente una versión anterior', () => {
  const initial = { flows: [{ ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: 'Osvaldobot' }], genericApis: [] };
  const applied = migrateReservationWorkspace(initial, { now: 100 }).workspace;
  const receipt = applied.studioMigrations[GUEST_PROFILE_WORKSPACE_MIGRATION]; assert.ok(receipt.contactFlowId);
  const identification = applied.flows.find(f => f.id === receipt.identificationFlowId);
  const prior = identification.versions.find(v => v.snapshot.guestAssistanceVersion === 1 && !v.snapshot.guestProfileVersion);
  const restored = restoreFlowVersionAsDraft(identification, prior.number);
  const saved = { ...applied, flows: applied.flows.map(f => f.id === restored.id ? restored : f) };
  const result = migrateReservationWorkspace(saved, { now: 200 }); assert.equal(result.changed, false); assert.equal(result.workspace, saved);
});
