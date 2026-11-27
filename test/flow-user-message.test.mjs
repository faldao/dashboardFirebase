import assert from "node:assert/strict";
import test from "node:test";
import { createFlow, createStep, validateFlow, waitsForGuestMessage } from "../lib/studio/flow-model.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";
import { createHttpApiConfig } from "../lib/studio/http-api.mjs";

function requestApi(outputs = []) {
  return {
    id: "entrada", name: "Procesar mensaje", scope: "exclusive", outputs,
    request: { ...createHttpApiConfig(), method: "POST", url: "https://example.com/entrada", bodyFormat: "json", body: '{"user_message":"{{user_message}}"}' },
  };
}

test("cada respuesta actualiza user_message sin mapeos y lo conserva en APIs y otro flujo", () => {
  const flow = createFlow();
  const continuation = createFlow();
  const [receive] = flow.steps;
  Object.assign(receive, { waitForReply: true });
  const firstApi = { ...createStep("api"), apiMode: "http", operation: "entrada" };
  const nextQuestion = {
    ...createStep(), message: "¿Qué querés consultar?", waitForReply: true,
    outputs: [{ id: "alias", name: "mensaje_personalizado", value: "reply" }],
  };
  const secondApi = { ...createStep("api"), apiMode: "http", operation: "entrada", defaultNextStepId: `flow:${continuation.id}` };
  receive.defaultNextStepId = firstApi.id;
  firstApi.defaultNextStepId = nextQuestion.id;
  nextQuestion.conditions = [{ id: "latest-message", variable: "user_message", operator: "equals", value: "Quiero consultar mi reserva", nextStepId: secondApi.id }];
  flow.steps = [receive, firstApi, nextQuestion, secondApi];
  flow.apis = [requestApi()];
  continuation.steps[0].message = "Recibí {{user_message}} · {{mensaje_personalizado}}";
  const run = (stepInputHistory) => simulateFlow({ flow, flows: [continuation], stepInputHistory });

  assert.deepEqual(validateFlow(flow, [continuation]), []);
  const initial = run({});
  assert.equal(initial.status, "awaiting_input");
  assert.equal(initial.trace.at(-1).awaitingInput, "reply");
  assert.equal(initial.variables.user_message, "");

  const firstHistory = { [receive.id]: ["Hola, soy Mariela"] };
  const firstCall = run(firstHistory);
  assert.equal(firstCall.trace.at(-1).inputs.user_message, "Hola, soy Mariela");

  const secondHistory = { ...firstHistory, [firstApi.id]: [{ status: 200, body: {} }] };
  const nextTurn = run(secondHistory);
  assert.equal(nextTurn.trace.at(-1).awaitingInput, "reply");
  assert.equal(nextTurn.variables.user_message, "Hola, soy Mariela");

  const secondMessage = "Quiero consultar mi reserva";
  const completedHistory = { ...secondHistory, [nextQuestion.id]: [secondMessage], [secondApi.id]: [{ status: 200, body: {} }] };
  const completed = run(completedHistory);
  assert.equal(completed.status, "finished");
  assert.equal(completed.trace[2].matchedCondition, "latest-message");
  assert.equal(completed.trace[3].inputs.user_message, secondMessage);
  assert.equal(completed.variables.user_message, secondMessage);
  assert.equal(completed.variables.mensaje_personalizado, secondMessage);
  assert.equal(completed.trace.at(-1).message, `Recibí ${secondMessage} · ${secondMessage}`);
  assert.equal(run({}).variables.user_message, "");
});

test("una API o un alcance de paso no reemplazan el mensaje entrante y admite el mapeo anterior", () => {
  const flow = createFlow();
  const [receive] = flow.steps;
  receive.outputs = [{ id: "old-user-message", name: "user_message", value: "reply" }];
  const api = {
    ...createStep("api"), apiMode: "http", operation: "entrada",
  };
  const sendOnly = {
    ...createStep(), message: "Reviso {{user_message}}", waitForReply: false,
    outputs: [{ id: "dormant-alias", name: "respuesta_opcional", value: "reply" }],
  };
  receive.defaultNextStepId = api.id;
  api.defaultNextStepId = sendOnly.id;
  flow.steps = [receive, api, sendOnly];
  flow.variables = [{ id: "scope", name: "user_message", scope: "step", stepId: sendOnly.id }];
  flow.apis = [requestApi([{ id: "overwrite", source: "body", path: "$.texto", name: "user_message", type: "text", missing: "clear" }])];
  const message = "Hola, soy Mariela";
  const result = simulateFlow({ flow, stepsInputs: { [receive.id]: message, [api.id]: { status: 200, body: { texto: "Texto ajeno al huésped" } } } });

  assert.equal(result.status, "finished");
  assert.equal(result.variables.user_message, message);
  assert.equal(result.trace[0].outputs.user_message, message);
  assert.equal(result.trace[0].ignoredUserMessageOutput, undefined);
  assert.equal(result.trace[1].ignoredUserMessageOutput, true);
  assert.deepEqual(result.trace[1].outputs, {});
  assert.equal(result.trace.at(-1).message, `Reviso ${message}`);
  assert.deepEqual(result.trace.at(-1).outputs, {});
  assert.equal(result.variables.respuesta_opcional, undefined);
});

test("la espera explícita acepta entrada sin mensaje y distingue pasos que solo envían", () => {
  const receive = { ...createStep(), waitForReply: true };
  const old = { ...createStep(), outputs: [{ id: "reply", name: "texto", value: "reply" }] };
  assert.equal(waitsForGuestMessage(receive), true);
  assert.equal(waitsForGuestMessage(old), true);
  assert.equal(waitsForGuestMessage({ ...old, waitForReply: false }), false);
  assert.equal(waitsForGuestMessage({ ...old, type: "api", waitForReply: true }), false);

  const flow = { ...createFlow(), steps: [receive], startStepId: receive.id };
  assert.deepEqual(validateFlow(flow), []);
  assert.match(validateFlow({ ...flow, steps: [{ ...receive, waitForReply: false }] }).join(" "), /esperar una respuesta/);
  assert.equal(simulateFlow({ flow, stepsInputs: { [receive.id]: 42 } }).status, "error");
  const sendOnly = { ...receive, message: "Hasta luego", waitForReply: false, outputs: [{ id: "pendiente", name: "", value: "reply" }] };
  assert.deepEqual(validateFlow({ ...flow, steps: [sendOnly] }), []);
  assert.equal(simulateFlow({ flow: { ...flow, steps: [sendOnly] } }).status, "finished");
});
