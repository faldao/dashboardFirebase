import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createFlow, createStep } from "../lib/studio/flow-model.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";
import { createHttpApiConfig } from "../lib/studio/http-api.mjs";

test("el simulador preserva el ID activo al reanudar una corrida y pasar a otro flujo", () => {
  const sessionId = randomUUID();
  const flow = createFlow();
  const continuation = createFlow();
  const [first] = flow.steps;
  const [final] = continuation.steps;
  const request = { ...createHttpApiConfig(), method: "POST", url: "https://example.com/endpoint",
    bodyFormat: "json", body: '{"session_id":"{{session_id}}"}' };

  first.message = "Sesión {{session_id}}";
  first.outputs = [{ id: "saved-reply", name: "mensaje", value: "reply" }];
  const apiStep = { ...createStep("api"), apiMode: "http", operation: "entrada", defaultNextStepId: `flow:${continuation.id}` };
  flow.steps.push(apiStep);
  first.defaultNextStepId = apiStep.id;
  flow.apis = [
    { id: "entrada", name: "Entrada", scope: "exclusive", request, outputs: [
      { id: "returned-session", source: "body", path: "$.session_id", name: "session_id", type: "text", missing: "null" },
    ] },
  ];
  final.message = "Sesión {{session_id}} · {{mensaje}}";

  const simulate = (stepInputHistory) => simulateFlow({ flow, flows: [continuation], sessionId, stepInputHistory });
  const inbound = simulate({});
  const answered = { [first.id]: ["Hola, soy Mariela"] };
  const requesting = simulate(answered);
  const completed = simulate({ ...answered, [apiStep.id]: [{ status: 200, body: { session_id: sessionId } }] });

  assert.equal(inbound.trace.at(-1).message, `Sesión ${sessionId}`);
  assert.equal(inbound.trace[0].reply, undefined);
  assert.equal(requesting.trace[0].reply, "Hola, soy Mariela");
  assert.equal(requesting.trace.at(-1).inputs.session_id, sessionId);
  assert.equal(completed.trace[1].outputs.session_id, sessionId);
  assert.equal(completed.trace.at(-1).flowId, continuation.id);
  assert.equal(completed.trace.at(-1).message, `Sesión ${sessionId} · Hola, soy Mariela`);
  assert.equal(completed.variables.session_id, sessionId);
});

test("una salida o un alcance de paso no reemplazan el ID activo de la simulación", () => {
  const sessionId = randomUUID();
  const flow = createFlow();
  const [first] = flow.steps;
  first.message = "Sesión {{session_id}}";
  first.outputs = [{ id: "saved-reply", name: "session_id", value: "reply" }];
  const final = { ...createStep(), message: "Sesión {{session_id}}" };
  first.defaultNextStepId = final.id;
  flow.steps.push(final);
  flow.variables = [{ name: "session_id", scope: "step", stepId: final.id }];
  const stepsInputs = { [first.id]: "valor ajeno a la sesión" };

  const active = simulateFlow({ flow, stepsInputs, sessionId });
  assert.equal(active.trace[0].ignoredSessionOutput, true);
  assert.deepEqual(active.trace[0].outputs, {});
  assert.equal(active.trace.at(-1).message, `Sesión ${sessionId}`);
  assert.equal(active.variables.session_id, sessionId);

  const legacy = simulateFlow({ flow, stepsInputs });
  assert.equal(legacy.variables.session_id, stepsInputs[first.id]);
});
