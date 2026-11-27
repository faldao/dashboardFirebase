import assert from "node:assert/strict";
import test from "node:test";
import { createFlow, createStep, getPredecessors, removeFlowStep, validateFlow } from "../lib/studio/flow-model.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";
import { flowVariableOptions, httpApiUsedBy, validateHttpOutputMappings } from "../lib/studio/flow-http.mjs";
import { createHttpApiConfig } from "../lib/studio/http-api.mjs";

function setup() {
  const flow = createFlow();
  const [question] = flow.steps;
  const api = {
    id: "reservas", name: "Ubicar reserva", scope: "generic",
    request: { ...createHttpApiConfig(), url: "https://api.example.com/reserva/{{codigo}}" },
  };
  const fallback = { ...createStep(), name: "Sin coincidencia", message: "Revisemos tu código." };
  const matched = { ...createStep(), name: "Coincide", message: "Encontré la reserva de {{huesped.nombre}}." };
  const error = { ...createStep(), name: "Fallo", message: "Hubo un error ({{estado_http}})." };
  const request = {
    ...createStep("api"), apiMode: "http", operation: api.id, responseVariable: "respuesta_api", statusVariable: "estado_http",
    outputs: [{ id: "nombre", name: "huesped.nombre", value: "respuesta.reserva.nombre" }],
    conditions: [{ id: "por-nombre", variable: "huesped.nombre", operator: "equals", value: "Mariela", nextStepId: matched.id }],
    defaultNextStepId: fallback.id, errorNextStepId: error.id,
  };
  flow.steps = [
    { ...question, message: "Decime tu código.", outputs: [{ id: "reply", name: "codigo", value: "reply" }], defaultNextStepId: request.id },
    request, fallback, matched, error,
  ];
  const stepsInputs = { [question.id]: "A/42 B" };
  return { flow, genericApis: [api], stepsInputs, request, matched, fallback, error };
}

test("el flujo entrega al ejecutor las variables de la solicitud y evalúa las condiciones con sus salidas", () => {
  const { flow, genericApis, stepsInputs, request, matched } = setup();
  assert.deepEqual(validateFlow(flow, [], genericApis), []);
  const waiting = simulateFlow({ flow, genericApis, stepsInputs });
  assert.equal(waiting.trace.at(-1).awaitingInput, "http");
  assert.deepEqual(waiting.trace.at(-1).inputs, { codigo: "A/42 B" });

  const body = { reserva: { nombre: "Mariela" }, pagado: false };
  const result = simulateFlow({ flow, genericApis, stepsInputs: { ...stepsInputs, [request.id]: { status: 200, body } } });
  assert.equal(result.status, "finished");
  assert.equal(result.trace[1].matchedCondition, "por-nombre");
  assert.equal(result.trace.at(-1).stepId, matched.id);
  assert.equal(result.trace.at(-1).message, "Encontré la reserva de Mariela.");
  assert.equal(result.variables.huesped.nombre, "Mariela");
  assert.equal(result.variables.estado_http, 200);
  assert.deepEqual(result.variables.respuesta_api, body);
});

test("usa 2xx como éxito, muestra código y enruta HTTP y fallos de red por error", () => {
  const { flow, genericApis, stepsInputs, request, fallback, error } = setup();
  for (const [status, body, target] of [[204, null, fallback], [400, { reserva: { nombre: "Mariela" } }, error], [null, null, error]]) {
    const result = simulateFlow({ flow, genericApis, stepsInputs: { ...stepsInputs, [request.id]: { status, body } } });
    assert.equal(result.trace.at(-1).stepId, target.id);
    assert.equal(result.variables.estado_http, status);
    assert.equal(result.trace[1].matchedCondition, null);
  }
});

test("reconoce el destino de error en la navegación y conserva APIs exclusivas dentro de su flujo", () => {
  const { flow, genericApis, request, error } = setup();
  const exclusive = { ...genericApis[0], scope: "exclusive" };
  const configured = { ...flow, apis: [exclusive] };
  assert.deepEqual(validateFlow(configured), []);
  assert.deepEqual(getPredecessors(configured, error.id).map(({ id }) => id), [request.id]);
  const removed = removeFlowStep(configured, error.id);
  assert.equal(removed.steps.find((step) => step.id === request.id).errorNextStepId, "");
  assert.equal(httpApiUsedBy(configured, exclusive.id, "generic"), false);
  assert.equal(httpApiUsedBy({ ...removed, versions: [{ snapshot: flow }] }, exclusive.id, "generic"), true);
  assert.match(validateFlow(flow).join(" "), /necesita una solicitud HTTP guardada/);
});

test("una API genérica usa entradas asignadas por paso y publica salidas tipadas en el flujo", () => {
  const { flow, genericApis, stepsInputs, request, matched } = setup();
  const [api] = genericApis;
  api.request.url = "https://api.example.com/reservas/{{bookingCode}}";
  api.outputs = [
    { id: "name", source: "body", path: '$["respuesta.v2"].reservas[0].nombre', name: "titular", type: "text", missing: "clear" },
    { id: "limit", source: "header", path: "X-Limit", name: "limite", type: "number", missing: "null" },
    { id: "body", source: "body", path: '$["respuesta.v2"].reservas', name: "reservas", type: "json", missing: "clear" },
    { id: "http", source: "status", path: "", name: "resultado_http", type: "text", missing: "null" },
  ];
  Object.assign(request, { httpInputs: [{ name: "bookingCode", value: "{{codigo}}" }],
    httpOutputAliases: { name: "huesped.nombre" }, outputs: [] });
  assert.deepEqual(validateFlow(flow, [], genericApis), []);
  const waiting = simulateFlow({ flow, genericApis, stepsInputs });
  assert.deepEqual(waiting.trace.at(-1).inputs, { bookingCode: "A/42 B" });

  const body = { "respuesta.v2": { reservas: [{ nombre: "Mariela" }] } };
  const response = { status: 201, headers: { "x-LIMIT": "23" }, body };
  const result = simulateFlow({ flow, genericApis, stepsInputs: { ...stepsInputs, [request.id]: response } });
  assert.equal(result.trace.at(-1).stepId, matched.id);
  assert.equal(result.trace.filter(({ operation }) => operation).length, 1);
  assert.deepEqual(result.variables.reservas, [{ nombre: "Mariela" }]);
  assert.equal(result.variables.limite, 23);
  assert.equal(result.variables.resultado_http, "201");
  assert.equal(flowVariableOptions(flow, genericApis).find((item) => item.name === "huesped.nombre").group, "Salidas de APIs");
});

test("los campos ausentes limpian valores de visitas anteriores y admiten guardar null", () => {
  const { flow, genericApis, request } = setup();
  request.conditions[0].nextStepId = request.id;
  genericApis[0].outputs = [
    { id: "pending", source: "body", path: "pagado", name: "pago", type: "boolean", missing: "clear" },
    { id: "header", source: "header", path: "x-token-status", name: "estado", type: "text", missing: "null" },
  ];
  const responses = [
    { status: 200, body: { reserva: { nombre: "Mariela" }, pagado: "false" }, headers: { "x-token-status": "present" } },
    { status: 204, body: null },
  ];
  const result = simulateFlow({ flow, genericApis, stepInputHistory: { [flow.startStepId]: ["código"], [request.id]: responses } });
  assert.equal(result.trace[1].outputs.pago, false);
  assert.equal(result.variables.pago, undefined);
  assert.equal(result.variables.estado, null);
  assert.equal(result.variables.huesped.nombre, undefined);
  assert.notEqual(validateHttpOutputMappings([{ ...genericApis[0].outputs[0], path: "items[].id" }]).length, 0);
});
