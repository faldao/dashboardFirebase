import assert from "node:assert/strict";
import test from "node:test";
import { getFlowHttpApi, httpStepOutputs, resolveHttpStepOutputs } from "../lib/studio/flow-http.mjs";
import { hasLegacyHttpOutputs, legacyHttpStepOutputs, organizeHttpStepOutputs } from "../lib/studio/flow-http-ownership.mjs";
import { createHttpApiConfig } from "../lib/studio/http-api.mjs";

function fixture(scope = "exclusive") {
  const api = {
    id: "consultar", name: "Consultar reserva", scope,
    request: { ...createHttpApiConfig(), url: "https://api.example.com/reserva", authType: "bearer", credentialId: "credencial-1" },
    outputs: [
      { id: "name", name: "titular", source: "body", path: "reserva.nombre", type: "text", missing: "clear" },
      { id: "code", name: "codigo", source: "header", path: "x-reserva", type: "number", missing: "null" },
    ],
  };
  const step = {
    id: "consultar-paso", type: "api", apiMode: "http", operation: api.id, name: "Identificar reserva",
    outputs: [{ id: "name", name: "huesped.nombre", value: "respuesta.titular.nombre" }],
    responseVariable: "respuesta_completa", statusVariable: "codigo_http",
    httpOutputAliases: { name: "huesped.nombre", code: "reserva.codigo" },
    httpInputs: [{ name: "reserva", value: "{{reserva_id}}" }],
    conditions: [{ id: "ok", variable: "codigo_http", operator: "equals", value: 200, nextStepId: "siguiente" }],
    defaultNextStepId: "siguiente", errorNextStepId: "fallo",
  };
  const flow = { id: "recepcion", name: "Recepción", steps: [step], apis: scope === "exclusive" ? [api] : [{ id: api.id, scope }] };
  const genericApis = scope === "generic" ? [api] : [];
  const response = { status: 200, body: { titular: { nombre: "Mariela" }, reserva: { nombre: "Otro" } }, headers: { "x-reserva": "42" } };
  return { api, step, flow, genericApis, response };
}

test("organiza las rutas heredadas en la API exclusiva conservando las salidas efectivas y la configuración del paso", () => {
  const { api, step, flow, genericApis, response } = fixture();
  const before = structuredClone(flow);
  const expected = resolveHttpStepOutputs(step, api, response);
  const archived = structuredClone(flow);
  flow.versions = [{ number: 1, snapshot: archived }];

  assert.equal(hasLegacyHttpOutputs(step), true);
  assert.equal(legacyHttpStepOutputs(step).length, 3);
  const next = organizeHttpStepOutputs(flow, step.id, genericApis);
  const nextStep = next.steps[0];
  const nextApi = getFlowHttpApi(next, nextStep.operation, genericApis);

  assert.equal(next.id, flow.id);
  assert.equal(nextStep.id, step.id);
  assert.equal(nextApi.id, api.id);
  assert.deepEqual(resolveHttpStepOutputs(nextStep, nextApi, response), expected);
  assert.equal(hasLegacyHttpOutputs(nextStep), false);
  assert.deepEqual(nextStep.outputs, []);
  assert.equal(Object.hasOwn(nextStep, "responseVariable"), false);
  assert.equal(Object.hasOwn(nextStep, "statusVariable"), false);
  assert.deepEqual(nextStep.conditions, step.conditions);
  assert.deepEqual(nextStep.httpInputs, step.httpInputs);
  assert.equal(nextStep.errorNextStepId, step.errorNextStepId);
  assert.deepEqual(nextApi.request, api.request);
  assert.equal(next.versions, flow.versions);
  assert.deepEqual(next.versions[0].snapshot, archived);
  assert.deepEqual({ ...flow, versions: undefined }, { ...before, versions: undefined });
  assert.equal(organizeHttpStepOutputs(next, step.id, genericApis), next);
});

test("una API genérica produce una variante exclusiva que conserva la definición global y otros pasos", () => {
  const { api, step, flow, genericApis, response } = fixture("generic");
  const other = { ...step, id: "otro-paso", name: "Segunda consulta", outputs: [], responseVariable: "", statusVariable: "" };
  flow.steps.push(other);
  flow.apis.push({ id: "consultar-paso", scope: "exclusive" });
  const originalApi = structuredClone(api);
  const next = organizeHttpStepOutputs(flow, step.id, genericApis);
  const nextStep = next.steps[0];
  const nextApi = getFlowHttpApi(next, nextStep.operation, genericApis);

  assert.match(nextApi.id, /^consultar-paso-[0-9a-f-]{36}$/u);
  assert.equal(nextApi.scope, "exclusive");
  assert.equal(nextApi.name, "Consultar reserva · Identificar reserva");
  assert.deepEqual(resolveHttpStepOutputs(nextStep, nextApi, response), resolveHttpStepOutputs(step, api, response));
  assert.equal(next.steps[1], other);
  assert.deepEqual(api, originalApi);
  assert.equal(getFlowHttpApi(next, other.operation, genericApis), api);
});

test("una API exclusiva compartida por varios pasos se conserva al organizar uno", () => {
  const { api, step, flow, response } = fixture();
  const other = { ...step, id: "segundo-paso", outputs: [], responseVariable: "", statusVariable: "" };
  flow.steps.push(other);
  const next = organizeHttpStepOutputs(flow, step.id);
  const nextStep = next.steps[0];
  const nextApi = getFlowHttpApi(next, nextStep.operation);

  assert.notEqual(nextApi.id, api.id);
  assert.equal(next.apis[0], api);
  assert.equal(next.steps[1], other);
  assert.deepEqual(resolveHttpStepOutputs(nextStep, nextApi, response), resolveHttpStepOutputs(step, api, response));
});

test("resuelve colisiones de IDs y conserva la precedencia de una salida antigua por nombre", () => {
  const { api, step, flow, response } = fixture();
  api.outputs.push({ id: "http:status", name: "otro_estado", source: "body", path: "estado", type: "text", missing: "clear" });
  step.outputs.push({ id: "http:status", name: "reserva.codigo", value: "respuesta.codigo" });
  response.body.codigo = 7;
  const next = organizeHttpStepOutputs(flow, step.id);
  const nextStep = next.steps[0];
  const nextApi = getFlowHttpApi(next, nextStep.operation);
  assert.equal(new Set(nextApi.outputs.map(({ id }) => id)).size, nextApi.outputs.length);
  assert.equal(httpStepOutputs(nextStep, nextApi).length, nextApi.outputs.length);
  assert.deepEqual(resolveHttpStepOutputs(nextStep, nextApi, response), resolveHttpStepOutputs(step, api, response));
});

test("rechaza operaciones sin API y mapeos inválidos antes de cambiar el borrador", () => {
  const { step, flow } = fixture();
  assert.throws(() => organizeHttpStepOutputs({ ...flow, apis: [] }, step.id), /API guardada/);
  assert.throws(() => organizeHttpStepOutputs(flow, "inexistente"), /paso de solicitud HTTP/);
  step.outputs.push({ id: "incompleto", name: "", value: "" });
  assert.equal(hasLegacyHttpOutputs(step), true);
  assert.throws(() => organizeHttpStepOutputs(flow, step.id), /Completá el nombre y la ruta/);
  step.outputs.pop();
  step.outputs[0].name = "__proto__.nombre";
  assert.throws(() => organizeHttpStepOutputs(flow, step.id), /variable de destino válida/);
});
