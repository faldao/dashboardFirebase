import assert from "node:assert/strict";
import test from "node:test";
import { createFlow, createStep } from "../lib/studio/flow-model.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";

test("una conversación de 45 turnos continúa entre APIs sin agotar el límite automático de un turno", () => {
  const flow = createFlow();
  const receive = flow.steps[0];
  const operations = ["clasificar", "extraer", "consultar", "conversar"].map((operation) => ({ ...createStep("api"), operation }));
  receive.waitForReply = true;
  receive.message = "¿En qué más puedo ayudarte?";
  receive.defaultNextStepId = operations[0].id;
  operations.forEach((step, index) => { step.defaultNextStepId = operations[index + 1]?.id || receive.id; });
  flow.steps.push(...operations);
  const messages = Array.from({ length: 45 }, (_, index) => `Consulta ${index + 1}`);
  const stepInputHistory = Object.fromEntries([
    [receive.id, messages],
    ...operations.map((step) => [step.id, messages.map(() => ({}))]),
  ]);
  const result = simulateFlow({ flow, sessionId: "session-with-many-turns", stepInputHistory });
  assert.equal(result.status, "awaiting_input");
  assert.ok(result.trace.length > 200);
  assert.equal(result.variables.session_id, "session-with-many-turns");
  assert.equal(result.variables.user_message, "Consulta 45");
  assert.deepEqual(result.variables.user_message_history, messages.slice(-20));
});

test("un bucle de APIs se detiene aunque todas las visitas tengan respuestas disponibles", () => {
  const flow = createFlow();
  const loop = { ...createStep("api"), operation: "repetir" };
  loop.defaultNextStepId = loop.id;
  flow.startStepId = loop.id;
  flow.steps = [loop];
  const result = simulateFlow({ flow, stepInputHistory: { [loop.id]: Array.from({ length: 100 }, () => ({})) } });
  assert.equal(result.status, "limit");
  assert.equal(result.limitReason, "turn");
  assert.equal(result.trace.length, 50);
});

test("el historial total también está acotado cuando se repite una entrada de prueba ilimitada", () => {
  const flow = createFlow();
  const receive = flow.steps[0];
  receive.waitForReply = true;
  receive.message = "Otra consulta";
  receive.defaultNextStepId = receive.id;
  const result = simulateFlow({ flow, stepsInputs: { [receive.id]: "Mensaje repetido" } });
  assert.equal(result.status, "limit");
  assert.equal(result.limitReason, "history");
  assert.equal(result.trace.length, 2000);
  assert.equal(result.variables.user_message_history.length, 20);
});
