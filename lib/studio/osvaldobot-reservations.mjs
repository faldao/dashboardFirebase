import { createCondition, createStep } from "./flow-model.mjs";
import { getFlowHttpApi, isHttpApiStep, isHttpOutputVariable } from "./flow-http.mjs";
import { canSaveFlowVersion, publishFlowVersion } from "./flow-versions.mjs";
import { createReservationIdentificationFlow, RESERVATION_IDENTIFICATION_FLOW_KEY, upgradeReservationIdentificationFlow } from "./reservation-identification-flow.mjs";

export const OSVALDOBOT_FLOW_ID = "8d47f880-bc1e-4b4b-a349-34a5f7f9c24c";
export const OSVALDOBOT_RESERVATION_INTENTION = "consulta_reserva_existente";
export const OSVALDOBOT_HANDOFF_VERSION = 1;
const DEFAULT_VARIABLES = { intention: "intencion_handler0", reply: "respuesta_handler0" };
const bodyPath = (path) => typeof path === "string" ? path.trim().replace(/^respuesta\./u, "").replace(/^\$\.?/u, "") : "";
export const RESERVATION_HANDOFF_OBJECT_VARIABLES = {
  sources: ["datos_reserva", "datos_huesped", "datos_handler0"],
  fields: {
    guest_name: ["nombre_titular", "nombre_huesped", "nombre_contacto", "nombre"],
    arrival_date: ["fecha_ingreso", "fechaIngreso", "checkin"],
    property: ["propiedad_id", "propiedad", "alojamiento"],
    phone: ["telefono", "phone", "telefono_huesped"],
    email: ["email", "correo", "mail"],
  },
};

function backup(flow, now) {
  return canSaveFlowVersion(flow) ? publishFlowVersion(flow, { activate: false, now }) : flow;
}

function isHandler0(api, options) {
  if (!api?.request) return false;
  try {
    const url = new URL(api.request.url);
    return (options.backendOrigins || ["https://viproomertest5.vercel.app"]).includes(url.origin) &&
      /\/api\/chatExtractWithRespuestaIAHandler0(?:\.(?:js|mjs))?\/?$/u.test(url.pathname);
  } catch { return false; }
}

function addOutput(api, path, name) {
  const existing = (api.outputs || []).find((mapping) => mapping.name === name);
  if (existing) {
    if (existing.source !== "body" || bodyPath(existing.path) !== bodyPath(path)) {
      throw new Error(`La variable ${name} ya recibe otro dato. Revisá el mapeo antes de conectar Osvaldobot.`);
    }
    return { api, mapping: existing };
  }
  const mapping = { id: globalThis.crypto.randomUUID(), source: "body", path, name, type: "text", missing: "null" };
  return { api: { ...api, outputs: [...(api.outputs || []), mapping] }, mapping };
}

function addHandoffEntry(flow, variables, options) {
  const identifyApi = flow.apis?.find((api) => {
    try { return new URL(api.request?.url).pathname === "/api/identifyReservation"; } catch { return false; }
  });
  const start = flow.steps?.find((step) => step.id === flow.startStepId);
  const identify = flow.steps?.find((step) => isHttpApiStep(step) && step.operation === identifyApi?.id);
  if (!identifyApi || !start || start.type !== "whatsapp" || !identify) {
    throw new Error("El flujo de búsqueda fue personalizado y no se pudo configurar su entrada automáticamente.");
  }
  const handoff = {
    ...createStep("api"), name: "Buscar con el contexto de Osvaldobot", color: "#2563eb", apiMode: "http", operation: identifyApi.id,
    promptId: "RESERVATION_IDENTIFICATION",
    httpInputs: [
      { name: "respuesta_previa", value: `{{${variables.reply}}}` },
      { name: "datos_previos", objectVariables: {
        ...RESERVATION_HANDOFF_OBJECT_VARIABLES,
        sources: options.dataVariable ? [options.dataVariable, ...RESERVATION_HANDOFF_OBJECT_VARIABLES.sources.filter((name) => name !== options.dataVariable)] : [...RESERVATION_HANDOFF_OBJECT_VARIABLES.sources],
      } },
    ],
    conditions: identify.conditions.map((condition) => ({ ...condition, id: globalThis.crypto.randomUUID() })),
    defaultNextStepId: identify.defaultNextStepId, errorNextStepId: identify.errorNextStepId,
  };
  return {
    ...flow,
    steps: [...flow.steps.map((step) => step.id === start.id ? {
      ...step, waitForReply: true, useCurrentMessage: true,
      conditions: [{ ...createCondition(), variable: variables.intention, value: OSVALDOBOT_RESERVATION_INTENTION, nextStepId: handoff.id }, ...(step.conditions || [])],
    } : step), handoff],
  };
}

/** Pure, ID-targeted migration. The caller persists `flows` only after `changed` is true. */
export function configureOsvaldobotReservationHandoff(flows, options = {}) {
  const unchanged = (warning) => ({ flows, changed: false, warnings: warning ? [warning] : [] });
  if (!Array.isArray(flows)) throw new TypeError("Los flujos deben ser una lista.");
  const source = flows.find((flow) => flow?.id === OSVALDOBOT_FLOW_ID);
  if (!source) return unchanged();
  if (source.reservationHandoff?.version === OSVALDOBOT_HANDOFF_VERSION) return unchanged();
  const variables = { ...DEFAULT_VARIABLES, ...options.variables };
  if (!Object.values(variables).every(isHttpOutputVariable)) return unchanged("Los nombres de las variables de transferencia no son válidos.");
  const genericApis = options.genericApis || [];
  const handlerSteps = (source.steps || []).filter((step) => isHttpApiStep(step) && isHandler0(getFlowHttpApi(source, step.operation, genericApis), options));
  if (!handlerSteps.length) return unchanged("Osvaldobot no tiene una API HANDLER0 reconocida. Su configuración se conservó.");

  try {
    const targets = flows.filter((flow) => options.targetFlowId ? flow.id === options.targetFlowId : flow.exampleKey === RESERVATION_IDENTIFICATION_FLOW_KEY);
    if (targets.length > 1) return unchanged("Hay varios flujos de búsqueda. Elegí el destino antes de conectar Osvaldobot.");
    const originalTarget = targets[0];
    let target = originalTarget ? upgradeReservationIdentificationFlow(originalTarget, { backup: false }) : createReservationIdentificationFlow(options);
    if (target.reservationIntegrationVersion !== 2) return unchanged("El flujo de búsqueda fue personalizado. Revisá su conexión antes de actualizarlo.");
    target = addHandoffEntry(target, variables, options);
    const now = options.now ?? Date.now();
    if (originalTarget) target = { ...target, versions: backup(originalTarget, now).versions, productionVersion: originalTarget.productionVersion };

    let apis = [...(source.apis || [])];
    const configured = new Map();
    for (const step of handlerSteps) {
      if (configured.has(step.operation)) continue;
      const original = getFlowHttpApi(source, step.operation, genericApis);
      let api = original.scope === "exclusive" && apis.includes(original) ? original : { ...original, id: globalThis.crypto.randomUUID(), scope: "exclusive" };
      const intent = addOutput(api, "$.intencion", variables.intention);
      const reply = addOutput(intent.api, "$.respuesta_ia", variables.reply);
      api = reply.api;
      apis = api.id === original.id ? apis.map((entry) => entry.id === original.id ? api : entry) : [...apis, api];
      configured.set(step.operation, { original, api, intentMapping: intent.mapping, replyMapping: reply.mapping });
    }
    const handlerIds = new Set(handlerSteps.map((step) => step.id));
    const steps = source.steps.map((step) => {
      if (!handlerIds.has(step.id)) return step;
      const { original, api, intentMapping, replyMapping } = configured.get(step.operation);
      for (const mapping of [intentMapping, replyMapping]) {
        if (step.httpOutputAliases?.[mapping.id] && step.httpOutputAliases[mapping.id] !== mapping.name ||
            step.outputs?.some((entry) => entry.name === mapping.name && bodyPath(entry.value) !== bodyPath(mapping.path)) ||
            [step.responseVariable?.trim(), step.statusVariable?.trim()].includes(mapping.name)) {
          throw new Error(`El paso ${step.name} tiene un mapeo propio de ${mapping.name}. Su configuración se conservó.`);
        }
      }
      const intentVariables = new Set([variables.intention,
        ...(original.outputs || []).filter((mapping) => mapping.source === "body" && bodyPath(mapping.path) === "intencion")
          .map((mapping) => step.httpOutputAliases?.[mapping.id] || mapping.name),
        ...(step.outputs || []).filter((mapping) => ["intencion", "$.intencion", "respuesta.intencion"].includes(mapping.value)).map((mapping) => mapping.name),
      ]);
      const previousRoute = (step.conditions || []).find((condition) => condition.operator === "equals" &&
        condition.value === OSVALDOBOT_RESERVATION_INTENTION && intentVariables.has(condition.variable));
      const conditions = (step.conditions || []).filter((condition) => !(condition.operator === "equals" &&
        condition.value === OSVALDOBOT_RESERVATION_INTENTION && intentVariables.has(condition.variable)));
      return { ...step, operation: api.id, conditions: [{ ...(previousRoute || createCondition()),
        variable: variables.intention, operator: "equals", value: OSVALDOBOT_RESERVATION_INTENTION, nextStepId: `flow:${target.id}` }, ...conditions] };
    });
    const patched = {
      ...backup(source, now), apis, steps,
      reservationHandoff: { version: OSVALDOBOT_HANDOFF_VERSION, targetFlowId: target.id, variables },
    };
    return {
      flows: [...flows.map((flow) => flow.id === source.id ? patched : originalTarget && flow.id === originalTarget.id ? target : flow), ...(originalTarget ? [] : [target])],
      changed: true, warnings: [], sourceFlowId: source.id, targetFlowId: target.id,
    };
  } catch (error) {
    return unchanged(error.message || "No se pudo conectar Osvaldobot automáticamente. Su configuración se conservó.");
  }
}
