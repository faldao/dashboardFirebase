import assert from "node:assert/strict";
import test from "node:test";
import { createFlow, createStep } from "../lib/studio/flow-model.mjs";
import { createHttpApiConfig } from "../lib/studio/http-api.mjs";
import { resolveHttpStepInputs } from "../lib/studio/flow-http.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";

test("las entradas opcionales conservan el tipo y usan su valor inicial sin advertir variables ausentes", () => {
  const api = { id: "turn", scope: "exclusive", request: {
    ...createHttpApiConfig(), method: "POST", url: "https://example.test/turn", bodyFormat: "json",
    body: '{"previous":"{{previous}}","data":{{data}},"flag":{{flag}},"count":{{count}}}',
  } };
  const step = { ...createStep("api"), apiMode: "http", operation: api.id, httpInputs: [
    { name: "previous", value: "{{respuesta_asistencia}}", fallbackValue: "" },
    { name: "data", value: "{{datos_asistencia}}", fallbackValue: {} },
    { name: "flag", fallbackValue: true },
    { name: "count", fallbackValue: 1 },
  ] };
  const flow = { ...createFlow(), startStepId: step.id, steps: [step], apis: [api] };
  const waiting = simulateFlow({ flow, sessionId: "one-session" });
  assert.deepEqual(waiting.trace[0].inputs, { previous: "", data: {}, flag: true, count: 1 });
  assert.deepEqual(waiting.trace[0].missingVariables, []);
  const values = { respuesta_asistencia: "¿A qué hora llegás?", datos_asistencia: { arrival_time: "18:00" }, flag: false, count: 0 };
  assert.deepEqual(resolveHttpStepInputs(step, api, (name) => values[name]), {
    previous: "¿A qué hora llegás?", data: { arrival_time: "18:00" }, flag: false, count: 0,
  });
  const first = resolveHttpStepInputs(step, api, () => null);
  first.data.changed = true;
  assert.deepEqual(resolveHttpStepInputs(step, api, () => undefined).data, {});
});
