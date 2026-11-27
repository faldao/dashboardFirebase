import { createCondition, createFlow, createStep } from "./flow-model.mjs";
import { createHttpApiConfig } from "./http-api.mjs";
import { canSaveFlowVersion, publishFlowVersion } from "./flow-versions.mjs";

export const RESERVATION_IDENTIFICATION_FLOW_KEY = "hosts-reservation-identification-v1";
export const RESERVATION_IDENTIFICATION_CREDENTIAL_ID = "ca5e57db-2e79-4cfb-a51b-d6ca17e96363";
export const RESERVATION_IDENTIFICATION_FLOW_VERSION = 2;
const BACKEND_ORIGIN = "https://viproomertest5.vercel.app";

function output(path, name, type = "auto") {
  return { id: globalThis.crypto.randomUUID(), source: "body", path, name, type, missing: "null" };
}

function condition(variable, value, nextStepId) {
  return { ...createCondition(), variable, value, nextStepId };
}

function sessionVariable(name, type) {
  return { id: globalThis.crypto.randomUUID(), name, type, scope: "session", stepId: "" };
}

export function createReservationIdentificationFlow({
  backendOrigin = BACKEND_ORIGIN,
  credentialId = RESERVATION_IDENTIFICATION_CREDENTIAL_ID,
} = {}) {
  const flow = createFlow();
  const [receive] = flow.steps;
  const entry = createStep("api");
  const identify = createStep("api");
  const reply = createStep();
  const continuation = createStep("api");
  const found = createStep();
  const error = createStep();
  const register = createStep("api");
  const contactReply = createStep();
  const ready = createStep();

  const entryApi = {
    id: "reservation_identification_entrypoint", name: "Inicializar sesión", scope: "exclusive",
    request: {
      ...createHttpApiConfig(), method: "POST", url: `${backendOrigin}/api/entryPoint`, bodyFormat: "json", timeoutMs: 20000,
      body: JSON.stringify({ session_id: "{{session_id}}", user_message: "{{user_message}}" }, null, 2),
    },
    outputs: [output("$.session_id", "session_id_entrypoint", "text"), output("$.idioma", "idioma", "text")],
  };
  const identifyApi = {
    id: "reservation_identification_hosts", name: "Buscar e identificar reserva en Hosts", scope: "exclusive",
    request: {
      ...createHttpApiConfig(), method: "POST", url: `${backendOrigin}/api/identifyReservation`, bodyFormat: "json", timeoutMs: 20000,
      authType: "bearer", credentialId,
      body: `{
  "session_id": "{{session_id}}",
  "user_message": "{{user_message}}",
  "respuesta_ia": "{{respuesta_previa}}",
  "datos": {{datos_previos}},
  "historial_usuario": {{user_message_history}}
}`,
    },
    outputs: [
      output("$.status", "estado_busqueda", "text"),
      output("$.respuesta_ia", "respuesta_reservas", "text"),
      output("$.datos", "datos_reserva", "json"),
      output("$.reservation", "reserva_identificada", "json"),
      output("$.requires_channel_code", "requiere_codigo_canal", "boolean"),
      output("$.datos.guest_name", "nombre_titular", "text"),
      output("$.datos.arrival_date", "fecha_ingreso", "text"),
      output("$.datos.property", "propiedad", "text"),
      output("$.datos.phone", "telefono", "text"),
      output("$.datos.email", "email", "text"),
      output("$.reservation.property_id", "propiedad_id", "text"),
      output("$.reservation.property_name", "propiedad_nombre", "text"),
    ],
  };
  const guestApi = {
    id: "reservation_identification_guest", name: "Importar reserva y completar datos del huésped", scope: "exclusive",
    request: {
      ...createHttpApiConfig(), method: "POST", url: `${backendOrigin}/api/reservationGuest`, bodyFormat: "json", timeoutMs: 20000,
      authType: "bearer", credentialId,
      body: `{
  "session_id": "{{session_id}}",
  "user_message": "{{user_message}}",
  "respuesta_ia": "{{respuesta_reservas}}",
  "datos": {{datos_reserva}}
}`,
    },
    outputs: [
      output("$.status", "estado_registro", "text"),
      output("$.respuesta_ia", "respuesta_reservas", "text"),
      output("$.datos", "datos_reserva", "json"),
      output("$.guest", "contacto_huesped", "json"),
      output("$.reservation", "reserva_identificada", "json"),
      output("$.missing_fields", "datos_contacto_faltantes", "json"),
      output("$.requires_identification", "requiere_identificacion", "boolean"),
      output("$.datos.guest_name", "nombre_titular", "text"),
      output("$.datos.arrival_date", "fecha_ingreso", "text"),
      output("$.guest.phone", "telefono", "text"),
      output("$.guest.email", "email", "text"),
    ],
  };
  const routes = () => [
    condition("estado_busqueda", "unique", found.id),
    ...["collecting", "ambiguous", "not_found", "property_unknown", "unavailable"]
      .map((status) => condition("estado_busqueda", status, reply.id)),
  ];
  return {
    ...flow, name: "Buscar e identificar reserva", status: "development", exampleKey: RESERVATION_IDENTIFICATION_FLOW_KEY,
    reservationIntegrationVersion: RESERVATION_IDENTIFICATION_FLOW_VERSION,
    prompts: [{ id: "RESERVATION_IDENTIFICATION", scope: "exclusive" }],
    variables: [
      sessionVariable("estado_busqueda", "text"), sessionVariable("respuesta_reservas", "text"),
      sessionVariable("datos_reserva", "json"), sessionVariable("reserva_identificada", "json"),
      sessionVariable("requiere_codigo_canal", "boolean"),
      sessionVariable("estado_registro", "text"), sessionVariable("contacto_huesped", "json"),
      sessionVariable("datos_contacto_faltantes", "json"), sessionVariable("requiere_identificacion", "boolean"),
      sessionVariable("nombre_titular", "text"), sessionVariable("fecha_ingreso", "date"),
      sessionVariable("propiedad", "text"), sessionVariable("propiedad_id", "text"), sessionVariable("propiedad_nombre", "text"),
      sessionVariable("telefono", "text"), sessionVariable("email", "text"),
    ],
    apis: [entryApi, identifyApi, guestApi],
    steps: [
      { ...receive, name: "Recibir consulta del huésped", waitForReply: true, useCurrentMessage: true, defaultNextStepId: entry.id },
      { ...entry, name: "Inicializar sesión con entryPoint", apiMode: "http", operation: entryApi.id,
        conditions: [condition("session_id_entrypoint", "{{session_id}}", identify.id)], defaultNextStepId: error.id, errorNextStepId: error.id },
      { ...identify, name: "Interpretar datos y buscar en Hosts", color: "#2563eb", apiMode: "http", operation: identifyApi.id,
        promptId: "RESERVATION_IDENTIFICATION",
        httpInputs: [{ name: "respuesta_previa", value: "" }, { name: "datos_previos", value: null }],
        conditions: routes(), defaultNextStepId: error.id, errorNextStepId: error.id },
      { ...reply, name: "Responder y esperar al huésped", message: "{{respuesta_reservas}}", waitForReply: true,
        defaultNextStepId: continuation.id },
      { ...continuation, name: "Continuar identificación con contexto", color: "#2563eb", apiMode: "http", operation: identifyApi.id,
        promptId: "RESERVATION_IDENTIFICATION",
        httpInputs: [{ name: "respuesta_previa", value: "{{respuesta_reservas}}" }, { name: "datos_previos", value: "{{datos_reserva}}" }],
        conditions: routes(), defaultNextStepId: error.id, errorNextStepId: error.id },
      { ...found, name: "Reserva identificada", color: "#2e8058", message: "{{respuesta_reservas}}", waitForReply: false,
        defaultNextStepId: register.id },
      { ...error, name: "Informar error de conexión", color: "#c02634",
        message: "No pude completar la consulta de la reserva. Volvé a iniciar la conversación para intentarlo de nuevo.", waitForReply: false },
      { ...register, name: "Importar y completar contacto del huésped", color: "#7c3aed", apiMode: "http", operation: guestApi.id,
        conditions: [
          condition("requiere_identificacion", true, continuation.id),
          condition("estado_registro", "unique", ready.id),
          condition("estado_registro", "ready", ready.id),
          condition("estado_registro", "collecting_contact", contactReply.id),
          condition("estado_registro", "unavailable", contactReply.id),
        ], defaultNextStepId: error.id, errorNextStepId: error.id },
      { ...contactReply, name: "Pedir contacto faltante y esperar", message: "{{respuesta_reservas}}", waitForReply: true,
        defaultNextStepId: register.id },
      { ...ready, name: "Datos del huésped registrados", color: "#2e8058", message: "{{respuesta_reservas}}", waitForReply: false },
    ],
  };
}

// Installing opens the existing definition and preserves the user's draft and archived versions.
export function ensureReservationIdentificationFlow(flows, options) {
  const existing = flows.find((flow) => flow.exampleKey === RESERVATION_IDENTIFICATION_FLOW_KEY);
  if (existing) {
    const upgraded = upgradeReservationIdentificationFlow(existing, options);
    return { flows: upgraded === existing ? flows : flows.map((flow) => flow.id === existing.id ? upgraded : flow), flow: upgraded, created: false, updated: upgraded !== existing };
  }
  const flow = createReservationIdentificationFlow(options);
  return { flows: [...flows, flow], flow, created: true };
}

// Upgrade only the shipped seven-step definition; custom definitions remain editable without automatic rewrites.
export function upgradeReservationIdentificationFlow(flow, options = {}) {
  if (flow?.exampleKey !== RESERVATION_IDENTIFICATION_FLOW_KEY || flow.reservationIntegrationVersion >= RESERVATION_IDENTIFICATION_FLOW_VERSION) return flow;
  const names = ["Recibir consulta del huésped", "Inicializar sesión con entryPoint", "Interpretar datos y buscar en Hosts",
    "Responder y esperar al huésped", "Continuar identificación con contexto", "Reserva identificada", "Informar error de conexión"];
  if (flow.steps?.length !== 7 || !flow.steps.every((step, index) => step?.name === names[index]) ||
      flow.apis?.length !== 2 || !flow.apis.some((api) => api.id === "reservation_identification_hosts") ||
      flow.steps[5].defaultNextStepId || flow.steps[3].message !== "{{respuesta_reservas}}") return flow;
  const currentApi = flow.apis.find((api) => api.id === "reservation_identification_hosts");
  const originalBody = `{
  "session_id": "{{session_id}}",
  "user_message": "{{user_message}}",
  "respuesta_ia": "{{respuesta_previa}}",
  "datos": {{datos_previos}}
}`;
  if (currentApi.request?.body?.trim() !== originalBody) return flow;
  let origin;
  try { origin = new URL(currentApi.request.url).origin; } catch { return flow; }
  const fresh = createReservationIdentificationFlow({ backendOrigin: origin, credentialId: currentApi.request.credentialId });
  const ids = new Map(fresh.steps.slice(0, 7).map((step, index) => [step.id, flow.steps[index].id]));
  const target = (value) => ids.get(value) || value;
  const steps = [...flow.steps.map((step, index) => index === 5 ? { ...step, defaultNextStepId: fresh.steps[7].id } : step),
    ...fresh.steps.slice(7).map((step) => ({ ...step,
    defaultNextStepId: target(step.defaultNextStepId),
    ...(step.errorNextStepId ? { errorNextStepId: target(step.errorNextStepId) } : {}),
    conditions: step.conditions.map((entry) => ({ ...entry, nextStepId: target(entry.nextStepId) })),
  }))];
  const backed = options.backup === false || !canSaveFlowVersion(flow) ? flow : publishFlowVersion(flow, { activate: false, now: options.now ?? Date.now() });
  return {
    ...backed, reservationIntegrationVersion: RESERVATION_IDENTIFICATION_FLOW_VERSION, steps,
    apis: [...flow.apis.map((api) => api.id === currentApi.id ? { ...api, request: { ...api.request, body: fresh.apis[1].request.body } } : api), fresh.apis[2]],
    variables: [...(flow.variables || []), ...fresh.variables.filter((variable) => !(flow.variables || []).some((saved) => saved.name === variable.name))],
  };
}

// Applied by a workspace receipt rather than on each opening, so version restores remain intentional.
export function upgradeReservationGuestOutput(flow, { now = Date.now() } = {}) {
  const unchanged = (eligible = false) => ({ flow, eligible, changed: false });
  if (flow?.exampleKey !== RESERVATION_IDENTIFICATION_FLOW_KEY || flow.reservationIntegrationVersion !== 2) return unchanged();
  if (!Array.isArray(flow.apis) || !Array.isArray(flow.steps)) return unchanged();
  const api = flow.apis.find((entry) => entry?.id === "reservation_identification_guest" && entry.scope === "exclusive");
  if (!api || api.request?.method !== "POST" || !Array.isArray(api.outputs)) return unchanged();
  try {
    const endpoint = new URL(api.request.url);
    if (endpoint.origin !== BACKEND_ORIGIN || endpoint.pathname !== "/api/reservationGuest" || endpoint.search || endpoint.hash) return unchanged();
  } catch { return unchanged(); }
  const users = flow.steps.filter((step) => step?.type === "api" && step.apiMode === "http" && step.operation === api.id);
  if (!users.length) return unchanged();
  const path = (value) => typeof value === "string" ? value.trim().replace(/^respuesta\./u, "").replace(/^\$\.?/u, "") : "";
  // Existing response mappings or aliases belong to the operator and are preserved.
  if (api.outputs.some((mapping) => mapping.name === "reserva_identificada" || mapping.source === "body" && path(mapping.path) === "reservation") ||
      users.some((step) => step.responseVariable?.trim() === "reserva_identificada" || step.statusVariable?.trim() === "reserva_identificada" ||
        (Array.isArray(step.outputs) ? step.outputs : []).some((mapping) => mapping?.name === "reserva_identificada" || path(mapping?.value) === "reservation"))) return unchanged(true);
  const backed = canSaveFlowVersion(flow) ? publishFlowVersion(flow, { activate: false, now }) : flow;
  return {
    flow: { ...backed, apis: flow.apis.map((entry) => entry === api ? {
      ...entry, outputs: [...entry.outputs, output("$.reservation", "reserva_identificada", "json")],
    } : entry) },
    eligible: true, changed: true,
  };
}
