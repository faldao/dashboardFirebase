import { asText, getPath, renderTemplate } from "./flow-variables.mjs";
import { createHttpApiConfig, getHttpApiVariableNames, prepareHttpRequest } from "./http-api.mjs";

export const FLOW_SESSION_VARIABLE = "session_id";
export const FLOW_USER_MESSAGE_VARIABLE = "user_message";
export const FLOW_USER_MESSAGE_HISTORY_VARIABLE = "user_message_history";
export const FLOW_ASSISTANT_MESSAGE_VARIABLE = "assistant_message";
export const FLOW_CONVERSATION_HISTORY_VARIABLE = "conversation_history";

/** Conversation context is runtime-owned only for these application APIs, never for external namesakes. */
export function conversationApiFields(request) {
  if (request?.method !== "POST" || request.bodyFormat !== "json") return null;
  try {
    const url = new URL(request.url);
    if (url.origin !== "https://viproomertest5.vercel.app" || url.search || url.hash) return null;
    const endpoint = url.pathname.replace(/\/$/u, "").replace(/\.(?:js|mjs)$/u, "");
    if (endpoint === "/api/guestAssistance") return { previous: "respuesta_previa", history: "historial_conversacion" };
    // A retry must replay the unanswered message, rather than extract the retry control itself.
    if (/^\/api\/chatExtractWithRespuestaIAHandler[123]$/u.test(endpoint)) return { previous: 'respuesta_ia', history: null, preserveRequestMessage: true };
    if (["/api/chatExtractWithRespuestaIAHandler0", "/api/identifyReservation", "/api/reservationGuest"].includes(endpoint)) {
      return { previous: "respuesta_ia", history: endpoint === "/api/chatExtractWithRespuestaIAHandler0" ? "historial_conversacion" : null };
    }
  } catch { /* Invalid or templated origins keep their explicitly configured behavior. */ }
  return null;
}

const previousReplyVariables = new WeakMap();
function previousReplyVariable(request, field) {
  const cached = previousReplyVariables.get(request);
  if (cached?.body === request.body && cached.field === field) return cached.variable;
  const names = getHttpApiVariableNames(request);
  let prefix = "__studio_visible_reply_";
  const plainBody = request.body.replace(/\\u([a-fA-F0-9]{4})/gu, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));
  while (plainBody.includes(prefix)) prefix += "_";
  const markers = Object.fromEntries(names.map((name, index) => [name, `${prefix}${index}`]));
  try {
    const resolved = prepareHttpRequest({ ...createHttpApiConfig(), url: "https://viproomertest5.vercel.app/api/guestAssistance", method: "POST", bodyFormat: "json", body: request.body }, markers);
    const parsed = JSON.parse(resolved.body);
    const variable = names.find((name) => markers[name] === parsed?.[field]) || null;
    previousReplyVariables.set(request, { body: request.body, field, variable });
    return variable;
  } catch { previousReplyVariables.set(request, { body: request.body, field, variable: null }); return null; }
}

export function getFlowHttpApi(flow, id, genericApis = []) {
  const flowApi = flow.apis?.find((api) => api.id === id && api.scope === "exclusive");
  return flowApi?.request ? flowApi : genericApis.find((api) => api.id === id && api.request) ?? null;
}

export function isHttpApiStep(step) {
  return step.type === "api" && step.apiMode === "http";
}

export function httpApisForFlow(flow, genericApis) {
  return [...(flow.apis ?? []).filter((api) => api.scope === "exclusive" && api.request), ...genericApis];
}

export function httpApiUsedBy(flow, id, scope) {
  const uses = (definition) => definition.steps.some((step) => isHttpApiStep(step) && step.operation === id) &&
    (scope !== "generic" || !definition.apis?.some((api) => api.id === id && api.scope === "exclusive" && api.request));
  return uses(flow) || (flow.versions ?? []).some(({ snapshot }) => snapshot && uses(snapshot));
}

const variableSegment = /^[\p{L}_][\p{L}\p{N}_-]*$/u;
const reserved = new Set(["__proto__", "constructor", "prototype"]);

export function isHttpOutputVariable(name) {
  return typeof name === "string" && name.length <= 200 &&
    name.trim().split(".").every((key) => variableSegment.test(key) && !reserved.has(key));
}

export function hasOverlappingHttpOutputs(names) {
  const destinations = new Set(names);
  return names.some((name) => {
    const parts = name.split(".");
    parts.pop();
    while (parts.length) {
      if (destinations.has(parts.join("."))) return true;
      parts.pop();
    }
    return false;
  });
}

export function writeHttpOutput(variables, name, value) {
  if (!isHttpOutputVariable(name)) return;
  const keys = name.trim().split(".");
  let current = variables;
  for (const key of keys.slice(0, -1)) {
    const previous = Object.hasOwn(current, key) && current[key];
    current[key] = previous && typeof previous === "object" && !Array.isArray(previous) ? { ...previous } : Object.create(null);
    current = current[key];
  }
  current[keys.at(-1)] = value;
  if (keys.length > 1 && Object.hasOwn(variables, name)) variables[name] = value;
}
export const HTTP_OUTPUT_TYPES = { auto: "Original", text: "Texto", number: "Número", boolean: "Sí/No", json: "JSON" };

export function validateHttpOutputMappings(outputs = []) {
  if (!Array.isArray(outputs)) return ["Las salidas de la API deben ser una lista."];
  const errors = [];
  const names = [];
  const ids = new Set();
  outputs.forEach((output, index) => {
    const label = `Salida ${index + 1}`;
    const { id, source, path, name, type, missing } = output ?? {};
    if (typeof id !== "string" || !id || reserved.has(id) || ids.has(id)) errors.push(`${label} necesita un identificador único.`);
    ids.add(id);
    if (!isHttpOutputVariable(name)) errors.push(`${label} necesita una variable de destino válida.`);
    else names.push(name.trim());
    if (!["body", "header", "status"].includes(source)) errors.push(`${label} necesita un origen válido.`);
    if (source === "body" && (typeof path !== "string" || !path.trim() || path.length > 300 || /\[\s*\]/.test(path))) {
      errors.push(`${label} necesita una ruta del cuerpo. Usá $ para el cuerpo completo o un índice como items[0].id.`);
    }
    if (source === "header" && (typeof path !== "string" || !/^[!#$%&'*+.^_`|~\dA-Za-z-]+$/.test(path.trim()))) {
      errors.push(`${label} necesita un nombre de header válido.`);
    }
    if (!Object.hasOwn(HTTP_OUTPUT_TYPES, type) || !["clear", "null"].includes(missing)) errors.push(`${label} tiene un tipo o manejo de ausencias inválido.`);
  });
  if (names.length !== new Set(names).size || hasOverlappingHttpOutputs(names)) errors.push("Usá variables de destino distintas y evitá escribir a la vez una variable y sus campos.");
  return errors;
}

export function httpStepOutputs(step, api) {
  const aliases = step.httpOutputAliases ?? {};
  const outputs = (Array.isArray(api?.outputs) ? api.outputs : []).filter((entry) => typeof entry?.name === "string").map((entry) => {
    const alias = Object.hasOwn(aliases, entry.id) ? aliases[entry.id] : undefined;
    return typeof alias === "string" && alias.trim() ? { ...entry, name: alias.trim() } : entry;
  });
  const legacy = [
    ...(Array.isArray(step.outputs) ? step.outputs : []).filter((output) => typeof output?.name === "string" && output.name.trim()).map(({ id, name, value }) => {
      const path = typeof value === "string" ? value.trim() : "";
      return { id, name: name.trim(), source: "body", path: path === "respuesta" ? "$" : path.replace(/^respuesta\./, ""), type: "auto", missing: "clear" };
    }),
    ...(step.responseVariable?.trim() ? [{ id: "http:body", name: step.responseVariable.trim(), source: "body", path: "$", type: "auto", missing: "clear" }] : []),
    ...(step.statusVariable?.trim() ? [{ id: "http:status", name: step.statusVariable.trim(), source: "status", path: "", type: "number", missing: "null" }] : []),
  ];
  const overridden = new Set(legacy.map(({ name }) => name));
  return [...outputs.filter(({ name }) => !overridden.has(name.trim())), ...legacy];
}

function typedOutput(value, type) {
  if (value === undefined || value === null || type === "auto") return value;
  if (type === "text") return asText(value);
  if (type === "number") {
    const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
    return Number.isFinite(number) ? number : undefined;
  }
  if (type === "boolean") {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
    return undefined;
  }
  if (type === "json" && typeof value === "string") {
    try { return JSON.parse(value); } catch { return undefined; }
  }
  return value;
}

export function resolveHttpStepOutputs(step, api, response) {
  const headers = new Map(Object.entries(response.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  return Object.fromEntries(httpStepOutputs(step, api).map(({ source, path, type, name, missing }) => {
    const raw = source === "status" ? response.status : source === "header" ? headers.get(path.trim().toLowerCase()) : getPath(response.body, path);
    const converted = typedOutput(raw, type);
    return [name.trim(), converted === undefined && missing === "null" ? null : converted];
  }));
}

export function resolveHttpStepInputs(step, api, readVariable) {
  const inputs = Array.isArray(step.httpInputs) ? step.httpInputs : [];
  const context = conversationApiFields(api.request);
  const visible = context ? readVariable(FLOW_ASSISTANT_MESSAGE_VARIABLE, { optional: true }) : undefined;
  const previousVariable = typeof visible === "string" ? previousReplyVariable(api.request, context.previous) : null;
  const managedPrevious = previousVariable && ![FLOW_SESSION_VARIABLE, FLOW_USER_MESSAGE_VARIABLE, FLOW_USER_MESSAGE_HISTORY_VARIABLE, FLOW_ASSISTANT_MESSAGE_VARIABLE, FLOW_CONVERSATION_HISTORY_VARIABLE].includes(previousVariable.split(/[.\[]/, 1)[0]);
  const resolved = Object.fromEntries(getHttpApiVariableNames(api.request).map((name) => {
    if (managedPrevious && name === previousVariable) return [name, visible];
    const binding = inputs.find((item) => item?.name === name);
    const expression = binding?.value;
    const hasFallback = binding && Object.hasOwn(binding, "fallbackValue");
    const read = hasFallback ? (key, options) => readVariable(key, { ...options, optional: true }) : readVariable;
    const value = binding?.objectVariables ? resolveObjectVariables(binding.objectVariables, read)
      : expression === undefined ? read(name) : renderTemplate(expression, read, true, false);
    return [name, value == null && hasFallback ? structuredClone(binding.fallbackValue) : value];
  }));
  if (context) {
    const currentMessage = readVariable(FLOW_USER_MESSAGE_VARIABLE, { optional: true });
    const history = context.history ? readVariable(FLOW_CONVERSATION_HISTORY_VARIABLE, { optional: true }) : undefined;
    if (typeof currentMessage === "string") resolved[FLOW_USER_MESSAGE_VARIABLE] = currentMessage;
    if (typeof visible === "string") {
      resolved[FLOW_ASSISTANT_MESSAGE_VARIABLE] = visible;
    }
    if (Array.isArray(history)) resolved[FLOW_CONVERSATION_HISTORY_VARIABLE] = structuredClone(history);
  }
  return resolved;
}

export function validateHttpObjectVariables(config) {
  const errors = [];
  if (!config || typeof config !== "object" || Array.isArray(config) || Object.keys(config).some((key) => !["sources", "fields"].includes(key))) {
    return ["La entrada de objeto necesita fuentes y campos válidos."];
  }
  if (!Array.isArray(config.sources) || config.sources.length > 10 || !config.sources.every(isHttpOutputVariable)) {
    errors.push("Las fuentes del objeto deben ser hasta diez variables válidas.");
  }
  const fields = config.fields;
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).length === 0 || Object.keys(fields).length > 20) {
    return [...errors, "El objeto necesita entre uno y veinte campos permitidos."];
  }
  for (const [field, variables] of Object.entries(fields)) {
    if (!variableSegment.test(field) || reserved.has(field) || !Array.isArray(variables) || variables.length > 12 || !variables.every(isHttpOutputVariable)) {
      errors.push("Cada campo del objeto necesita un nombre y variables de origen válidos.");
      break;
    }
  }
  return errors;
}

function resolveObjectVariables(config, readVariable) {
  if (validateHttpObjectVariables(config).length) throw new Error("La entrada de objeto tiene fuentes o campos inválidos.");
  const result = Object.create(null);
  const usable = (value) => typeof value === "string" ? value.trim().length > 0 : typeof value === "number" ? Number.isFinite(value) : typeof value === "boolean";
  const sources = config.sources.map((name) => readVariable(name, { optional: true }))
    .filter((value) => value && typeof value === "object" && !Array.isArray(value));
  for (const [field, variables] of Object.entries(config.fields)) {
    const aliases = [...new Set([field, ...variables.map((name) => name.split(".").at(-1))])];
    for (const source of sources) {
      const alias = aliases.find((key) => Object.hasOwn(source, key) && usable(source[key]));
      if (alias !== undefined) { result[field] = source[alias]; break; }
    }
    if (!Object.hasOwn(result, field)) {
      const value = variables.map((name) => readVariable(name, { optional: true })).find(usable);
      if (value !== undefined) result[field] = value;
    }
  }
  return Object.keys(result).length ? { ...result } : null;
}

export function flowVariableOptions(flow, genericApis = [], stepId) {
  const options = new Map();
  function add(name, type, group, label) {
    if (!name?.trim()) return;
    const key = name.trim();
    if (!options.has(key)) options.set(key, { name: key, type, group, label });
  }

  add(FLOW_SESSION_VARIABLE, "text", "Variables del sistema", "Identificador de la conversación");
  add(FLOW_USER_MESSAGE_VARIABLE, "text", "Variables del sistema", "Último mensaje del huésped");
  add(FLOW_USER_MESSAGE_HISTORY_VARIABLE, "json", "Variables del sistema", "Últimos mensajes del huésped");
  add(FLOW_ASSISTANT_MESSAGE_VARIABLE, "text", "Variables del sistema", "Último mensaje mostrado por el asistente");
  add(FLOW_CONVERSATION_HISTORY_VARIABLE, "json", "Variables del sistema", "Historial visible de la conversación");
  for (const variable of flow.variables ?? []) {
    if (variable.scope === "step" && variable.stepId !== stepId) continue;
    const group = /^(propiedad|alojamiento)(\.|$)/u.test(variable.name) ? "Propiedades" : "Variables del flujo";
    add(variable.name, variable.type, group);
  }
  for (const step of flow.steps) {
    const mappings = isHttpApiStep(step) ? httpStepOutputs(step, getFlowHttpApi(flow, step.operation, genericApis)) : step.outputs ?? [];
    for (const mapping of mappings) {
      const scoped = flow.variables?.find((variable) => variable.name === mapping.name || mapping.name?.startsWith(`${variable.name}.`));
      if (scoped?.scope === "step" && scoped.stepId !== stepId) continue;
      add(mapping.name, mapping.type ?? (step.type === "whatsapp" ? "text" : "auto"),
        step.type === "whatsapp" ? "Entrada del huésped" : "Salidas de APIs", step.name);
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
}
