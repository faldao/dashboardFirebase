import assert from "node:assert/strict";
import test from "node:test";
import { createHandler0Demo } from "../lib/studio/handler0-demo.mjs";
import { createFlow, createStep, validateFlow } from "../lib/studio/flow-model.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";
import { getFlowHttpApi, resolveHttpStepInputs, validateHttpObjectVariables } from "../lib/studio/flow-http.mjs";
import { prepareHttpRequest } from "../lib/studio/http-api.mjs";
import { publishFlowVersion } from "../lib/studio/flow-versions.mjs";
import { createReservationIdentificationFlow } from "../lib/studio/reservation-identification-flow.mjs";
import { configureOsvaldobotReservationHandoff, OSVALDOBOT_FLOW_ID, RESERVATION_HANDOFF_OBJECT_VARIABLES } from "../lib/studio/osvaldobot-reservations.mjs";

const SESSION = "9584439e-1211-4db3-8df1-c42672d77cee";
const http = (body) => ({ status: 200, body });
const osvaldo = () => ({ ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: "Osvaldobot" });

test("conecta solo Osvaldobot por su ID, conserva otras intenciones y guarda el borrador previo sin activar versiones", () => {
  const source = osvaldo();
  const terminal = { ...createStep(), name: "Nueva reserva", message: "Vamos a buscar disponibilidad." };
  source.steps.push(terminal);
  source.steps[2].conditions.push({ id: "new-booking-condition", variable: "intencion", operator: "equals", value: "nueva_reserva", nextStepId: terminal.id });
  const published = publishFlowVersion(source, { now: 100 });
  const before = structuredClone(published);
  const unrelated = createFlow();
  unrelated.name = "Osvaldobot";
  const result = configureOsvaldobotReservationHandoff([published, unrelated], { now: 200 });
  assert.equal(result.changed, true);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.flows.find((flow) => flow.id === unrelated.id), unrelated);
  const connected = result.flows.find((flow) => flow.id === source.id);
  const target = result.flows.find((flow) => flow.id === result.targetFlowId);
  assert.equal(connected.productionVersion, 1);
  assert.equal(connected.versions.length, 1, "el borrador ya estaba archivado");
  assert.deepEqual(connected.versions[0], before.versions[0]);
  assert.deepEqual(published, before, "la función no modifica el objeto original");
  assert.equal(connected.steps[2].conditions[0].value, "consulta_reserva_existente");
  assert.equal(connected.steps[2].conditions[0].nextStepId, `flow:${target.id}`);
  assert.equal(connected.steps[2].conditions.find((condition) => condition.id === "new-booking-condition").nextStepId, terminal.id);
  assert.deepEqual(validateFlow(connected, result.flows), []);
  assert.deepEqual(validateFlow(target, result.flows), []);
  const repeat = configureOsvaldobotReservationHandoff(result.flows, { now: 300 });
  assert.equal(repeat.changed, false);
  assert.equal(repeat.flows, result.flows);
});

test("el traspaso conserva saludo, intención, fecha y contacto sin reinicializar entryPoint", () => {
  const sourceBefore = osvaldo();
  const result = configureOsvaldobotReservationHandoff([sourceBefore], { now: 100 });
  const source = result.flows.find((flow) => flow.id === sourceBefore.id);
  const target = result.flows.find((flow) => flow.id === result.targetFlowId);
  const [receive, entry, firstHandler, reply, nextHandler] = source.steps;
  const [targetReceive, targetEntry, _identify, targetReply, identifyAgain, found, _error, register, contactReply, ready] = target.steps;
  const handoff = target.steps.find((step) => step.name === "Buscar con el contexto de Osvaldobot");
  const history = {
    [receive.id]: ["Hola, soy Osvaldo"],
    [entry.id]: [http({ session_id: SESSION, idioma: "es" })],
    [firstHandler.id]: [http({ intencion: "ninguna", respuesta_ia: "Hola, Osvaldo. ¿En qué puedo ayudarte?" })],
    [reply.id]: ["Tengo una reserva"],
    [nextHandler.id]: [http({ intencion: "consulta_reserva_existente", respuesta_ia: "Voy a ayudarte a encontrar la reserva." })],
  };
  const run = () => simulateFlow({ flow: source, flows: result.flows, sessionId: SESSION, stepInputHistory: history });
  const body = (trace) => JSON.parse(prepareHttpRequest(getFlowHttpApi(target, trace.operation === "" ? "" : target.steps.find((step) => step.id === trace.stepId).operation).request, trace.inputs).body);
  let waiting = run();
  assert.equal(waiting.trace.at(-1).stepId, handoff.id);
  assert.equal(waiting.trace.some((step) => step.stepId === targetEntry.id), false);
  assert.equal(waiting.trace.find((step) => step.stepId === targetReceive.id).reusedCurrentMessage, true);
  assert.deepEqual(body(waiting.trace.at(-1)), {
    session_id: SESSION, user_message: "Tengo una reserva", respuesta_ia: "Hola, Osvaldo. ¿En qué puedo ayudarte?", datos: null,
    historial_usuario: ["Hola, soy Osvaldo", "Tengo una reserva"],
  });
  history[handoff.id] = [http({ status: "collecting", respuesta_ia: "¿Cuál es la fecha de ingreso, con año?", datos: { guest_name: "Osvaldo" }, requires_channel_code: false })];
  assert.equal(run().trace.at(-1).stepId, targetReply.id);
  history[targetReply.id] = ["Ingreso el 2027-03-08"];
  waiting = run();
  assert.equal(waiting.trace.at(-1).stepId, identifyAgain.id);
  assert.deepEqual(body(waiting.trace.at(-1)).datos, { guest_name: "Osvaldo" });
  assert.equal(body(waiting.trace.at(-1)).respuesta_ia, "¿Cuál es la fecha de ingreso, con año?");
  const reservation = { id: "urbana_64", property_id: "urbana", property_name: "Urbana Apartments", arrival_date: "2027-03-08", room_document_ids: ["reservation-room"] };
  const datos = { guest_name: "Osvaldo", arrival_date: "2027-03-08" };
  history[identifyAgain.id] = [http({ status: "unique", respuesta_ia: "Encontré tu reserva en Urbana Apartments.", datos, reservation, requires_channel_code: false })];
  waiting = run();
  assert.equal(waiting.trace.at(-1).stepId, register.id);
  assert.equal(waiting.trace.find((step) => step.stepId === found.id).message, "Encontré tu reserva en Urbana Apartments.");
  history[register.id] = [http({ status: "collecting_contact", respuesta_ia: "¿Me pasás tu teléfono internacional y correo?", datos, guest: {}, missing_fields: ["phone", "email"], reservation })];
  assert.equal(run().trace.at(-1).stepId, contactReply.id);
  const contactMessage = "Mi teléfono es +5491123456789 y mi correo osvaldo@example.test";
  history[contactReply.id] = [contactMessage];
  waiting = run();
  assert.equal(waiting.trace.at(-1).stepId, register.id);
  assert.equal(waiting.trace.at(-1).visitIndex, 1);
  assert.deepEqual(body(waiting.trace.at(-1)), {
    session_id: SESSION, user_message: contactMessage, respuesta_ia: "¿Me pasás tu teléfono internacional y correo?", datos,
  });
  history[register.id].push(http({ status: "unique", respuesta_ia: "La reserva quedó registrada con tus datos de contacto.", datos: { ...datos, phone: "+5491123456789", email: "osvaldo@example.test" }, guest: { phone: "+5491123456789", email: "osvaldo@example.test" }, missing_fields: [], reservation }));
  const complete = run();
  assert.equal(complete.status, "finished");
  assert.equal(complete.trace.at(-1).stepId, ready.id);
  assert.equal(complete.variables.session_id, SESSION);
  assert.equal(complete.variables.user_message, contactMessage);
  assert.deepEqual(complete.variables.user_message_history, ["Hola, soy Osvaldo", "Tengo una reserva", "Ingreso el 2027-03-08", contactMessage]);
  assert.deepEqual(complete.variables.reserva_identificada, reservation);
  assert.equal(complete.trace.filter((step) => step.stepId === entry.id).length, 1);
  assert.equal(complete.trace.some((step) => step.stepId === targetEntry.id), false);
});

test("una intención derivada sin respuesta conversacional muestra solo la respuesta del flujo de búsqueda", () => {
  const original = osvaldo();
  const connected = configureOsvaldobotReservationHandoff([original]);
  const source = connected.flows.find((flow) => flow.id === original.id);
  const target = connected.flows.find((flow) => flow.id === connected.targetFlowId);
  const [receive, entry, firstHandler, reply, nextHandler] = source.steps;
  const handoff = target.steps.find((step) => step.name === "Buscar con el contexto de Osvaldobot");
  const question = "¿A nombre de quién está la reserva y cuál es la fecha de ingreso, con año?";
  const result = simulateFlow({ flow: source, flows: connected.flows, sessionId: SESSION, stepInputHistory: {
    [receive.id]: ["Hola"],
    [entry.id]: [http({ session_id: SESSION, idioma: "es" })],
    [firstHandler.id]: [http({ intencion: "ninguna", respuesta_ia: "Hola, ¿en qué puedo ayudarte?" })],
    [reply.id]: ["Tengo una reserva"],
    [nextHandler.id]: [http({ intencion: "consulta_reserva_existente", respuesta_ia: "" })],
    [handoff.id]: [http({ status: "collecting", respuesta_ia: question, datos: {}, requires_channel_code: false })],
  } });
  assert.equal(result.status, "awaiting_input");
  assert.equal(result.trace.at(-1).flowId, target.id);
  assert.equal(result.trace.at(-1).message, question);
  assert.deepEqual(result.trace.filter((step) => step.message).map((step) => step.message), ["Hola, ¿en qué puedo ayudarte?", question]);
  assert.equal(result.variables.session_id, SESSION);
  assert.equal(result.variables.user_message, "Tengo una reserva");
  assert.deepEqual(result.variables.user_message_history, ["Hola", "Tengo una reserva"]);
  assert.equal(result.variables.respuesta_handler0, "");
  assert.equal(result.variables.respuesta_reservas, question);
  assert.equal(result.trace.filter((step) => step.stepId === entry.id).length, 1);
  assert.equal(result.trace.some((step) => step.stepId === target.steps[1].id), false);
});

test("si el huésped corrige la identidad durante contacto vuelve a identificar antes de registrar", () => {
  const flow = createReservationIdentificationFlow();
  const [receive, entry, identify, _reply, continuation, _found, _error, register] = flow.steps;
  const history = {
    [receive.id]: ["Mariela Perez, ingreso el 2027-03-08"],
    [entry.id]: [http({ session_id: SESSION, idioma: "es" })],
    [identify.id]: [http({ status: "unique", respuesta_ia: "Reserva encontrada.", datos: { guest_name: "Mariela Perez", arrival_date: "2027-03-08" }, reservation: { id: "old" } })],
    [register.id]: [http({ status: "collecting", requires_identification: true, respuesta_ia: "Revisemos esa fecha.", datos: { guest_name: "Mariela Perez", arrival_date: "2027-03-09" } })],
  };
  const result = simulateFlow({ flow, sessionId: SESSION, stepInputHistory: history });
  assert.equal(result.trace.at(-1).stepId, continuation.id);
  assert.deepEqual(result.trace.at(-1).inputs.datos_previos, { guest_name: "Mariela Perez", arrival_date: "2027-03-09" });
});

test("un nombre coincidente, un endpoint desconocido o un destino personalizado no causan cambios", () => {
  const sameName = createHandler0Demo(); sameName.name = "Osvaldobot";
  assert.equal(configureOsvaldobotReservationHandoff([sameName]).changed, false);
  const unknown = osvaldo(); unknown.apis[1].request.url = "https://other.example.test/api/chatExtractWithRespuestaIAHandler0";
  const before = structuredClone(unknown);
  const rejected = configureOsvaldobotReservationHandoff([unknown]);
  assert.equal(rejected.changed, false);
  assert.deepEqual(unknown, before);
  const target = createFlow(); target.exampleKey = "hosts-reservation-identification-v1";
  assert.equal(configureOsvaldobotReservationHandoff([osvaldo(), target]).changed, false);
});

test("una API genérica genera una variante exclusiva y conserva las APIs y versiones ajenas", () => {
  const source = osvaldo();
  const generic = { ...source.apis[1], scope: "generic" };
  source.apis = source.apis.slice(0, 1);
  const original = structuredClone(generic);
  const result = configureOsvaldobotReservationHandoff([source], { genericApis: [generic] });
  assert.equal(result.changed, true);
  assert.deepEqual(generic, original);
  const patched = result.flows.find((flow) => flow.id === source.id);
  assert.notEqual(patched.steps[2].operation, generic.id);
  assert.equal(patched.steps[2].operation, patched.steps[4].operation);
  assert.equal(patched.apis.find((api) => api.id === patched.steps[2].operation).scope, "exclusive");
  assert.equal(patched.versions.length, 1);
  assert.equal(patched.productionVersion, null);
});

test("conserva mapeos HTTP heredados compatibles y rechaza un nombre de salida ocupado por otro dato", () => {
  const source = osvaldo();
  source.steps[2].outputs = [{ id: "legacy-reply", name: "respuesta_handler0", value: "respuesta.respuesta_ia" }];
  assert.equal(configureOsvaldobotReservationHandoff([source]).changed, true);
  source.steps[2].outputs[0].value = "otro_dato";
  const incompatible = configureOsvaldobotReservationHandoff([source]);
  assert.equal(incompatible.changed, false);
  assert.equal(incompatible.flows[0], source);
});

test("el historial es solo del huésped, está acotado y no lo pueden reemplazar APIs ni variables de paso", () => {
  const flow = createFlow();
  const receive = flow.steps[0];
  receive.waitForReply = true;
  receive.message = "Mensaje del asistente que no debe guardarse.";
  receive.defaultNextStepId = receive.id;
  receive.outputs = [{ id: "overwrite-history", name: "user_message_history", value: "reply" }];
  flow.variables = [{ id: "shadow-history", name: "user_message_history", scope: "step", stepId: receive.id }];
  const messages = Array.from({ length: 30 }, (_, index) => `Mensaje ${index}: ${"x".repeat(990)}`);
  const result = simulateFlow({ flow, sessionId: SESSION, stepInputHistory: { [receive.id]: messages } });
  assert.equal(result.status, "awaiting_input");
  assert.ok(result.variables.user_message_history.length <= 20);
  assert.ok(new TextEncoder().encode(JSON.stringify(result.variables.user_message_history)).byteLength <= 16384);
  assert.equal(result.variables.user_message_history.at(-1), messages.at(-1));
  assert.equal(result.variables.user_message_history.some((message) => message.includes("asistente")), false);
  assert.equal(result.trace[0].ignoredUserMessageHistoryOutput, true);
});

test("el objeto de transferencia prioriza los datos actuales y completa campos desde variables sin enviar otros contenidos", () => {
  const flow = createReservationIdentificationFlow();
  const api = flow.apis[1];
  const step = { ...flow.steps[2], httpInputs: [{ name: "datos_previos", objectVariables: RESERVATION_HANDOFF_OBJECT_VARIABLES }] };
  const variables = {
    datos_reserva: { nombre_titular: "Mariela Perez", arrival_date: "2027-03-08", secret: "never-transfer", reservation: { id: "not-a-guest-field" } },
    datos_huesped: { guest_name: "Dato anterior", telefono: "+5491123456789", api_key: "never-transfer" },
    nombre_titular: "Nombre escalar anterior", fecha_ingreso: "2028-01-01", email: "mariela@example.test", propiedad_id: "urbana",
  };
  const actual = resolveHttpStepInputs(step, api, (name) => variables[name]);
  assert.deepEqual(actual.datos_previos, {
    guest_name: "Mariela Perez", arrival_date: "2027-03-08", property: "urbana", phone: "+5491123456789", email: "mariela@example.test",
  });
  assert.equal(JSON.stringify(actual.datos_previos).includes("never-transfer"), false);
  assert.equal(resolveHttpStepInputs(step, api, () => undefined).datos_previos, null);
  assert.deepEqual(validateHttpObjectVariables(RESERVATION_HANDOFF_OBJECT_VARIABLES), []);
  for (const invalid of [
    { sources: ["__proto__"], fields: { guest_name: ["nombre"] } },
    { sources: [], fields: JSON.parse('{"__proto__":["nombre"]}') },
    { sources: ["datos_reserva"], fields: { guest_name: ["constructor.secret"] } },
  ]) assert.ok(validateHttpObjectVariables(invalid).length > 0);
});

test("una API no puede reemplazar el historial del huésped ni sus propiedades", () => {
  const flow = createHandler0Demo();
  flow.apis[1].outputs.push({ id: "history-overwrite", source: "body", path: "$.history", name: "user_message_history", type: "json", missing: "null" });
  flow.apis[1].outputs.push({ id: "history-property-overwrite", source: "body", path: "$.name", name: "user_message_history.injected", type: "text", missing: "null" });
  const [receive, entry, handler] = flow.steps;
  const result = simulateFlow({ flow, sessionId: SESSION, stepInputHistory: {
    [receive.id]: ["Hola, soy Mariela"],
    [entry.id]: [http({ session_id: SESSION, idioma: "es" })],
    [handler.id]: [http({ intencion: "ninguna", respuesta_ia: "Hola.", history: ["Texto ajeno"], name: "Inyección" })],
  } });
  assert.deepEqual(result.variables.user_message_history, ["Hola, soy Mariela"]);
  assert.equal(result.trace.find((step) => step.stepId === handler.id).ignoredUserMessageHistoryOutput, true);
});
