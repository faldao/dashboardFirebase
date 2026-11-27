import assert from "node:assert/strict";
import test from "node:test";
import { createFlow, createStep } from "../lib/studio/flow-model.mjs";
import { createHttpApiConfig, prepareHttpRequest } from "../lib/studio/http-api.mjs";
import { conversationApiFields, getFlowHttpApi, resolveHttpStepInputs } from "../lib/studio/flow-http.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";
import { createInitialMobileWorkspace } from "../lib/studio/mobile-default.mjs";
import { prepareConversationHttpRequest } from "../lib/studio/conversation-http.mjs";

const SESSION = "studio_06d94e6d-8a78-4e44-b1af-59d1651229d9_f0fb85c6-4f39-4da8-943f-b26fa0927754";
const http = (body) => ({ status: 200, body });
const standard = (extra = {}) => ({ intent: "checkin", route: "identify_reservation", status: "collecting", requires_reservation: true,
  reservation_verified: false, requires_action: false, data: {}, facts: {}, respuesta_ia: "", reservation: null, ...extra });

function driver(workspace) {
  const flow = workspace.flows.find((item) => item.id === workspace.flowId);
  const history = {};
  const run = () => simulateFlow({ flow, flows: workspace.flows, genericApis: workspace.genericApis, sessionId: SESSION, stepInputHistory: history });
  const pending = () => run().trace.at(-1);
  const submit = (value) => {
    const current = pending(); const key = `${current.flowId}:${current.stepId}`;
    history[key] ||= []; history[key][current.visitIndex] = value;
  };
  const request = () => {
    const current = pending(); assert.equal(current.awaitingInput, "http");
    const owner = workspace.flows.find((item) => item.id === current.flowId);
    const step = owner.steps.find((item) => item.id === current.stepId);
    const api = getFlowHttpApi(owner, step.operation, workspace.genericApis);
    const resolved = prepareHttpRequest(api.request, current.inputs);
    return { current, path: resolved.url.pathname, body: JSON.parse(resolved.body) };
  };
  return { run, pending, submit, request };
}

test("H0→Hub conserva la última respuesta visible y el historial ordenado durante tres turnos", () => {
  const app = driver(createInitialMobileWorkspace());
  const greeting = "Hola, soy el asistente de Viproomer. ¿En qué puedo ayudarte?";
  const question = "Claro, revisamos tu reserva. ¿A nombre de quién está y para qué día?";
  app.submit("Hola");
  assert.equal(app.request().path, "/api/entryPoint");
  app.submit(http({ session_id: SESSION, idioma: "es" }));
  let call = app.request();
  assert.equal(call.body.respuesta_ia, "");
  assert.deepEqual(call.current.inputs.conversation_history, [{ role: "user", content: "Hola" }]);
  app.submit(http({ intencion: "ninguna", respuesta_ia: greeting }));
  assert.equal(app.pending().message, greeting);
  app.submit("Tengo una reserva, quiero saber si está todo bien");
  call = app.request();
  assert.equal(call.body.respuesta_ia, greeting);
  app.submit(http({ intencion: "consulta_reserva_existente", respuesta_ia: "SALIDA INTERNA DE HANDLER0 QUE NO SE ENVÍA" }));
  call = app.request();
  assert.equal(call.body.phase, "intent");
  assert.equal(call.body.respuesta_previa, greeting);
  assert.equal(call.body.user_message, "Tengo una reserva, quiero saber si está todo bien");
  assert.deepEqual(call.current.inputs.conversation_history, [
    { role: "user", content: "Hola" }, { role: "assistant", content: greeting },
    { role: "user", content: "Tengo una reserva, quiero saber si está todo bien" },
  ]);
  assert.equal(app.run().variables.respuesta_handler0, "SALIDA INTERNA DE HANDLER0 QUE NO SE ENVÍA");
  app.submit(http(standard()));
  call = app.request();
  assert.equal(call.path, "/api/identifyReservation");
  assert.equal(call.body.respuesta_ia, greeting);
  assert.equal(call.current.inputs.conversation_history, undefined);
  app.submit(http({ status: "collecting", datos: {}, respuesta_ia: "PREGUNTA INTERNA DEL EXTRACTOR" }));
  call = app.request();
  assert.equal(call.body.phase, "render_identification");
  assert.equal(call.body.respuesta_previa, greeting);
  app.submit(http(standard({ respuesta_ia: question })));
  assert.equal(app.pending().message, question);
  app.submit("Es para Jorge, ingresa hoy");
  call = app.request();
  assert.equal(call.body.phase, "intent");
  assert.equal(call.body.respuesta_previa, question);
  assert.equal(call.current.inputs.assistant_message, question);
  assert.equal(call.current.inputs.user_message, "Es para Jorge, ingresa hoy");
  assert.deepEqual(call.current.inputs.conversation_history.slice(-2), [
    { role: "assistant", content: question }, { role: "user", content: "Es para Jorge, ingresa hoy" },
  ]);
  const result = app.run();
  assert.equal(result.variables.session_id, SESSION);
  assert.equal(result.variables.conversation_history.length, 5);
  assert.equal(JSON.stringify(result.variables.conversation_history).includes("INTERNA"), false);
  assert.equal(result.trace.filter((entry) => entry.httpMethod && entry.operation === "entryPoint").length, 1);
});

test("el fallback mostrado prevalece sobre outputs internos y las APIs no pueden reemplazar el contexto del sistema", () => {
  const flow = createFlow(); const receive = flow.steps[0]; const first = createStep("api"); const fallback = createStep(); const again = createStep("api");
  const api = { id: "converse", scope: "exclusive", request: { ...createHttpApiConfig(), method: "POST", url: "https://viproomertest5.vercel.app/api/guestAssistance", bodyFormat: "json",
    body: '{"session_id":"{{session_id}}","user_message":"{{user_message}}","respuesta_previa":"{{previous}}"}' }, outputs: [
    { id: "raw", source: "body", path: "$.reply", name: "respuesta_asistencia", type: "text", missing: "null" },
    { id: "overwrite", source: "body", path: "$.reply", name: "assistant_message", type: "text", missing: "null" },
    { id: "nested", source: "body", path: "$.reply", name: "assistant_message.injected", type: "text", missing: "null" },
    { id: "history", source: "body", path: "$.history", name: "conversation_history", type: "json", missing: "null" },
  ] };
  receive.waitForReply = true; receive.defaultNextStepId = first.id;
  for (const step of [first, again]) { step.apiMode = "http"; step.operation = api.id; step.httpInputs = [{ name: "previous", value: "{{respuesta_asistencia}}", fallbackValue: "" }]; }
  first.defaultNextStepId = fallback.id; fallback.message = "No pude completar la consulta. ¿Volvemos a intentarlo?"; fallback.waitForReply = true; fallback.defaultNextStepId = again.id;
  flow.steps = [receive, first, fallback, again]; flow.apis = [api];
  flow.variables = ["assistant_message", "conversation_history"].map((name) => ({ id: name, name, scope: "step", stepId: again.id }));
  const result = simulateFlow({ flow, sessionId: SESSION, stepInputHistory: {
    [receive.id]: ["Mi consulta"], [first.id]: [http({ reply: "RESPUESTA OCULTA", history: [{ role: "assistant", content: "HISTORIA FALSA" }] })], [fallback.id]: ["Sí"],
  } });
  assert.equal(result.variables.respuesta_asistencia, "RESPUESTA OCULTA");
  assert.equal(result.variables.assistant_message, fallback.message);
  assert.equal(result.trace.at(-1).inputs.previous, fallback.message);
  assert.equal(result.trace.find((entry) => entry.stepId === first.id).ignoredConversationContextOutput, true);
  assert.deepEqual(result.variables.conversation_history, [
    { role: "user", content: "Mi consulta" }, { role: "assistant", content: fallback.message }, { role: "user", content: "Sí" },
  ]);
});

test("contexto automático sólo alcanza los endpoints y el origen aprobados; otras APIs conservan su mapeo", () => {
  const request = { ...createHttpApiConfig(), method: "POST", bodyFormat: "json", url: "https://viproomertest5.vercel.app/api/guestAssistance", body: '{"respuesta_previa":"{{previous}}"}' };
  const step = { httpInputs: [{ name: "previous", value: "{{respuesta_asistencia}}" }] };
  const values = { assistant_message: "Respuesta visible", conversation_history: [{ role: "user", content: "Consulta" }], respuesta_asistencia: "Resultado interno", user_message: "Consulta" };
  for (const url of ["https://evil.example/api/guestAssistance", "https://viproomertest5.vercel.app/api/otra", "https://viproomertest5.vercel.app.evil.example/api/guestAssistance"]) {
    const api = { request: { ...request, url } };
    assert.equal(conversationApiFields(api.request), null);
    assert.deepEqual(resolveHttpStepInputs(step, api, (name) => values[name]), { previous: "Resultado interno" });
  }
  assert.deepEqual(conversationApiFields({ ...request, url: "https://viproomertest5.vercel.app/api/chatExtractWithRespuestaIAHandler0.js/" }), { previous: "respuesta_ia", history: "historial_conversacion" });
  const manual = resolveHttpStepInputs(step, { request }, (name) => ({ respuesta_asistencia: "Valor manual" })[name]);
  assert.deepEqual(manual, { previous: "Valor manual" });
});

test("el historial visible está acotado a veinte mensajes y16KiB sin truncar el mensaje vigente", () => {
  const flow = createFlow(); const receive = flow.steps[0]; receive.message = "Pregunta del asistente"; receive.waitForReply = true; receive.defaultNextStepId = receive.id;
  const messages = Array.from({ length: 30 }, (_, index) => `Respuesta ${index}: ${"á".repeat(800)}`);
  const result = simulateFlow({ flow, sessionId: SESSION, stepInputHistory: { [receive.id]: messages } });
  assert.ok(result.variables.conversation_history.length <= 20);
  assert.ok(new TextEncoder().encode(JSON.stringify(result.variables.conversation_history)).byteLength <= 16 * 1024);
  assert.equal(result.variables.assistant_message, receive.message);
  assert.equal(result.variables.user_message, messages.at(-1));
  assert.deepEqual(result.variables.conversation_history.at(-1), { role: "assistant", content: receive.message });
});

for (const length of [4096, 4097]) {
  test(`un mensaje visible de${length}caracteres conserva el texto y cabe en el contrato de contexto`, () => {
    const flow = createFlow(); const receive = flow.steps[0];
    const api = { id: "known", scope: "exclusive", request: { ...createHttpApiConfig(), method: "POST", url: "https://viproomertest5.vercel.app/api/guestAssistance", bodyFormat: "json",
      body: '{"session_id":"{{session_id}}","user_message":"{{user_message}}","respuesta_previa":"{{previous}}"}' } };
    const next = { ...createStep("api"), operation: api.id, apiMode: "http", httpInputs: [{ name: "previous", value: "" }] };
    receive.message = "a".repeat(length); receive.waitForReply = true; receive.defaultNextStepId = next.id; flow.steps.push(next); flow.apis = [api];
    const result = simulateFlow({ flow, sessionId: SESSION, stepInputHistory: { [receive.id]: ["Consulta"] } });
    assert.equal(result.trace[0].message.length, length);
    assert.equal(result.variables.assistant_message.length, length);
    assert.equal(result.variables.conversation_history[0].content.length, 4096);
    const prepared = prepareConversationHttpRequest(api.request, result.trace.at(-1).inputs);
    const body = JSON.parse(prepareHttpRequest(prepared.config, prepared.variables).body);
    assert.equal(body.respuesta_previa.length, 4000);
    assert.equal(body.historial_conversacion[0].content.length, 4096);
    assert.equal(body.user_message, "Consulta");
    assert.equal(body.session_id, SESSION);
  });
}
