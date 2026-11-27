import { resourceId } from "./model.mjs";
import { getFlowHttpApi, httpStepOutputs, isHttpApiStep, validateHttpOutputMappings, validateHttpObjectVariables } from "./flow-http.mjs";
import { validateHttpApiConfig } from "./http-api.mjs";
import { isNewReservationStep } from './new-reservation-logic.mjs';

export const FLOW_STEP_TYPES = ["whatsapp", "api", "image"];
export const FLOW_STEP_LABELS = { whatsapp: "Mensaje · WhatsApp", api: "Ejecutar API", image: "Imagen · WhatsApp" };
export const FLOW_CONDITION_OPERATORS = [
  "equals",
  "not_equals",
  "contains",
  "exists",
  "not_exists",
  "greater_than",
  "less_than",
];

export function getTargetFlowId(target) {
  return typeof target === "string" && target.startsWith("flow:") ? target.slice(5) : null;
}

function newId() {
  return globalThis.crypto.randomUUID();
}

export function createBinding() {
  return { id: newId(), name: "", value: "" };
}

export function createCondition() {
  return {
    id: newId(),
    variable: "",
    operator: "equals",
    value: "",
    nextStepId: "",
  };
}

export function createStep(type = "whatsapp") {
  return {
    id: newId(),
    name: type === "api" ? "Ejecutar API" : type === "image" ? "Enviar imagen" : "Enviar mensaje",
    type,
    message: "",
    imageUrl: "",
    color: "",
    operation: "",
    inputs: [],
    outputs: [],
    conditions: [],
    defaultNextStepId: "",
  };
}

export function isFlowImageUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function createFlow() {
  const step = createStep();
  return { id: newId(), name: "Flujo nuevo", startStepId: step.id, steps: [step] };
}

export function waitsForGuestMessage(step) {
  if (step?.type !== "whatsapp") return false;
  if (typeof step.waitForReply === "boolean") return step.waitForReply;
  return Array.isArray(step.outputs) && step.outputs.some((binding) => binding?.value === "reply");
}

function targets(step) {
  const conditions = Array.isArray(step.conditions) ? step.conditions : [];
  return [step.defaultNextStepId, ...conditions.map((condition) => condition?.nextStepId),
    ...(isHttpApiStep(step) ? [step.errorNextStepId] : [])];
}

export function getPredecessors(flow, stepId, allFlows = []) {
  if (!stepId) return [];
  const isStart = flow.startStepId === stepId;
  const sources = isStart ? [flow, ...allFlows.filter((source) => source.id !== flow.id)] : [flow];
  return sources.flatMap((source) => {
    if (!Array.isArray(source.steps)) return [];
    return source.steps.filter((step) => targets(step).some((target) => (
      (source.id === flow.id && target === stepId) ||
      (isStart && getTargetFlowId(target) === flow.id)
    ))).map((step) => ({ ...step, flowId: source.id, flowName: source.name }));
  });
}

export function removeFlowStep(flow, stepId) {
  const steps = flow.steps.filter((step) => step.id !== stepId).map((step) => ({
    ...step,
    defaultNextStepId: step.defaultNextStepId === stepId ? "" : step.defaultNextStepId,
    ...(step.errorNextStepId === stepId ? { errorNextStepId: "" } : {}),
    conditions: step.conditions.map((condition) => condition.nextStepId === stepId
      ? { ...condition, nextStepId: "" }
      : condition),
  }));
  return {
    ...flow,
    steps,
    startStepId: flow.startStepId === stepId ? steps[0]?.id ?? "" : flow.startStepId,
    ...(Array.isArray(flow.variables) ? {
      variables: flow.variables.filter((variable) => variable.scope !== "step" || variable.stepId !== stepId),
    } : {}),
  };
}

function hasText(value) {
  return typeof value === "string" && Boolean(value.trim());
}

function hasValue(value) {
  return hasText(value) || typeof value === "boolean" || Number.isFinite(value);
}

function validId(value) {
  if (!hasText(value)) return false;
  try {
    return resourceId(value) === value;
  } catch {
    return false;
  }
}

function validateEntries(entries, label, errors, validateEntry) {
  if (!Array.isArray(entries)) {
    errors.push(`${label} deben ser una lista.`);
    return;
  }

  const ids = new Set();
  entries.forEach((entry, index) => {
    const entryLabel = `${label}, fila ${index + 1}`;
    if (!validId(entry?.id) || ids.has(entry.id)) {
      errors.push(`${entryLabel} tiene un identificador inválido o repetido.`);
      return;
    }
    ids.add(entry.id);
    validateEntry(entry, entryLabel);
  });
}

function validateBindings(bindings, label, errors) {
  const names = new Set();
  validateEntries(bindings, label, errors, (binding, entryLabel) => {
    if (!hasText(binding.name) || !hasValue(binding.value)) {
      errors.push(`${entryLabel} necesita un nombre y un valor.`);
    }
    if (hasText(binding.name)) {
      const name = binding.name.trim();
      if (names.has(name)) errors.push(`${entryLabel} repite el nombre «${name}».`);
      names.add(name);
    }
  });
}

function reachableSteps(steps, startStepId) {
  const visited = new Set();
  const remaining = [startStepId];
  while (remaining.length > 0) {
    const current = remaining.pop();
    if (visited.has(current) || !steps.has(current)) continue;
    visited.add(current);
    remaining.push(...targets(steps.get(current)));
  }
  return visited;
}

export function validateFlow(flow, allFlows = [], genericApis = []) {
  const errors = [];
  if (!validId(flow?.id)) errors.push("El flujo necesita un identificador válido.");
  if (!hasText(flow?.name)) errors.push("Poné un nombre al flujo.");
  if (!Array.isArray(flow?.steps) || flow.steps.length === 0) {
    errors.push("Agregá al menos un paso.");
    return errors;
  }

  const steps = new Map();
  for (const step of flow.steps) {
    if (validId(step?.id) && !steps.has(step.id)) steps.set(step.id, step);
  }
  const flows = new Map(allFlows.map((source) => [source.id, source]));
  flows.set(flow.id, flow);

  if (!steps.has(flow.startStepId)) errors.push("Elegí un paso inicial válido.");
  const validateTarget = (target, label) => {
    const targetFlowId = getTargetFlowId(target);
    if (targetFlowId !== null) {
      const destination = flows.get(targetFlowId);
      if (!Array.isArray(destination?.steps) ||
          !destination.steps.some((step) => step?.id === destination.startStepId)) {
        errors.push(`${label} apunta a un flujo que no existe o no tiene un paso inicial.`);
      }
      return;
    }
    if (target !== "" && !steps.has(target)) {
      errors.push(`${label} apunta a un paso que no existe.`);
    }
  };

  validateEntries(flow.steps, "Los pasos", errors, (step, entryLabel) => {
    const name = hasText(step.name) ? `«${step.name.trim()}»` : "";
    const label = name ? `El paso ${name}` : entryLabel;
    const context = name ? `del paso ${name}` : "del paso sin nombre";
    const http = isHttpApiStep(step);
    if (step.type === 'api' && step.apiMode === 'local' && !isNewReservationStep(step)) errors.push(`${label} necesita una operación local disponible.`);
    if (isNewReservationStep(step) && !['enter','resume','input','result','error'].includes(step.inputs?.find(binding=>binding.name==='action')?.value)) errors.push(`${label} necesita una acción local válida.`);
    if (!hasText(step.name)) errors.push(`${label} necesita un nombre.`);
    if (!FLOW_STEP_TYPES.includes(step.type)) errors.push(`${label} necesita un tipo válido.`);
    const receivesReply = waitsForGuestMessage(step);
    if (step.type === "whatsapp" && !hasText(step.message) && !receivesReply) {
      errors.push(`${label} necesita un mensaje de WhatsApp o esperar una respuesta del huésped.`);
    }
    if (step.type === "api" && !hasText(step.operation)) {
      errors.push(`${label} necesita una operación de API.`);
    }
    if (step.type === "image" && !isFlowImageUrl(step.imageUrl)) {
      errors.push(`${label} necesita una URL HTTPS válida para la imagen.`);
    }

    for (const [kind, value] of [["prompts", step.promptId], ["apis", http ? null : step.operation]]) {
      if (!hasText(value)) continue;
      const owner = allFlows.find((source) => source.id !== flow.id &&
        source[kind]?.some((resource) => resource.id === value.trim() && resource.scope === "exclusive" &&
          (kind !== "apis" || !resource.request)));
      if (owner) errors.push(`${label} usa «${value.trim()}», que pertenece exclusivamente al flujo «${owner.name || "Sin nombre"}».`);
    }

    if (http) {
      const api = getFlowHttpApi(flow, step.operation, genericApis);
      if (!api) errors.push(`${label} necesita una solicitud HTTP guardada.`);
      else errors.push(...validateHttpApiConfig(api.request).map((problem) => `${label}: ${problem}`));
      if (api?.outputs !== undefined) errors.push(...validateHttpOutputMappings(api.outputs).map((problem) => `${label}: ${problem}`));
      errors.push(...validateHttpOutputMappings(httpStepOutputs(step, api)).map((problem) => `${label}: ${problem}`));
      for (const binding of Array.isArray(step.httpInputs) ? step.httpInputs : []) {
        if (binding?.objectVariables !== undefined) errors.push(...validateHttpObjectVariables(binding.objectVariables).map((problem) => `${label}: ${problem}`));
      }
      if (Array.isArray(step.outputs) && step.outputs.some((binding) => typeof binding?.value !== "string")) {
        errors.push(`${label} necesita rutas de respuesta expresadas como texto.`);
      }
      validateTarget(step.errorNextStepId ?? "", `La salida de error ${context}`);
    } else {
      validateBindings(step.inputs, `Las entradas ${context}`, errors);
    }
    if (step.type !== "whatsapp" || waitsForGuestMessage(step)) {
      validateBindings(step.outputs, `Las salidas ${context}`, errors);
    }
    validateEntries(step.conditions, `Las condiciones ${context}`, errors, (condition, conditionLabel) => {
      if (!hasText(condition.variable)) errors.push(`${conditionLabel} necesita una variable.`);
      if (!FLOW_CONDITION_OPERATORS.includes(condition.operator)) {
        errors.push(`${conditionLabel} necesita un operador válido.`);
      } else if (!["exists", "not_exists"].includes(condition.operator) && !hasValue(condition.value)) {
        errors.push(`${conditionLabel} necesita un valor para comparar.`);
      }
      validateTarget(condition.nextStepId, conditionLabel);
    });
    validateTarget(step.defaultNextStepId, `La salida por defecto ${context}`);
  });

  if (steps.has(flow.startStepId)) {
    const reachable = reachableSteps(steps, flow.startStepId);
    for (const [id, step] of steps) {
      if (!reachable.has(id)) {
        errors.push(`El paso «${hasText(step.name) ? step.name.trim() : id}» no tiene un camino desde el inicio.`);
      }
    }
  }
  return errors;
}
