import { getTargetFlowId } from "./flow-model.mjs";
import { getFlowHttpApi, isHttpApiStep } from "./flow-http.mjs";

export function mobileSimulationSessionId(testId) {
  if (typeof testId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(testId)) throw new Error("La prueba no tiene un identificador válido.");
  return `studio_${testId}_${globalThis.crypto.randomUUID()}`;
}

const pick = (value, fields) => Object.fromEntries(fields.filter((field) => Object.hasOwn(value, field)).map((field) => [field, value[field]]));
const stepFields = ["id", "name", "type", "message", "imageUrl", "color", "operation", "inputs", "outputs", "conditions", "defaultNextStepId",
  "waitForReply", "useCurrentMessage", "useCurrentMessageCondition", "description", "apiMode", "httpInputs", "httpOutputAliases", "errorNextStepId", "responseVariable", "statusVariable", "promptId", "preserveOutputsOnError"];
const apiFields = ["id", "name", "description", "scope", "request", "outputs"];
function cleanStep(step) {
  const result = pick(step, stepFields);
  if (Array.isArray(step.httpInputs)) result.httpInputs = step.httpInputs.map((input) => pick(input, ["name", "value", "objectVariables", "fallbackValue"]));
  return result;
}
const cleanApi = (api) => pick(api, apiFields);

// Minimize the browser request as well as the private snapshot; the server still validates it independently.
export function mobileTestPayload({ flowId, flows, genericApis = [] }) {
  const available = new Map(flows.map((flow) => [flow.id, flow]));
  if (!available.has(flowId)) throw new Error("El flujo que querés probar ya no está disponible.");
  const pending = [flowId];
  const selected = new Map();
  const genericIds = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (selected.has(id)) continue;
    const flow = available.get(id);
    if (!flow) throw new Error("El flujo tiene un enlace a otro flujo que no está disponible.");
    const stepMap = new Map(flow.steps.map((step) => [step.id, step]));
    const visited = new Set();
    const stepQueue = [flow.startStepId];
    while (stepQueue.length) {
      const stepId = stepQueue.pop();
      if (visited.has(stepId)) continue;
      const step = stepMap.get(stepId);
      if (!step) throw new Error("El flujo tiene un paso de destino que no está disponible.");
      visited.add(stepId);
      if (isHttpApiStep(step)) {
        const api = getFlowHttpApi(flow, step.operation, genericApis);
        if (api?.scope === "generic") genericIds.add(api.id);
      }
      for (const destination of [step.defaultNextStepId, step.errorNextStepId, ...(step.conditions || []).map((condition) => condition.nextStepId)]) {
        if (!destination) continue;
        const nextFlowId = getTargetFlowId(destination);
        if (nextFlowId !== null) pending.push(nextFlowId);
        else stepQueue.push(destination);
      }
    }
    const activeSteps = flow.steps.filter((step) => visited.has(step.id));
    const exclusiveIds = new Set(activeSteps.filter(isHttpApiStep).map((step) => step.operation));
    selected.set(id, {
      id: flow.id, name: flow.name, startStepId: flow.startStepId, steps: activeSteps.map(cleanStep),
      ...(Array.isArray(flow.prompts) ? { prompts: flow.prompts.map(({ id, scope }) => ({ id, scope })) } : {}),
      ...(Array.isArray(flow.variables) ? { variables: flow.variables.map(({ id, name, scope, stepId, type }) => ({ id, name, scope, stepId, type })) } : {}),
      ...(Array.isArray(flow.apis) ? { apis: flow.apis.filter((api) => !api.request || api.scope !== "exclusive" || exclusiveIds.has(api.id)).map(cleanApi) } : {}),
    });
  }
  return { flowId, flows: [...selected.values()], genericApis: genericApis.filter((api) => genericIds.has(api.id)).map(cleanApi) };
}
