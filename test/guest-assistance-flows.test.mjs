import assert from "node:assert/strict";
import test from "node:test";
import { ensureGuestAssistanceWorkspace, GUEST_ASSISTANCE_HUB_KEY, GUEST_ASSISTANCE_DOMAINS } from "../lib/studio/guest-assistance-flows.mjs";
import { createHandler0Demo } from "../lib/studio/handler0-demo.mjs";
import { configureOsvaldobotReservationHandoff, OSVALDOBOT_FLOW_ID } from "../lib/studio/osvaldobot-reservations.mjs";
import { validateFlow } from "../lib/studio/flow-model.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";
import { getFlowHttpApi } from "../lib/studio/flow-http.mjs";
import { prepareHttpRequest } from "../lib/studio/http-api.mjs";

const SESSION = "574f9dd7-5413-4b1e-89d3-11d953c8a859";
const standard = (overrides = {}) => ({ session_id: SESSION, intent: "property_info", route: "property_info", status: "ok",
  requires_reservation: false, reservation_verified: false, requires_action: false, data: {}, facts: {}, respuesta_ia: "",
  request: null, prompt_id: "TEST_PROMPT", component: "test", reservation: null, ...overrides });

function simulation(workspace) {
  const flow = workspace.flows.find((entry) => entry.exampleKey === GUEST_ASSISTANCE_HUB_KEY);
  const history = {};
  const calls = [];
  const run = () => simulateFlow({ flow, flows: workspace.flows, genericApis: workspace.genericApis, sessionId: SESSION, stepInputHistory: history });
  const fixture = (entry, value) => {
    const key = `${entry.flowId}:${entry.stepId}`;
    history[key] ||= [];
    history[key][entry.visitIndex] = value;
  };
  return {
    run, calls, history,
    submit(message) { const pending = run().trace.at(-1); assert.equal(pending.awaitingInput, "reply"); fixture(pending, message); },
    drive(handler) {
      for (let index = 0; index < 100; index++) {
        const result = run();
        const pending = result.trace.at(-1);
        if (pending.awaitingInput !== "http") return result;
        const current = workspace.flows.find((entry) => entry.id === pending.flowId);
        const step = current.steps.find((entry) => entry.id === pending.stepId);
        const api = getFlowHttpApi(current, step.operation, workspace.genericApis);
        const request = prepareHttpRequest(api.request, pending.inputs);
        const body = JSON.parse(request.body);
        calls.push({ path: new URL(request.url).pathname, body, stepId: step.id, flowId: current.id });
        fixture(pending, { status: 200, body: handler(calls.at(-1)) });
      }
      assert.fail("Unexpected automatic loop");
    },
  };
}

test("si falla el detector no continúa con una ruta vieja ni ejecuta consultas o solicitudes", () => {
  const workspace = ensureGuestAssistanceWorkspace({ flows: [], genericApis: [] }).workspace;
  const app = simulation(workspace);
  app.submit("Quiero cancelar mi reserva");
  const result = app.drive(() => standard({ intent: "cancel_request", route: "cancel_request", status: "unavailable", requires_action: true }));
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].body.phase, "intent");
  assert.equal(result.status, "awaiting_input");
  assert.match(result.trace.at(-1).message, /No pude completar/u);
});

test("instala nueve procesos reales con fases separadas, conserva versiones y no duplica la familia", () => {
  const source = { ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: "Osvaldobot" };
  const initial = configureOsvaldobotReservationHandoff([source], { now: 100 });
  const before = structuredClone(initial.flows);
  const result = ensureGuestAssistanceWorkspace({ flows: initial.flows, genericApis: [], customMetadata: { retained: true } }, { now: 200 });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.workspace.flows.filter((flow) => flow.guestAssistanceDomain).length, 9);
  assert.equal(result.workspace.genericApis.length, 7);
  for (const flow of result.workspace.flows) assert.deepEqual(validateFlow(flow, result.workspace.flows, result.workspace.genericApis), [], flow.name);
  for (const [domain, name] of GUEST_ASSISTANCE_DOMAINS) {
    const flow = result.workspace.flows.find((entry) => entry.guestAssistanceDomain === domain);
    assert.equal(flow.name, name);
    if (domain !== "other") assert.equal(flow.steps.find((step) => step.id === flow.startStepId).type, "api");
    assert.equal(flow.prompts.find((prompt) => prompt.id === "GUEST_ASSISTANCE_INTENT").scope, "generic");
  }
  const osvaldo = result.workspace.flows.find((flow) => flow.id === source.id);
  assert.equal(osvaldo.steps[2].conditions.find((condition) => condition.value === "consulta_reserva_existente").nextStepId, `flow:${result.hubFlowId}`);
  assert.equal(osvaldo.steps[2].conditions.find((condition) => condition.value === "otra_consulta").nextStepId, `flow:${result.hubFlowId}`);
  assert.deepEqual(initial.flows, before);
  assert.deepEqual(osvaldo.versions[0], before.find((flow) => flow.id === source.id).versions[0]);
  const repeated = ensureGuestAssistanceWorkspace(result.workspace, { now: 300 });
  assert.equal(repeated.changed, false);
  assert.equal(repeated.workspace, result.workspace);
});

test("preserva un destino propio de otra_consulta y avisa sin sobrescribirlo", () => {
  const source = { ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: "Osvaldobot" };
  source.steps[2].conditions.push({ id: "custom-other", variable: "intencion", operator: "equals", value: "otra_consulta", nextStepId: source.steps[3].id });
  const previous = configureOsvaldobotReservationHandoff([source]);
  const result = ensureGuestAssistanceWorkspace({ flows: previous.flows, genericApis: [] });
  const patched = result.workspace.flows.find((flow) => flow.id === source.id);
  const own = patched.steps[2].conditions.find((condition) => condition.id === "custom-other");
  assert.equal(own.nextStepId, source.steps[3].id);
  assert.ok(result.warnings.some((warning) => warning.includes("otra_consulta")));
});

test("identifica, redacta la pregunta con IA, importa y reanuda check-in sin bloquear por contacto faltante", () => {
  const workspace = ensureGuestAssistanceWorkspace({ flows: [], genericApis: [] }).workspace;
  const sim = simulation(workspace);
  assert.equal(sim.run().trace.at(-1).awaitingInput, "reply");
  assert.equal(sim.calls.length, 0);
  sim.submit("Quiero saber cómo hacer el check-in de mi reserva");
  let identifyCalls = 0;
  const data = { guest_name: "Jhonatan Perez", arrival_date: "2027-03-08" };
  const pendingReservation = { id: "urbana_64", property_id: "urbana", property_name: "Urbana Apartments", arrival_date: "2027-03-08", room_document_ids: [], requires_import: true };
  const importedReservation = { ...pendingReservation, room_document_ids: ["urbana_JP-0064_401"], requires_import: false };
  const handler = ({ path, body }) => {
    assert.equal(body.session_id, SESSION);
    if (path === "/api/identifyReservation") return ++identifyCalls === 1
      ? { session_id: SESSION, status: "collecting", respuesta_ia: "PREGUNTA ESTÁTICA NO VISIBLE", datos: {}, reservation: null }
      : { session_id: SESSION, status: "unique", respuesta_ia: "CONFIRMACIÓN ESTÁTICA NO VISIBLE", datos: data, reservation: pendingReservation };
    if (path === "/api/reservationGuest") return { session_id: SESSION, status: "collecting_contact", respuesta_ia: "PEDIR TELÉFONO NO DEBE BLOQUEAR", datos: data,
      guest: {}, missing_fields: ["phone", "email"], reservation: importedReservation };
    if (body.phase === "intent") return standard({ intent: "checkin", route: "identify_reservation", requires_reservation: true });
    if (body.phase === "render_identification") return standard({ status: identifyCalls === 1 ? "collecting" : "unique", route: "identify_reservation",
      respuesta_ia: identifyCalls === 1 ? "¿A nombre de quién está tu reserva y qué día ingresás?" : "Encontré tu reserva en Urbana Apartments.", reservation: identifyCalls > 1 ? pendingReservation : null });
    if (body.phase === "resume") return standard({ intent: "checkin", route: "checkin", reservation_verified: true });
    if (body.phase === "respond") return standard({ intent: "checkin", route: "checkin", status: "answered", respuesta_ia: "Tu ingreso está previsto a partir de las 15:00.", reservation_verified: true });
    return standard({ intent: "checkin", route: "checkin", reservation_verified: true, data: {}, facts: { checkin_time: "15:00" } });
  };
  let waiting = sim.drive(handler);
  assert.equal(waiting.trace.at(-1).message, "¿A nombre de quién está tu reserva y qué día ingresás?");
  sim.submit("Jhonatan Perez, ingreso el 8 de marzo de 2027");
  waiting = sim.drive(handler);
  assert.equal(waiting.trace.at(-1).message, "Tu ingreso está previsto a partir de las 15:00.");
  assert.equal(waiting.variables.session_id, SESSION);
  assert.deepEqual(waiting.variables.reserva_identificada, importedReservation);
  assert.deepEqual(waiting.variables.datos_contacto_faltantes, ["phone", "email"]);
  assert.equal(sim.calls.filter((call) => call.body.phase === "intent").length, 2, "el detector permite cambiar de consulta sin perder la intención pendiente");
  assert.equal(sim.calls.some((call) => call.path === "/api/entryPoint"), false);
  assert.equal(waiting.trace.some((step) => step.message?.includes("ESTÁTICA") || step.message?.includes("NO DEBE BLOQUEAR")), false);
  assert.equal(sim.calls.find((call) => call.body.phase === "resume").body.user_message, "Jhonatan Perez, ingreso el 8 de marzo de 2027");
});

test("cambia de propiedad a cancelación y vuelve a la misma tarea para confirmar sin perder reserva ni respuesta previa", () => {
  const workspace = ensureGuestAssistanceWorkspace({ flows: [], genericApis: [] }).workspace;
  const sim = simulation(workspace);
  sim.submit("¿Qué servicios tiene la propiedad?");
  let route = "property_info";
  let actions = 0;
  const handler = ({ body }) => {
    if (body.phase === "intent") {
      if (body.user_message.includes("cancelar")) route = "cancel_request";
      return standard({ intent: route, route, reservation_verified: true });
    }
    if (body.phase === "context") return standard({ intent: route, route, reservation_verified: true, requires_action: route === "cancel_request" });
    if (body.phase === "action") return standard({ intent: route, route, status: ++actions === 1 ? "awaiting_confirmation" : "pending_operator",
      request: actions > 1 ? { id: "request-1", status: "pending_operator" } : null, reservation_verified: true });
    if (body.phase === "respond") return standard({ intent: route, route, status: route === "property_info" ? "answered" : actions === 1 ? "awaiting_confirmation" : "pending_operator",
      respuesta_ia: route === "property_info" ? "La propiedad tiene Wi-Fi." : actions === 1 ? "¿Confirmás que registre la solicitud de cancelación?" : "Registré tu solicitud para el operador.",
      request: actions > 1 ? { id: "request-1" } : null, reservation_verified: true });
    return standard({ intent: route, route, reservation_verified: true });
  };
  assert.equal(sim.drive(handler).trace.at(-1).message, "La propiedad tiene Wi-Fi.");
  sim.submit("Quiero cancelar mi reserva");
  let waiting = sim.drive(handler);
  assert.equal(waiting.trace.at(-1).message, "¿Confirmás que registre la solicitud de cancelación?");
  const cancelFlow = workspace.flows.find((flow) => flow.guestAssistanceDomain === "cancel_request");
  assert.equal(waiting.trace.at(-1).flowId, cancelFlow.id);
  sim.submit("Sí, confirmo");
  waiting = sim.drive(handler);
  assert.equal(waiting.trace.at(-1).message, "Registré tu solicitud para el operador.");
  assert.equal(actions, 2);
  assert.equal(waiting.variables.session_id, SESSION);
  const intentCall = sim.calls.find((call) => call.body.phase === "intent" && call.body.user_message === "Sí, confirmo");
  assert.equal(intentCall.body.respuesta_previa, "¿Confirmás que registre la solicitud de cancelación?");
  assert.equal(waiting.variables.solicitud_asistencia.id, "request-1");
});

test("cuarenta consultas conservan sesión y avanzan sin reingresar al receptor del hub", () => {
  const workspace = ensureGuestAssistanceWorkspace({ flows: [], genericApis: [] }).workspace;
  const sim = simulation(workspace);
  const handler = ({ body }) => standard({ route: "property_info", status: body.phase === "respond" ? "answered" : "ok",
    respuesta_ia: body.phase === "respond" ? `Respuesta a ${body.user_message}` : "" });
  for (let turn = 1; turn <= 40; turn++) {
    sim.submit(`Consulta ${turn}`);
    const result = sim.drive(handler);
    assert.equal(result.status, "awaiting_input", `turno ${turn}`);
    assert.equal(result.variables.session_id, SESSION);
    assert.equal(result.trace.at(-1).message, `Respuesta a Consulta ${turn}`);
  }
  const result = sim.run();
  assert.ok(result.trace.length > 200);
  const hub = workspace.flows.find((flow) => flow.exampleKey === GUEST_ASSISTANCE_HUB_KEY);
  assert.equal(result.trace.filter((step) => step.flowId === hub.id && step.stepId === hub.startStepId).length, 1);
  assert.equal(result.variables.user_message_history.length, 20);
});

test("permite pedir atención humana mientras solicita datos de identidad sin volver a buscar la reserva", () => {
  const workspace = ensureGuestAssistanceWorkspace({ flows: [], genericApis: [] }).workspace;
  const sim = simulation(workspace);
  sim.submit("Necesito hacer el check-in");
  let identificationCalls = 0;
  const handler = ({ path, body }) => {
    if (path === "/api/identifyReservation") {
      identificationCalls++;
      return { session_id: SESSION, status: "collecting", datos: {}, respuesta_ia: "Pregunta de datos" };
    }
    if (body.phase === "intent") return standard({ intent: body.user_message.includes("persona") ? "human_support" : "checkin",
      route: body.user_message.includes("persona") ? "human_support" : "identify_reservation" });
    if (body.phase === "render_identification") return standard({ route: "identify_reservation", respuesta_ia: "¿A nombre de quién está la reserva?", status: "collecting" });
    if (body.phase === "respond") return standard({ route: "human_support", intent: "human_support", status: "answered", respuesta_ia: "Puedo ayudarte a contactar al equipo." });
    return standard({ intent: "human_support", route: "human_support" });
  };
  assert.equal(sim.drive(handler).trace.at(-1).message, "¿A nombre de quién está la reserva?");
  sim.submit("Prefiero hablar con una persona");
  const result = sim.drive(handler);
  const support = workspace.flows.find((flow) => flow.guestAssistanceDomain === "human_support");
  assert.equal(result.trace.at(-1).flowId, support.id);
  assert.equal(result.trace.at(-1).message, "Puedo ayudarte a contactar al equipo.");
  assert.equal(identificationCalls, 1);
  assert.equal(result.variables.session_id, SESSION);
});

test("una recepción personalizada no se elimina ni se conecta automáticamente", () => {
  const source = { ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: "Osvaldobot" };
  const previous = configureOsvaldobotReservationHandoff([source]);
  const identification = previous.flows.find((flow) => flow.id === previous.targetFlowId);
  identification.steps[0].message = "Mi mensaje propio antes de identificar";
  const before = structuredClone(previous.flows);
  const result = ensureGuestAssistanceWorkspace({ flows: previous.flows, genericApis: [] });
  assert.ok(result.warnings.some((warning) => warning.includes("personalizada")));
  assert.equal(result.workspace.flows.find((flow) => flow.id === identification.id), identification);
  assert.deepEqual(previous.flows, before);
  assert.equal(result.workspace.flows.find((flow) => flow.id === source.id).steps[2].conditions[0].nextStepId, `flow:${identification.id}`);
});

// Keep the two visible nodes: identification reports a result; the resumed
// assistance task owns the one next question. Do not deduplicate chat messages.
function runIdentificationQuestionHandoff({ domain = "other", confirmation }) {
  const workspace = ensureGuestAssistanceWorkspace({ flows: [], genericApis: [] }).workspace;
  const sim = simulation(workspace);
  const initialMessage = domain === "checkin"
    ? "Quiero hacer el check-in de mi reserva a nombre de Ale Ludueña para el 26"
    : "Tengo una reserva a nombre de Ale Ludueña para el 26";
  const proposal = "¿Te referís al jueves, 26 de noviembre de 2026? Confirmame si esa es la fecha de ingreso.";
  const followUp = domain === "checkin"
    ? "El ingreso comienza a las 15:00. ¿A qué hora pensás llegar?"
    : "¿Qué detalle querés revisar de tu reserva?";
  const data = { guest_name: "Ale Ludueña", arrival_date: "2026-11-26" };
  const pendingReservation = { id: "fixture_26", property_id: "fixture-property", property_name: "Alojamiento de prueba",
    wubook_reservation_id: "123456", arrival_date: "2026-11-26", room_document_ids: [], requires_import: true };
  const importedReservation = { ...pendingReservation, room_document_ids: ["fixture_26_109"], requires_import: false };
  let identificationCalls = 0;
  const handler = ({ path, body }) => {
    assert.equal(body.session_id, SESSION);
    if (path === "/api/identifyReservation") {
      identificationCalls++;
      return identificationCalls === 1
        ? { session_id: SESSION, status: "collecting", respuesta_ia: proposal, datos: { guest_name: data.guest_name },
          arrival_date_proposal: { date: data.arrival_date }, reservation: null }
        : { session_id: SESSION, status: "unique", respuesta_ia: "RESULTADO INTERNO NO VISIBLE", datos: data, reservation: pendingReservation };
    }
    if (path === "/api/reservationGuest") return { session_id: SESSION, status: "collecting_contact", datos: data,
      guest: {}, missing_fields: ["phone"], respuesta_ia: "CONTACTO INTERNO NO VISIBLE", reservation: importedReservation };
    if (body.phase === "intent") return standard({ intent: domain, route: "identify_reservation", requires_reservation: true });
    if (body.phase === "render_identification") return standard({ intent: domain, route: "identify_reservation",
      status: identificationCalls === 1 ? "collecting" : "unique", respuesta_ia: identificationCalls === 1 ? proposal : confirmation,
      reservation: identificationCalls === 1 ? null : pendingReservation });
    if (body.phase === "resume") return standard({ intent: domain, route: domain, reservation_verified: true });
    if (body.phase === "respond") return standard({ intent: domain, route: domain, status: "answered", respuesta_ia: followUp, reservation_verified: true });
    return standard({ intent: domain, route: domain, reservation_verified: true, facts: { checkin_time: "15:00" } });
  };
  sim.submit(initialMessage);
  const proposed = sim.drive(handler);
  assert.equal(proposed.trace.at(-1).message, proposal);
  assert.equal(sim.calls.some((call) => call.path === "/api/reservationGuest"), false, "no importa antes de validar la fecha");
  const callOffset = sim.calls.length;
  sim.submit("Sí");
  const result = sim.drive(handler);
  const turnCalls = sim.calls.slice(callOffset);
  const guestIndex = result.trace.findLastIndex((entry) => entry.reply === "Sí");
  assert.notEqual(guestIndex, -1);
  const visible = result.trace.slice(guestIndex + 1).filter((entry) => entry.type === "whatsapp" && entry.message?.trim());
  return { result, turnCalls, visible, initialMessage, followUp, importedReservation };
}

test("la secuencia anterior muestra dos preguntas porque la confirmación y la asistencia son nodos distintos", () => {
  const legacy = "Ale, identifiqué tu reserva en Alojamiento de prueba. ¿Qué detalle necesitás revisar?";
  const { result, visible, followUp } = runIdentificationQuestionHandoff({ confirmation: legacy });
  assert.equal(result.status, "awaiting_input");
  assert.deepEqual(visible.map((entry) => entry.message), [legacy, followUp]);
  assert.equal(new Set(visible.map((entry) => entry.stepId)).size, 2, "no es un render duplicado del mismo paso");
  assert.equal(visible.filter((entry) => entry.message.includes("¿")).length, 2, "fixture que reproduce el fallo de la captura");
});

for (const domain of ["other", "checkin"]) {
  test(`identificación declarativa reanuda ${domain} con una sola pregunta y sin esperar antes de importar`, () => {
    const confirmation = "Ale, identifiqué tu reserva en Alojamiento de prueba, con ingreso el 26 de noviembre de 2026.";
    const { result, turnCalls, visible, initialMessage, followUp, importedReservation } = runIdentificationQuestionHandoff({ domain, confirmation });
    assert.equal(result.status, "awaiting_input");
    assert.deepEqual(visible.map((entry) => entry.message), [confirmation, followUp]);
    assert.equal(visible.filter((entry) => entry.message.includes("¿")).length, 1);
    assert.equal(visible[0].awaitingInput, undefined, "la confirmación no detiene la importación ni la tarea pendiente");
    assert.equal(visible.at(-1).awaitingInput, "reply");
    const importIndex = turnCalls.findIndex((call) => call.path === "/api/reservationGuest");
    const resumeIndex = turnCalls.findIndex((call) => call.body.phase === "resume");
    const respondIndex = turnCalls.findIndex((call) => call.body.phase === "respond");
    assert.ok(importIndex >= 0 && importIndex < resumeIndex && resumeIndex < respondIndex);
    assert.equal(turnCalls.filter((call) => call.path === "/api/reservationGuest").length, 1);
    assert.equal(turnCalls.filter((call) => call.body.phase === "resume").length, 1);
    assert.equal(result.variables.session_id, SESSION);
    assert.equal(result.variables.user_message, "Sí");
    assert.deepEqual(result.variables.user_message_history, [initialMessage, "Sí"]);
    assert.deepEqual(result.variables.reserva_identificada, importedReservation);
    assert.equal(result.trace.some((entry) => entry.message?.includes("INTERNO NO VISIBLE")), false);
    const conversation = result.variables.conversation_history;
    const currentGuest = conversation.findLastIndex((entry) => entry.role === "user" && entry.content === "Sí");
    assert.deepEqual(conversation.slice(currentGuest + 1), [{ role: "assistant", content: confirmation }, { role: "assistant", content: followUp }]);
  });
}
