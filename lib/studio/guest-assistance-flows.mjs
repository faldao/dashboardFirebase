import { createCondition, createFlow, createStep } from "./flow-model.mjs";
import { createHttpApiConfig } from "./http-api.mjs";
import { getFlowHttpApi, isHttpApiStep } from "./flow-http.mjs";
import { canSaveFlowVersion, publishFlowVersion } from "./flow-versions.mjs";
import { OSVALDOBOT_FLOW_ID, OSVALDOBOT_RESERVATION_INTENTION, RESERVATION_HANDOFF_OBJECT_VARIABLES } from "./osvaldobot-reservations.mjs";
import { createReservationIdentificationFlow, RESERVATION_IDENTIFICATION_CREDENTIAL_ID, RESERVATION_IDENTIFICATION_FLOW_KEY } from "./reservation-identification-flow.mjs";

const ORIGIN = "https://viproomertest5.vercel.app";
export const GUEST_ASSISTANCE_HUB_KEY = "guest-assistance-hub-v1";
export const GUEST_ASSISTANCE_VERSION = 1;
export const GUEST_ASSISTANCE_DOMAINS = [
  ["other", "Asistencia al huésped"], ["checkin", "Proceso de check-in"], ["checkout", "Proceso de check-out"],
  ["property_info", "Información de la propiedad"], ["apartment_info", "Información del departamento"],
  ["services", "Servicios incluidos"], ["change_request", "Cambios de fechas"], ["cancel_request", "Cancelaciones"],
  ["human_support", "Incidencias y atención humana"],
];
const PHASES = ["intent", "extract", "context", "action", "respond", "resume", "render_identification"];
const PHASE_LABELS = { intent: "Identificar intención", extract: "Extraer datos", context: "Consultar contexto", action: "Registrar solicitud",
  respond: "Redactar respuesta", resume: "Retomar consulta", render_identification: "Conversar identificación" };
const familyKey = (domain) => domain === "other" ? GUEST_ASSISTANCE_HUB_KEY : `guest-assistance-${domain}-v1`;
const uid = () => globalThis.crypto.randomUUID();
const mapping = (path, name, type = "auto") => ({ id: uid(), source: "body", path, name, type, missing: "null" });
const conversationPrompt = (domain) => domain === "other" ? "GUEST_ASSISTANCE_CONVERSATIONAL" : `GUEST_ASSISTANCE_${domain.toUpperCase()}_CONVERSATIONAL`;
const route = (variable, value, nextStepId) => ({ ...createCondition(), variable, value, nextStepId });
const backup = (flow, now) => canSaveFlowVersion(flow) ? publishFlowVersion(flow, { activate: false, now }) : flow;

function apiForPhase(phase) {
  const conversational = ["respond", "render_identification"].includes(phase);
  return {
    id: `guest_assistance_${phase}_v1`, name: `Asistencia · ${PHASE_LABELS[phase]}`, scope: "generic", guestAssistancePhase: phase,
    request: {
      ...createHttpApiConfig(), url: `${ORIGIN}/api/guestAssistance`, method: "POST", bodyFormat: "json", timeoutMs: 20000,
      authType: "bearer", credentialId: RESERVATION_IDENTIFICATION_CREDENTIAL_ID,
      body: `{
  "session_id": "{{session_id}}",
  "user_message": "{{user_message}}",
  "phase": "${phase}",
  "domain": "{{domain}}",
  "historial_usuario": {{user_message_history}},
  "respuesta_previa": "{{respuesta_previa}}"
}`,
    },
    outputs: [
      mapping("$.intent", "intencion_asistencia", "text"), mapping("$.route", "ruta_asistencia", "text"),
      mapping("$.status", "estado_asistencia", "text"), mapping("$.requires_reservation", "requiere_reserva", "boolean"),
      mapping("$.reservation_verified", "reserva_verificada", "boolean"), mapping("$.requires_action", "requiere_accion", "boolean"),
      mapping("$.data", "datos_asistencia", "json"), mapping("$.facts", "contexto_asistencia", "json"),
      mapping("$.respuesta_ia", conversational ? "respuesta_asistencia" : `respuesta_${phase}_asistencia`, "text"),
      mapping("$.request", "solicitud_asistencia", "json"), mapping("$.prompt_id", "prompt_asistencia", "text"),
      mapping("$.component", "componente_asistencia", "text"), mapping("$.reservation", "reserva_asistencia", "json"),
    ],
  };
}

function apiStep(apis, phase, domain, name) {
  const step = createStep("api");
  return {
    ...step, name, apiMode: "http", operation: apis[phase].id, color: phase === "respond" || phase === "render_identification" ? "#7c3aed" : "#2563eb",
    httpInputs: [{ name: "domain", value: domain }, { name: "respuesta_previa", value: "{{respuesta_asistencia}}", fallbackValue: "" }],
    ...(phase === "intent" ? { promptId: "GUEST_ASSISTANCE_INTENT" } : phase === "extract" ? { promptId: "GUEST_ASSISTANCE_EXTRACTION" }
      : phase === "respond" ? { promptId: conversationPrompt(domain) } : phase === "render_identification" ? { promptId: "RESERVATION_IDENTIFICATION_CONVERSATIONAL" } : {}),
  };
}

function routeConditions(domain, ids, localExtract, localOther, identify, farewell) {
  return [
    route("ruta_asistencia", "identify_reservation", identify), route("ruta_asistencia", "farewell", farewell),
    route("ruta_asistencia", "other", localOther),
    ...GUEST_ASSISTANCE_DOMAINS.filter(([key]) => key !== "other").map(([key]) => route("ruta_asistencia", key,
      key === domain && localExtract ? localExtract : `flow:${ids[key]}`)),
  ];
}

function variables() {
  const types = {
    intencion_asistencia: "text", ruta_asistencia: "text", estado_asistencia: "text", requiere_reserva: "boolean", reserva_verificada: "boolean",
    requiere_accion: "boolean", datos_asistencia: "json", contexto_asistencia: "json", respuesta_asistencia: "text", solicitud_asistencia: "json",
    prompt_asistencia: "text", componente_asistencia: "text", reserva_asistencia: "json",
  };
  return Object.entries(types).map(([name, type]) => ({ id: uid(), name, type, scope: "session", stepId: "" }));
}

function createDomainFlow(domain, name, ids, apis, identificationId) {
  const flow = createFlow();
  const hub = domain === "other";
  const receive = { ...flow.steps[0], name: "Recibir consulta del huésped", waitForReply: true, useCurrentMessage: true };
  const intent = apiStep(apis, "intent", domain, "Identificar intención y seleccionar proceso");
  const extract = apiStep(apis, "extract", domain, "Extraer datos de la consulta");
  const context = apiStep(apis, "context", domain, "Consultar información operativa en Hosts");
  const action = apiStep(apis, "action", domain, "Validar y registrar solicitud confirmada");
  const respond = apiStep(apis, "respond", domain, "Redactar respuesta con información comprobada");
  const reply = { ...createStep(), name: "Responder y esperar siguiente consulta", message: "{{respuesta_asistencia}}", waitForReply: true, defaultNextStepId: intent.id };
  const other = apiStep(apis, "respond", "other", "Responder consulta general");
  const otherReply = { ...createStep(), name: "Esperar aclaración del huésped", message: "{{respuesta_asistencia}}", waitForReply: true, defaultNextStepId: intent.id };
  const farewell = apiStep(apis, "respond", "other", "Redactar despedida");
  const goodbye = { ...createStep(), name: "Despedir al huésped", message: "{{respuesta_asistencia}}", waitForReply: false };
  const error = { ...createStep(), name: "Informar error y esperar reintento", message: "No pude completar la consulta en este momento. ¿Querés que volvamos a intentarlo?", waitForReply: true, defaultNextStepId: intent.id };
  const identifyTarget = `flow:${identificationId}`;
  const routed = routeConditions(domain, ids, extract.id, other.id, identifyTarget, farewell.id);
  intent.conditions = [route("estado_asistencia", "unavailable", error.id), ...routed]; intent.defaultNextStepId = other.id;
  extract.conditions = [route("ruta_asistencia", "identify_reservation", identifyTarget), route("estado_asistencia", "route_required", intent.id),
    route("estado_asistencia", "collecting", respond.id), route("estado_asistencia", "unavailable", respond.id)];
  extract.defaultNextStepId = context.id;
  context.conditions = [route("ruta_asistencia", "identify_reservation", identifyTarget), route("requiere_accion", true, action.id)];
  context.defaultNextStepId = respond.id;
  action.conditions = [route("ruta_asistencia", "identify_reservation", identifyTarget)]; action.defaultNextStepId = respond.id;
  respond.conditions = [route("ruta_asistencia", "farewell", goodbye.id)]; respond.defaultNextStepId = reply.id;
  other.defaultNextStepId = otherReply.id; farewell.defaultNextStepId = goodbye.id;
  receive.defaultNextStepId = intent.id;
  const steps = [...(hub ? [receive, intent] : [extract, context, action, respond, reply, intent]), other, otherReply, farewell, goodbye, error];
  for (const step of steps) if (step.type === "api") step.errorNextStepId = error.id;
  return {
    ...flow, id: ids[domain], name, exampleKey: familyKey(domain), guestAssistanceVersion: GUEST_ASSISTANCE_VERSION, guestAssistanceDomain: domain,
    status: "development", startStepId: hub ? receive.id : extract.id, steps, variables: variables(),
    prompts: [{ id: "GUEST_ASSISTANCE_INTENT", scope: "generic" }, { id: "GUEST_ASSISTANCE_EXTRACTION", scope: "generic" },
      { id: conversationPrompt(domain), scope: hub ? "generic" : "exclusive" }, ...(!hub ? [{ id: "GUEST_ASSISTANCE_CONVERSATIONAL", scope: "generic" }] : [])],
  };
}

function isEndpoint(api, endpoint) {
  try { const url = new URL(api?.request?.url); return url.origin === ORIGIN && url.pathname === endpoint && !url.search && !url.hash; } catch { return false; }
}

function references(step, id) {
  return step.defaultNextStepId === id || step.errorNextStepId === id || (step.conditions || []).some((condition) => condition.nextStepId === id);
}

function adaptIdentification(flow, ids, apis, now) {
  if (flow.guestAssistanceVersion === GUEST_ASSISTANCE_VERSION) return { flow, changed: false };
  if (flow.exampleKey !== RESERVATION_IDENTIFICATION_FLOW_KEY || flow.reservationIntegrationVersion !== 2) throw new Error("La identificación fue personalizada; conectá su entrada y reanudación desde el editor.");
  const [receive, entry, first, reply, continuation, found, error, register, contactReply, ready] = flow.steps;
  const priorHandoff = flow.steps.find((step) => step.name === "Buscar con el contexto de Osvaldobot");
  if (receive?.name !== "Recibir consulta del huésped" || receive.type !== "whatsapp" || entry?.name !== "Inicializar sesión con entryPoint" ||
      first?.name !== "Interpretar datos y buscar en Hosts" || reply?.name !== "Responder y esperar al huésped" ||
      continuation?.name !== "Continuar identificación con contexto" || found?.name !== "Reserva identificada" ||
      register?.name !== "Importar y completar contacto del huésped" || contactReply?.name !== "Pedir contacto faltante y esperar" ||
      ready?.name !== "Datos del huésped registrados" || flow.startStepId !== receive.id || receive.message?.trim() ||
      receive.waitForReply !== true || receive.defaultNextStepId !== entry.id || (receive.outputs || []).length ||
      [entry, first, continuation, register].some((step) => step?.type !== "api" || step.apiMode !== "http") ||
      (receive.conditions || []).some((condition) => condition.variable !== "intencion_handler0" || condition.operator !== "equals" ||
        condition.value !== OSVALDOBOT_RESERVATION_INTENTION || condition.nextStepId !== priorHandoff?.id)) throw new Error("La identificación fue personalizada; se conservaron sus pasos y versiones.");
  if (!isEndpoint(flow.apis?.find((api) => api.id === first.operation), "/api/identifyReservation") ||
      !isEndpoint(flow.apis?.find((api) => api.id === register.operation), "/api/reservationGuest") ||
      !isEndpoint(flow.apis?.find((api) => api.id === entry.operation), "/api/entryPoint")) throw new Error("Las APIs de identificación fueron personalizadas; su configuración se conservó.");
  if (flow.steps.some((step) => step.id !== receive.id && (references(step, receive.id) || references(step, entry.id))) ||
      flow.steps.some((step) => step.id !== entry.id && step.operation === entry.operation)) throw new Error("Otros pasos usan la recepción de identificación; no se eliminó automáticamente.");
  if (priorHandoff && flow.steps.some((step) => step.id !== receive.id && references(step, priorHandoff.id))) throw new Error("La entrada de identificación tiene enlaces propios; su configuración se conservó.");
  const question = { ...(priorHandoff || createStep("api")), ...apiStep(apis, "render_identification", "other", "Redactar pregunta de identificación"),
    ...(priorHandoff ? { id: priorHandoff.id } : {}) };
  question.defaultNextStepId = reply.id; question.errorNextStepId = error.id;
  const confirmation = apiStep(apis, "render_identification", "other", "Redactar confirmación de reserva");
  confirmation.defaultNextStepId = found.id; confirmation.errorNextStepId = error.id;
  const resume = apiStep(apis, "resume", "other", "Reanudar la consulta original del huésped");
  const intent = apiStep(apis, "intent", "other", "Identificar nueva consulta del huésped");
  const guestRetryIntent = apiStep(apis, "intent", "other", "Revisar intención antes de reintentar la importación");
  const general = apiStep(apis, "respond", "other", "Responder consulta general después de identificar");
  general.defaultNextStepId = ready.id;
  const farewell = apiStep(apis, "respond", "other", "Redactar despedida");
  const goodbye = { ...createStep(), name: "Despedir al huésped", message: "{{respuesta_asistencia}}", waitForReply: false };
  farewell.defaultNextStepId = goodbye.id;
  resume.conditions = routeConditions("other", ids, null, general.id, first.id, farewell.id); resume.defaultNextStepId = general.id;
  intent.conditions = [route("estado_asistencia", "unavailable", error.id), ...routeConditions("other", ids, null, general.id, continuation.id, farewell.id)]; intent.defaultNextStepId = general.id;
  guestRetryIntent.conditions = [route("ruta_asistencia", "human_support", `flow:${ids.human_support}`),
    route("ruta_asistencia", "other", general.id), route("ruta_asistencia", "farewell", farewell.id),
    route("ruta_asistencia", "property_info", `flow:${ids.property_info}`), route("ruta_asistencia", "apartment_info", `flow:${ids.apartment_info}`),
    route("requiere_accion", true, register.id), route("ruta_asistencia", "services", `flow:${ids.services}`)];
  guestRetryIntent.defaultNextStepId = register.id;
  for (const step of [resume, intent, guestRetryIntent, general, farewell]) step.errorNextStepId = error.id;
  const redirect = (destination) => destination === reply.id ? question.id : destination === found.id ? confirmation.id : destination;
  const previousData = priorHandoff?.httpInputs?.find((input) => input.name === "datos_previos") || first.httpInputs?.find((input) => input.name === "datos_previos");
  const dataInput = previousData && previousData.value !== null
    ? { ...previousData, ...(previousData.objectVariables ? {} : { fallbackValue: null }) }
    : { name: "datos_previos", objectVariables: RESERVATION_HANDOFF_OBJECT_VARIABLES };
  const steps = flow.steps.filter((step) => ![receive.id, entry.id, priorHandoff?.id].includes(step.id)).map((step) => {
    if ([first.id, continuation.id].includes(step.id)) return {
      ...step,
      httpInputs: step.id === first.id ? [...(step.httpInputs || []).filter((input) => !["respuesta_previa", "datos_previos"].includes(input.name)),
        { name: "respuesta_previa", value: "{{respuesta_asistencia}}", fallbackValue: "" },
        dataInput,
      ] : (step.httpInputs || []).map((input) => input.name === "respuesta_previa" ? { ...input, value: "{{respuesta_asistencia}}", fallbackValue: "" } : input),
      defaultNextStepId: redirect(step.defaultNextStepId), conditions: step.conditions.map((condition) => ({ ...condition, nextStepId: redirect(condition.nextStepId) })),
    };
    if ([reply.id, found.id].includes(step.id)) return { ...step, message: "{{respuesta_asistencia}}", ...(step.id === reply.id ? { defaultNextStepId: intent.id } : {}) };
    if (step.id === register.id) return { ...step, conditions: step.conditions.map((condition) => ["unique", "ready", "collecting_contact"].includes(condition.value)
      ? { ...condition, nextStepId: resume.id } : condition) };
    if (step.id === ready.id) return { ...step, name: "Responder y esperar una nueva consulta", message: "{{respuesta_asistencia}}", waitForReply: true, defaultNextStepId: intent.id };
    if (step.id === contactReply.id) return { ...step, name: "Informar problema de importación y esperar", defaultNextStepId: guestRetryIntent.id };
    return step;
  });
  return { changed: true, flow: {
    ...backup(flow, now), guestAssistanceVersion: GUEST_ASSISTANCE_VERSION, startStepId: first.id,
    steps: [...steps, question, confirmation, resume, intent, guestRetryIntent, general, farewell, goodbye],
    apis: flow.apis.filter((api) => api.id !== entry.operation),
    prompts: [...(flow.prompts || []).filter((prompt) => !["GUEST_ASSISTANCE_INTENT", "RESERVATION_IDENTIFICATION_CONVERSATIONAL"].includes(prompt.id)),
      { id: "GUEST_ASSISTANCE_INTENT", scope: "generic" }, { id: "RESERVATION_IDENTIFICATION_CONVERSATIONAL", scope: "exclusive" },
      ...(!(flow.prompts || []).some((prompt) => prompt.id === "GUEST_ASSISTANCE_CONVERSATIONAL") ? [{ id: "GUEST_ASSISTANCE_CONVERSATIONAL", scope: "generic" }] : [])],
    variables: [...(flow.variables || []), ...variables().filter((variable) => !(flow.variables || []).some((saved) => saved.name === variable.name))],
  } };
}

/** Installs missing family members; existing family definitions are never rewritten on a repeated opening. */
export function ensureGuestAssistanceWorkspace(workspace, { now = Date.now(), connect = true } = {}) {
  let flows = workspace.flows || [];
  let genericApis = workspace.genericApis || [];
  const warnings = [];
  const apis = {};
  for (const phase of PHASES) {
    const existing = genericApis.find((api) => api.guestAssistancePhase === phase && isEndpoint(api, "/api/guestAssistance"));
    if (existing) apis[phase] = existing;
    else {
      const created = apiForPhase(phase);
      if (genericApis.some((api) => api.id === created.id)) created.id = `${created.id}_${uid()}`;
      apis[phase] = created; genericApis = [...genericApis, created];
    }
  }
  const ids = {};
  for (const [domain] of GUEST_ASSISTANCE_DOMAINS) {
    const matches = flows.filter((flow) => flow.exampleKey === familyKey(domain));
    if (matches.length > 1) return { workspace, changed: false, warnings: ["Hay varias definiciones del mismo proceso de asistencia. Revisá sus identificadores antes de instalar."], hubFlowId: matches[0].id };
    ids[domain] = matches[0]?.id || uid();
  }
  const identification = flows.find((flow) => flow.exampleKey === RESERVATION_IDENTIFICATION_FLOW_KEY) || createReservationIdentificationFlow();
  if (!flows.some((flow) => flow.id === identification.id)) flows = [...flows, identification];
  for (const [domain, name] of GUEST_ASSISTANCE_DOMAINS) {
    if (!flows.some((flow) => flow.id === ids[domain])) flows = [...flows, createDomainFlow(domain, name, ids, apis, identification.id)];
  }
  const hub = flows.find((flow) => flow.id === ids.other);
  if (connect && !hub.guestAssistanceInstalled) {
    try {
      const adapted = adaptIdentification(identification, ids, apis, now);
      if (adapted.changed) flows = flows.map((flow) => flow.id === identification.id ? adapted.flow : flow);
      const source = flows.find((flow) => flow.id === OSVALDOBOT_FLOW_ID);
      if (source) {
        const steps = source.steps.map((step) => {
          const conditions = (step.conditions || []).map((condition) =>
          condition.operator === "equals" && condition.value === OSVALDOBOT_RESERVATION_INTENTION && condition.nextStepId === `flow:${identification.id}`
            ? { ...condition, nextStepId: `flow:${hub.id}` } : condition);
          const api = isHttpApiStep(step) ? getFlowHttpApi(source, step.operation, genericApis) : null;
          if (["/api/chatExtractWithRespuestaIAHandler0", "/api/chatExtractWithRespuestaIAHandler0.js", "/api/chatExtractWithRespuestaIAHandler0.mjs"].some((path) => isEndpoint(api, path))) {
            const mapping = api.outputs?.find((output) => output.name === "intencion_handler0") || api.outputs?.find((output) => output.source === "body" && ["$.intencion", "intencion"].includes(output.path));
            const variable = mapping && (step.httpOutputAliases?.[mapping.id] || mapping.name);
            if (variable) {
              const intentionVariables = new Set((api.outputs || []).filter((output) => output.source === "body" && ["$.intencion", "intencion"].includes(output.path))
                .map((output) => step.httpOutputAliases?.[output.id] || output.name));
              for (const output of step.outputs || []) if (["intencion", "$.intencion", "respuesta.intencion"].includes(output.value)) intentionVariables.add(output.name);
              const existing = conditions.find((condition) => condition.operator === "equals" && intentionVariables.has(condition.variable) && condition.value === "otra_consulta");
              if (!existing) conditions.unshift(route(variable, "otra_consulta", `flow:${hub.id}`));
              else if (existing.nextStepId !== `flow:${hub.id}`) warnings.push(`El paso ${step.name} tiene una salida propia para otra_consulta; se conservó.`);
            }
          }
          return { ...step, conditions };
        });
        if (JSON.stringify(steps) !== JSON.stringify(source.steps)) flows = flows.map((flow) => flow.id === source.id ? {
          ...backup(source, now), steps, guestAssistanceVersion: GUEST_ASSISTANCE_VERSION, guestAssistanceHubId: hub.id,
        } : flow);
        else warnings.push("La familia está instalada. Revisá la salida de intención de Osvaldobot para conectarla a Asistencia al huésped.");
      }
      flows = flows.map((flow) => flow.id === hub.id ? { ...flow, guestAssistanceInstalled: true } : flow);
    } catch (error) { warnings.push(error.message); }
  }
  const changed = flows !== workspace.flows || genericApis !== workspace.genericApis;
  return { workspace: changed ? { ...workspace, flows, genericApis } : workspace, changed, warnings,
    hubFlowId: hub.id, identificationFlowId: identification.id, flowIds: ids };
}
