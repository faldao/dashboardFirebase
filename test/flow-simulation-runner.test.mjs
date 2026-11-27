import assert from "node:assert/strict";
import test from "node:test";
import { createSimulationRequestRunner } from "../lib/studio/flow-simulation-runner.mjs";
import { createCondition, createStep, validateFlow } from "../lib/studio/flow-model.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";
import { createHandler0Demo } from "../lib/studio/handler0-demo.mjs";
import { prepareHttpRequest } from "../lib/studio/http-api.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}

test("la misma visita se ejecuta una sola vez durante solicitudes y renderizados repetidos", async () => {
  const runner = createSimulationRequestRunner();
  const pending = deferred();
  let calls = 0;
  const request = () => {
    calls++;
    return pending.promise;
  };
  const first = runner.run("sesion:flujo:api:0", request);
  assert.deepEqual(await runner.run("sesion:flujo:api:0", request), { status: "skipped" });
  assert.deepEqual(await runner.run("sesion:flujo:api:0", request, { retry: true }), { status: "skipped" });
  const result = { status: 200, body: { idioma: "es" } };
  pending.resolve(result);
  assert.deepEqual(await first, { status: "completed", result });
  assert.deepEqual(await runner.run("sesion:flujo:api:0", request), { status: "skipped" });
  assert.deepEqual(await runner.run("sesion:flujo:api:0", request, { retry: true }), { status: "skipped" });
  assert.equal(calls, 1);
});

test("un fallo queda registrado y solo un reintento manual puede emitir otra solicitud", async () => {
  const runner = createSimulationRequestRunner();
  const failure = new Error("Sin conexión");
  let calls = 0;
  const request = () => {
    calls++;
    throw failure;
  };
  await assert.rejects(runner.run("sesion:flujo:api:0", request), (error) => error === failure);
  assert.deepEqual(await runner.run("sesion:flujo:api:0", request), { status: "skipped" });
  assert.equal(calls, 1);

  const pending = deferred();
  const retried = runner.run("sesion:flujo:api:0", () => {
    calls++;
    return pending.promise;
  }, { retry: true });
  assert.deepEqual(await runner.run("sesion:flujo:api:0", request, { retry: true }), { status: "skipped" });
  pending.resolve({ status: 200, body: null });
  assert.deepEqual(await retried, { status: "completed", result: { status: 200, body: null } });
  assert.equal(calls, 2);
});

test("una respuesta HTTP de error se entrega al flujo y no se repite automáticamente", async () => {
  const runner = createSimulationRequestRunner();
  const result = { status: 503, ok: false, body: { error: "No disponible" } };
  let calls = 0;
  const request = async () => {
    calls++;
    return result;
  };
  assert.deepEqual(await runner.run("sesion:flujo:api:0", request), { status: "completed", result });
  assert.deepEqual(await runner.run("sesion:flujo:api:0", request, { retry: true }), { status: "skipped" });
  assert.equal(calls, 1);
});

test("cerrar o reiniciar descarta respuestas tardías y permite otra visita en una sesión nueva", async () => {
  const runner = createSimulationRequestRunner();
  const success = deferred();
  const failure = deferred();
  const oldSuccess = runner.run("sesion:flujo:api:0", () => success.promise);
  const oldFailure = runner.run("sesion:flujo:api:1", () => failure.promise);
  runner.dispose();
  runner.dispose();
  success.resolve({ status: 200, body: "Respuesta anterior" });
  failure.reject(new Error("Fallo anterior"));
  assert.deepEqual(await oldSuccess, { status: "skipped" });
  assert.deepEqual(await oldFailure, { status: "skipped" });

  let disposedRequestRan = false;
  assert.deepEqual(await runner.run("sesion:flujo:api:2", async () => {
    disposedRequestRan = true;
  }), { status: "skipped" });
  assert.equal(disposedRequestRan, false);

  const nextRunner = createSimulationRequestRunner();
  const result = { status: 200, body: "Nueva respuesta" };
  assert.deepEqual(await nextRunner.run("nueva-sesion:flujo:api:0", async () => result), { status: "completed", result });
});

test("cada visita distinta permite ejecutar un nuevo turno del mismo paso", async () => {
  const runner = createSimulationRequestRunner();
  const calls = [];
  for (const visitKey of ["sesion:flujo:api:0", "sesion:flujo:api:1"]) {
    const value = await runner.run(visitKey, async () => {
      calls.push(visitKey);
      return { status: 200, body: { visitKey } };
    });
    assert.equal(value.status, "completed");
    assert.equal(value.result.body.visitKey, visitKey);
  }
  assert.deepEqual(calls, ["sesion:flujo:api:0", "sesion:flujo:api:1"]);
});

test("el motor y el ejecutor avanzan por las APIs entre dos mensajes conservando sesión y contexto", async () => {
  const flow = createHandler0Demo();
  const [receive, entry, initialHandler, display, continuation] = flow.steps;
  const wait = { ...createStep(), name: "Esperar al huésped", waitForReply: true, defaultNextStepId: continuation.id };
  display.waitForReply = false;
  display.defaultNextStepId = wait.id;
  display.conditions = ["nueva_reserva", "consulta_reserva_existente", "modificar_reserva", "cancelar_reserva"].map((intent) => ({
    ...createCondition(), variable: "intencion", operator: "equals", value: intent, nextStepId: "",
  }));
  flow.steps = [receive, entry, initialHandler, display, wait, continuation];
  assert.deepEqual(validateFlow(flow), []);

  const runner = createSimulationRequestRunner();
  const sessionId = "9839b1e4-9e9e-4a97-a5b4-6929399edddc";
  const firstMessage = "Hola, soy Mariela";
  const secondMessage = "Tengo una reserva, quiero saber si está todo bien";
  const firstReply = "¡Hola, Mariela! ¿En qué puedo ayudarte?";
  const calls = [];
  const history = { [receive.id]: [firstMessage] };
  const run = () => simulateFlow({ flow, sessionId, stepInputHistory: history });

  async function drainHttpRequests() {
    let result = run();
    while (result.status === "awaiting_input" && result.trace.at(-1).awaitingInput === "http") {
      const current = result.trace.at(-1);
      const step = flow.steps.find((item) => item.id === current.stepId);
      const api = flow.apis.find((item) => item.id === step.operation);
      const visitKey = `${sessionId}:${current.flowId}:${current.stepId}:${current.visitIndex}`;
      const request = prepareHttpRequest(api.request, current.inputs);
      const body = JSON.parse(request.body);
      const pending = runner.run(visitKey, async () => {
        calls.push({ path: request.url.pathname, body });
        return request.url.pathname === "/api/entryPoint"
          ? { status: 200, body: { session_id: body.session_id, idioma: "es" } }
          : { status: 200, body: body.user_message === firstMessage
            ? { intencion: "ninguna", respuesta_ia: firstReply }
            : { intencion: "consulta_reserva_existente", respuesta_ia: "Voy a revisar tu reserva." } };
      });
      assert.deepEqual(await runner.run(visitKey, async () => {
        throw new Error("Se duplicó una llamada de API durante la misma visita.");
      }), { status: "skipped" });
      const completed = await pending;
      assert.equal(completed.status, "completed");
      const key = `${current.flowId}:${current.stepId}`;
      history[key] = [...(history[key] ?? []), completed.result];
      result = run();
    }
    return result;
  }

  const firstTurn = await drainHttpRequests();
  assert.equal(firstTurn.status, "awaiting_input");
  assert.equal(firstTurn.trace.at(-1).stepId, wait.id);
  assert.equal(firstTurn.trace.at(-1).awaitingInput, "reply");
  assert.equal(firstTurn.variables.session_id, sessionId);
  assert.equal(firstTurn.variables.user_message, firstMessage);
  assert.equal(firstTurn.trace.find((item) => item.stepId === display.id).message, firstReply);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, { session_id: sessionId, user_message: firstMessage, respuesta_ia: "" });

  history[wait.id] = [secondMessage];
  const secondTurn = await drainHttpRequests();
  assert.equal(secondTurn.status, "finished");
  assert.equal(secondTurn.variables.session_id, sessionId);
  assert.equal(secondTurn.variables.user_message, secondMessage);
  assert.equal(secondTurn.variables.intencion, "consulta_reserva_existente");
  assert.equal(secondTurn.trace.at(-1).stepId, display.id);
  assert.equal(secondTurn.trace.at(-1).message, "Voy a revisar tu reserva.");
  assert.ok(secondTurn.trace.at(-1).matchedCondition);
  assert.equal(calls.filter(({ path }) => path === "/api/entryPoint").length, 1);
  assert.equal(calls.filter(({ path }) => path === "/api/chatExtractWithRespuestaIAHandler0").length, 2);
  assert.deepEqual(calls[2].body, { session_id: sessionId, user_message: secondMessage, respuesta_ia: firstReply });
  runner.dispose();
});
