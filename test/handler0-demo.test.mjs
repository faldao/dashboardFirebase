import assert from "node:assert/strict";
import test from "node:test";
import { validateFlow } from "../lib/studio/flow-model.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";
import { createHandler0Demo, upgradeHandler0Demo } from "../lib/studio/handler0-demo.mjs";
import { prepareHttpRequest } from "../lib/studio/http-api.mjs";

test("el ejemplo mantiene la sesión entre dos turnos y pasa el último mensaje con la respuesta anterior a HANDLER0", () => {
  const flow = createHandler0Demo();
  assert.deepEqual(validateFlow(flow), []);
  const [receive, entry, handler, reply, continuation] = flow.steps;
  const [entryApi, handlerApi] = flow.apis;
  const sessionId = "bd16a8a9-dac1-4a73-a292-9ac9acb51942";
  const message = "Hola, soy Mariela";
  const history = { [receive.id]: [message] };
  const run = () => simulateFlow({ flow, sessionId, stepInputHistory: history });

  const waitingEntry = run().trace.at(-1);
  assert.equal(waitingEntry.stepId, entry.id);
  assert.equal(waitingEntry.awaitingInput, "http");
  assert.deepEqual(JSON.parse(prepareHttpRequest(entryApi.request, waitingEntry.inputs).body), {
    session_id: sessionId, user_message: message,
  });

  history[entry.id] = [{ status: 200, body: { session_id: sessionId, idioma: "es" } }];
  const waitingHandler = run().trace.at(-1);
  assert.equal(waitingHandler.stepId, handler.id);
  assert.equal(waitingHandler.awaitingInput, "http");
  assert.deepEqual(JSON.parse(prepareHttpRequest(handlerApi.request, waitingHandler.inputs).body), {
    session_id: sessionId, user_message: message, respuesta_ia: "",
  });

  const firstAnswer = "¡Hola, Mariela!";
  history[handler.id] = [{ status: 200, body: { intencion: "ninguna", respuesta_ia: firstAnswer } }];
  const result = run();
  assert.equal(result.variables.session_id, sessionId);
  assert.equal(result.variables.idioma, "es");
  assert.equal(result.variables.intencion, "ninguna");
  assert.equal(result.trace.at(-1).stepId, reply.id);
  assert.equal(result.trace.at(-1).message, firstAnswer);
  assert.equal(result.trace.at(-1).awaitingInput, "reply");

  const secondMessage = "Tengo una reserva, quiero saber si está todo bien";
  history[reply.id] = [secondMessage];
  const waitingContinuation = run();
  assert.equal(waitingContinuation.trace.at(-1).stepId, continuation.id);
  assert.equal(waitingContinuation.trace.at(-1).awaitingInput, "http");
  assert.deepEqual(JSON.parse(prepareHttpRequest(handlerApi.request, waitingContinuation.trace.at(-1).inputs).body), {
    session_id: sessionId, user_message: secondMessage, respuesta_ia: firstAnswer,
  });
  assert.equal(waitingContinuation.variables.user_message, secondMessage);
  assert.equal(waitingContinuation.variables.session_id, sessionId);
  assert.equal(waitingContinuation.trace.filter((step) => step.stepId === entry.id).length, 1);
  assert.equal(flow.apis.length, 2);
  assert.equal(continuation.operation, handler.operation);

  const secondAnswer = "¿A nombre de quién está tu reserva?";
  history[continuation.id] = [{ status: 200, body: { intencion: "reserva_existente", respuesta_ia: secondAnswer } }];
  const secondTurn = run();
  assert.equal(secondTurn.status, "awaiting_input");
  assert.equal(secondTurn.trace.at(-1).stepId, reply.id);
  assert.equal(secondTurn.trace.at(-1).visitIndex, 1);
  assert.equal(secondTurn.trace.at(-1).message, secondAnswer);
  assert.equal(secondTurn.variables.session_id, sessionId);
  assert.equal(secondTurn.variables.user_message, secondMessage);

  history[entry.id][0].body.session_id = "otra-sesion";
  assert.equal(run().trace.at(-1).stepId, entry.id);
});

function previousDemo(legacy = false) {
  const demo = createHandler0Demo();
  demo.steps.pop();
  delete demo.steps[2].httpInputs;
  delete demo.steps[3].waitForReply;
  demo.steps[3].defaultNextStepId = "";
  const body = JSON.parse(demo.apis[1].request.body);
  body.respuesta_ia = "";
  demo.apis[1].request.body = JSON.stringify(body, null, 2);
  if (legacy) {
    delete demo.steps[0].waitForReply;
    demo.steps[0].outputs = [{ id: "legacy-message", name: "mensaje_huesped", value: "reply" }];
    for (const api of demo.apis) {
      const payload = JSON.parse(api.request.body);
      payload.user_message = "{{mensaje_huesped}}";
      api.request.body = JSON.stringify(payload, null, 2);
    }
  }
  return demo;
}

test("actualiza los ejemplos originales de cuatro pasos conservando identificadores y versiones archivadas", () => {
  for (const legacy of [false, true]) {
    const flow = previousDemo(legacy);
    const snapshot = structuredClone(flow);
    const originalSnapshot = structuredClone(snapshot);
    flow.versions = [{ number: 1, snapshot }];
    flow.productionVersion = 1;
    const upgraded = upgradeHandler0Demo(flow);

    assert.notEqual(upgraded, flow);
    assert.equal(upgraded.id, flow.id);
    assert.deepEqual(upgraded.steps.slice(0, 4).map(({ id }) => id), flow.steps.map(({ id }) => id));
    assert.deepEqual(upgraded.apis.map(({ id }) => id), flow.apis.map(({ id }) => id));
    assert.equal(upgraded.steps[3].waitForReply, true);
    assert.equal(upgraded.steps[3].defaultNextStepId, upgraded.steps[4].id);
    assert.equal(upgraded.steps[4].defaultNextStepId, upgraded.steps[3].id);
    assert.equal(upgraded.versions, flow.versions);
    assert.deepEqual(upgraded.versions[0].snapshot, originalSnapshot);
    assert.equal(upgraded.productionVersion, 1);
    assert.deepEqual(validateFlow(upgraded), []);
    assert.equal(upgradeHandler0Demo(upgraded), upgraded);
    assert.equal(flow.steps.length, 4);
    const [receive, entry, firstHandler, reply, continuation] = upgraded.steps;
    const sessionId = "4b058ac3-0c1e-4ba8-abd4-65904435640f";
    const secondMessage = "Tengo una reserva, quiero saber si está todo bien";
    const result = simulateFlow({ flow: upgraded, sessionId, stepInputHistory: {
      [receive.id]: ["Hola, soy Mariela"],
      [entry.id]: [{ status: 200, body: { session_id: sessionId, idioma: "es" } }],
      [firstHandler.id]: [{ status: 200, body: { intencion: "ninguna", respuesta_ia: "Hola, Mariela" } }],
      [reply.id]: [secondMessage],
    } });
    assert.equal(result.trace.at(-1).stepId, continuation.id);
    assert.deepEqual(JSON.parse(prepareHttpRequest(upgraded.apis[1].request, result.trace.at(-1).inputs).body), {
      session_id: sessionId, user_message: secondMessage, respuesta_ia: "Hola, Mariela",
    });
  }
});

test("los cambios propios del usuario impiden actualizar automáticamente el ejemplo", () => {
  const editedMessage = previousDemo();
  editedMessage.steps[3].message = "Mi propia respuesta";
  assert.equal(upgradeHandler0Demo(editedMessage), editedMessage);
  const editedApi = previousDemo();
  editedApi.apis[1].request.url = "https://mi-api.example.com/handler";
  assert.equal(upgradeHandler0Demo(editedApi), editedApi);
  const otherKey = previousDemo();
  otherKey.exampleKey = "otro-ejemplo";
  assert.equal(upgradeHandler0Demo(otherKey), otherKey);
  const customVariables = previousDemo();
  customVariables.variables = [{ id: "custom", name: "mi_variable", scope: "session" }];
  assert.equal(upgradeHandler0Demo(customVariables), customVariables);
});

test("un ejemplo guardado con registros incompletos se devuelve sin interrumpir la lectura", () => {
  const invalidStep = previousDemo();
  invalidStep.steps[1] = null;
  assert.equal(upgradeHandler0Demo(invalidStep), invalidStep);
  const invalidApi = previousDemo();
  invalidApi.apis[1] = null;
  assert.equal(upgradeHandler0Demo(invalidApi), invalidApi);
});
