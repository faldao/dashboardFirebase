import { getFlowHttpApi, httpStepOutputs, isHttpApiStep, validateHttpOutputMappings } from "./flow-http.mjs";
import { copyJson, resourceId } from "./model.mjs";

export function legacyHttpStepOutputs(step) {
  return httpStepOutputs(step, null);
}

export function hasLegacyHttpOutputs(step) {
  return Boolean((Array.isArray(step?.outputs) && step.outputs.length) ||
    (typeof step?.responseVariable === "string" && step.responseVariable.trim()) ||
    (typeof step?.statusVariable === "string" && step.statusVariable.trim()));
}

function organizedOutputs(step, api) {
  if (Array.isArray(step.outputs) && step.outputs.some((output) =>
    typeof output?.name !== "string" || !output.name.trim() || typeof output.value !== "string" || !output.value.trim())) {
    throw new Error("Completá el nombre y la ruta de cada salida anterior antes de organizarla.");
  }
  const effective = httpStepOutputs(step, api);
  const byName = new Map(effective.map((output) => [output.name.trim(), output]));
  const ids = new Set();
  const outputs = [...byName.values()].map((output, index) => {
    let id = output.id;
    if (typeof id !== "string" || !id || ["__proto__", "prototype", "constructor"].includes(id) || ids.has(id)) {
      const base = `salida-${index + 1}`;
      id = base;
      let sequence = 2;
      while (ids.has(id)) id = `${base}-${sequence++}`;
    }
    ids.add(id);
    return { ...copyJson(output), id, name: output.name.trim() };
  });
  const errors = validateHttpOutputMappings(outputs);
  if (errors.length) throw new Error(errors.join(" "));
  return outputs;
}

function privateApiId(flow, api, genericApis) {
  const used = new Set([
    ...(flow.apis ?? []).map((entry) => entry.id),
    ...genericApis.map((entry) => entry.id),
    ...flow.steps.map((step) => step.operation),
  ]);
  const base = `${api.id.slice(0, 55)}-paso-`;
  let candidate = `${base}${globalThis.crypto.randomUUID()}`;
  while (used.has(candidate)) candidate = `${base}${globalThis.crypto.randomUUID()}`;
  return resourceId(candidate);
}

export function organizeHttpStepOutputs(flow, stepId, genericApis = []) {
  const step = flow.steps.find((entry) => entry.id === stepId);
  if (!step || !isHttpApiStep(step)) throw new Error("Elegí un paso de solicitud HTTP.");
  if (!hasLegacyHttpOutputs(step)) return flow;

  const api = getFlowHttpApi(flow, step.operation, genericApis);
  if (!api) throw new Error("Elegí una API guardada antes de organizar sus salidas.");

  const outputs = organizedOutputs(step, api);
  const exclusive = api.scope === "exclusive" && flow.apis?.includes(api);
  const shared = flow.steps.some((entry) => entry.id !== stepId && isHttpApiStep(entry) && entry.operation === api.id);
  const derived = !exclusive || shared;
  const organizedApi = {
    ...copyJson(api),
    ...(derived ? { id: privateApiId(flow, api, genericApis), name: `${api.name || api.id} · ${step.name || "Paso"}` } : {}),
    scope: "exclusive",
    outputs,
  };
  const { responseVariable, statusVariable, ...definition } = step;
  const organizedStep = { ...definition, operation: organizedApi.id, outputs: [], httpOutputAliases: {} };
  const apis = derived ? [...(flow.apis ?? []), organizedApi] : flow.apis.map((entry) => entry === api ? organizedApi : entry);

  return {
    ...flow,
    apis,
    steps: flow.steps.map((entry) => entry.id === stepId ? organizedStep : entry),
  };
}
