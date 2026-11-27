import assert from "node:assert/strict";
import test from "node:test";
import { createFlow, validateFlow } from "../lib/studio/flow-model.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";
import { prepareHttpRequest } from "../lib/studio/http-api.mjs";
import {
  createReservationIdentificationFlow, ensureReservationIdentificationFlow,
  RESERVATION_IDENTIFICATION_CREDENTIAL_ID, upgradeReservationIdentificationFlow,
} from "../lib/studio/reservation-identification-flow.mjs";

const SESSION_ID = "202745ec-e36e-435b-aeea-e74d75a24a7b";
const http = (body) => ({ status: 200, body });

function harness() {
  const flow = createReservationIdentificationFlow();
  const [receive, entry, identify, reply, continuation, found, error, register, contactReply, ready] = flow.steps;
  const history = {};
  return {
    flow, receive, entry, identify, reply, continuation, found, error, register, contactReply, ready, history,
    run: () => simulateFlow({ flow, sessionId: SESSION_ID, stepInputHistory: history }),
    request: (result) => JSON.parse(prepareHttpRequest(flow.apis[1].request, result.trace.at(-1).inputs).body),
  };
}

test("crea una definición válida y abre la existente sin duplicar ni modificar versiones", () => {
  const first = ensureReservationIdentificationFlow([]);
  assert.deepEqual(validateFlow(first.flow), []);
  assert.equal(first.created, true);
  first.flow.steps[3].message = "Mi respuesta personalizada";
  first.flow.versions = [{ number: 1, snapshot: structuredClone(first.flow) }];
  const before = structuredClone(first.flows);
  const second = ensureReservationIdentificationFlow(first.flows);
  assert.equal(second.created, false);
  assert.equal(second.flows, first.flows);
  assert.equal(second.flow, first.flow);
  assert.deepEqual(second.flows, before);
  assert.equal(first.flow.apis[1].request.authType, "bearer");
  assert.equal(first.flow.apis[1].request.credentialId, RESERVATION_IDENTIFICATION_CREDENTIAL_ID);
  assert.equal(first.flow.apis[1].request.body.includes("Bearer "), false);
});

test("conserva sesión, mensaje actual, respuesta anterior y datos JSON entre turnos", () => {
  const h = harness();
  assert.equal(h.run().trace.at(-1).awaitingInput, "reply");
  h.history[h.receive.id] = ["Hola, soy Mariela"];
  assert.equal(h.run().trace.at(-1).stepId, h.entry.id);
  h.history[h.entry.id] = [http({ session_id: SESSION_ID, idioma: "es" })];
  assert.deepEqual(h.request(h.run()), {
    session_id: SESSION_ID, user_message: "Hola, soy Mariela", respuesta_ia: "", datos: null, historial_usuario: ["Hola, soy Mariela"],
  });
  const previousReply = "Hola, Mariela. ¿A nombre de quién está la reserva y qué día ingresás?";
  const previousData = { guest_name: "Mariela" };
  h.history[h.identify.id] = [http({ status: "collecting", respuesta_ia: previousReply, datos: previousData, reservation: null, requires_channel_code: false })];
  assert.equal(h.run().trace.at(-1).stepId, h.reply.id);
  h.history[h.reply.id] = ["Tengo una reserva, quiero saber si está todo bien. Ingreso el 8 de marzo de 2027"];
  const waiting = h.run();
  assert.equal(waiting.trace.at(-1).stepId, h.continuation.id);
  assert.deepEqual(h.request(waiting), {
    session_id: SESSION_ID,
    user_message: h.history[h.reply.id][0],
    respuesta_ia: previousReply,
    datos: previousData,
    historial_usuario: ["Hola, soy Mariela", h.history[h.reply.id][0]],
  });
  assert.equal(waiting.variables.session_id, SESSION_ID);
  assert.equal(waiting.variables.user_message, h.history[h.reply.id][0]);
  assert.equal(waiting.trace.filter((entry) => entry.stepId === h.entry.id).length, 1);

  const reservation = { id: "urbana_6400", property_id: "urbana", property_name: "Urbana Apartments", room_document_ids: ["unit-a", "unit-b"] };
  h.history[h.continuation.id] = [http({ status: "unique", respuesta_ia: "Encontré tu reserva en Urbana Apartments.", datos: { ...previousData, arrival_date: "2027-03-08" }, reservation, requires_channel_code: false })];
  const completed = h.run();
  assert.equal(completed.status, "awaiting_input");
  assert.equal(completed.trace.at(-1).stepId, h.register.id);
  assert.equal(completed.trace.find((entry) => entry.stepId === h.found.id).message, "Encontré tu reserva en Urbana Apartments.");
  assert.deepEqual(completed.variables.reserva_identificada, reservation);
  assert.equal(completed.variables.requiere_codigo_canal, false);
  h.history[h.register.id] = [http({ status: "unique", respuesta_ia: "Tu reserva quedó registrada con tus datos de contacto.", datos: previousData, guest: { phone: "+5491123456789", email: "mariela@example.test" }, missing_fields: [], reservation })];
  assert.equal(h.run().status, "finished");
  assert.equal(h.run().trace.at(-1).stepId, h.ready.id);
  assert.deepEqual(h.run().variables.reserva_identificada, reservation);
});

test("la ambigüedad pide código y la siguiente respuesta se verifica con el mismo contexto", () => {
  const h = harness();
  h.history[h.receive.id] = ["Soy Jhonatan Perez Arango, ingreso el 8 de marzo de 2027"];
  h.history[h.entry.id] = [http({ session_id: SESSION_ID, idioma: "es" })];
  const data = { guest_name: "Jhonatan Perez Arango", arrival_date: "2027-03-08" };
  const question = "Hay varias reservas que coinciden. ¿Me pasás el código de Booking o Airbnb?";
  h.history[h.identify.id] = [http({ status: "ambiguous", datos: data, respuesta_ia: question, reservation: null, requires_channel_code: true })];
  const ambiguous = h.run();
  assert.equal(ambiguous.trace.at(-1).message, question);
  assert.equal(ambiguous.variables.requiere_codigo_canal, true);
  h.history[h.reply.id] = ["Mi código de Airbnb es HM123456"];
  assert.deepEqual(h.request(h.run()), {
    session_id: SESSION_ID, user_message: "Mi código de Airbnb es HM123456", respuesta_ia: question, datos: data,
    historial_usuario: [h.history[h.receive.id][0], "Mi código de Airbnb es HM123456"],
  });
  h.history[h.continuation.id] = [http({ status: "unique", datos: { ...data, channel: "airbnb", channel_code: "HM123456" }, respuesta_ia: "Encontré la reserva.", reservation: { id: "booking-2" }, requires_channel_code: false })];
  assert.equal(h.run().trace.at(-1).stepId, h.register.id);
  h.history[h.register.id] = [http({ status: "unique", datos: data, respuesta_ia: "Datos registrados.", guest: { phone: "+5491123456789", email: "test@example.test" }, missing_fields: [], reservation: { id: "booking-2" } })];
  assert.equal(h.run().status, "finished");
});

test("sin coincidencias, propiedad desconocida o servicio no disponible espera al huésped sin reintentar HTTP solo", () => {
  for (const status of ["not_found", "property_unknown", "unavailable"]) {
    const h = harness();
    h.history[h.receive.id] = ["Mariela Perez, ingreso el 2027-03-08"];
    h.history[h.entry.id] = [http({ session_id: SESSION_ID, idioma: "es" })];
    h.history[h.identify.id] = [http({ status, datos: { guest_name: "Mariela Perez", arrival_date: "2027-03-08" }, respuesta_ia: "¿Podés revisar los datos?", reservation: null, requires_channel_code: false })];
    const waiting = h.run();
    assert.equal(waiting.status, "awaiting_input");
    assert.equal(waiting.trace.at(-1).stepId, h.reply.id);
    assert.equal(waiting.trace.at(-1).awaitingInput, "reply");
    assert.equal(waiting.variables.requiere_codigo_canal, false);
    assert.equal(waiting.trace.filter((entry) => entry.stepId === h.identify.id).length, 1);
    assert.equal(waiting.trace.some((entry) => entry.stepId === h.continuation.id), false);
  }
});

test("al entrar desde otro flujo procesa el mensaje vigente una sola vez y conserva sesión", () => {
  const destination = createReservationIdentificationFlow();
  const source = createFlow();
  source.steps[0] = { ...source.steps[0], name: "Recibir consulta de reserva", waitForReply: true, defaultNextStepId: `flow:${destination.id}` };
  const message = "Tengo una reserva a nombre de Mariela Perez para el 2027-03-08";
  const history = { [source.steps[0].id]: [message] };
  const run = () => simulateFlow({ flow: source, flows: [destination], sessionId: SESSION_ID, stepInputHistory: history });
  const [receive, entry, identify, reply, continuation] = destination.steps;
  const handoff = run();
  assert.equal(handoff.trace.at(-1).stepId, entry.id);
  assert.equal(handoff.trace.find((step) => step.stepId === receive.id).reusedCurrentMessage, true);
  assert.equal(handoff.variables.user_message, message);
  assert.equal(handoff.variables.session_id, SESSION_ID);
  history[entry.id] = [http({ session_id: SESSION_ID, idioma: "es" })];
  history[identify.id] = [http({ status: "ambiguous", datos: { guest_name: "Mariela Perez", arrival_date: "2027-03-08" }, respuesta_ia: "¿Cuál es el código de Booking o Airbnb?", requires_channel_code: true })];
  assert.equal(run().trace.at(-1).stepId, reply.id);
  assert.equal(run().trace.at(-1).awaitingInput, "reply");
  history[reply.id] = ["Booking 123456"];
  assert.equal(run().trace.at(-1).stepId, continuation.id);
  assert.equal(run().variables.user_message, "Booking 123456");
});

test("un receptor con reuse activado espera al iniciar directamente y las visitas siguientes no reutilizan el mensaje", () => {
  const destination = createFlow();
  destination.steps[0] = { ...destination.steps[0], name: "Recibir", waitForReply: true, useCurrentMessage: true, defaultNextStepId: destination.steps[0].id };
  const source = createFlow();
  source.steps[0] = { ...source.steps[0], name: "Entrada", waitForReply: true, defaultNextStepId: `flow:${destination.id}` };
  assert.equal(simulateFlow({ flow: destination, sessionId: SESSION_ID }).trace.at(-1).awaitingInput, "reply");
  const handoff = simulateFlow({ flow: source, flows: [destination], sessionId: SESSION_ID,
    stepInputHistory: { [source.steps[0].id]: ["Mi consulta"] } });
  assert.equal(handoff.trace.at(-1).stepId, destination.steps[0].id);
  assert.equal(handoff.trace.at(-1).visitIndex, 1);
  assert.equal(handoff.trace.at(-1).awaitingInput, "reply");
  assert.equal(handoff.trace.filter((entry) => entry.reusedCurrentMessage).length, 1);
});

test("actualiza el flujo original de siete pasos sin pisar sus IDs, campos propios ni versiones", () => {
  const original = createReservationIdentificationFlow();
  original.steps = original.steps.slice(0, 7);
  original.steps[5].defaultNextStepId = "";
  original.steps[2].description = "Detalle escrito por el operador";
  original.apis = original.apis.slice(0, 2);
  original.apis[1].request.body = original.apis[1].request.body.replace(',\n  "historial_usuario": {{user_message_history}}', "");
  delete original.reservationIntegrationVersion;
  const before = structuredClone(original);
  const next = upgradeReservationIdentificationFlow(original, { now: 100 });
  assert.notEqual(next, original);
  assert.equal(next.steps.length, 10);
  assert.equal(next.apis.length, 3);
  assert.deepEqual(next.steps.slice(0, 7).map((step) => step.id), original.steps.map((step) => step.id));
  assert.equal(next.steps[2].description, "Detalle escrito por el operador");
  assert.equal(next.versions.length, 1);
  assert.deepEqual(next.versions[0].snapshot.steps, before.steps);
  assert.deepEqual(original, before);
  assert.equal(upgradeReservationIdentificationFlow(next), next);
  assert.deepEqual(validateFlow(next), []);
});

test("después de importar actualiza la reserva visible aunque todavía espere teléfono o correo", () => {
  const h = harness();
  const pending = { id: "urbana_64", property_id: "urbana", property_name: "Urbana Apartments", arrival_date: "2027-03-08", room_document_ids: [], requires_import: true };
  const imported = { ...pending, room_document_ids: ["urbana_JP-0064_401"], requires_import: false, registration_revision: 1 };
  const datos = { guest_name: "Jhonatan Perez", arrival_date: "2027-03-08" };
  h.history[h.receive.id] = ["Tengo una reserva, Jhonatan Perez, ingreso el 2027-03-08"];
  h.history[h.entry.id] = [http({ session_id: SESSION_ID, idioma: "es" })];
  h.history[h.identify.id] = [http({ status: "unique", datos, respuesta_ia: "Encontré la reserva.", reservation: pending })];
  assert.deepEqual(h.run().variables.reserva_identificada, pending);
  h.history[h.register.id] = [http({ status: "collecting_contact", datos, respuesta_ia: "¿Cuál es tu teléfono?", guest: {}, missing_fields: ["phone"], reservation: imported })];
  const waiting = h.run();
  assert.equal(waiting.trace.at(-1).stepId, h.contactReply.id);
  assert.deepEqual(waiting.variables.reserva_identificada, imported);
  assert.equal(waiting.variables.session_id, SESSION_ID);
});
