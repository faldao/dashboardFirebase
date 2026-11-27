import { conversationApiFields, FLOW_ASSISTANT_MESSAGE_VARIABLE, FLOW_CONVERSATION_HISTORY_VARIABLE, FLOW_USER_MESSAGE_VARIABLE } from "./flow-http.mjs";
import { prepareHttpRequest } from "./http-api.mjs";
import { StudioHttpError } from "./http-api-secrets.mjs";

const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const invalid = (message) => { throw new StudioHttpError(400, message); };

/** Preserve literal braces from guest/assistant text when a resolved JSON body passes through the executor. */
export function materializeConversationJson(body, variables, prefix = "studio_conversation_literal_") {
  let index = 0;
  const literals = Object.create(null);
  const walk = (value) => {
    if (typeof value === "string" && value.includes("{{")) {
      let key;
      do { key = `${prefix}${index++}`; } while (Object.hasOwn(variables, key));
      literals[key] = value;
      return `{{${key}}}`;
    }
    if (Array.isArray(value)) return value.map(walk);
    return object(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)])) : value;
  };
  return { body: JSON.stringify(walk(body)), variables: { ...variables, ...literals } };
}

function readHistory(history) {
  if (!Array.isArray(history) || history.length > 20 || history.some((entry) => !object(entry) ||
      Object.keys(entry).some((key) => !["role", "content"].includes(key)) || !["user", "assistant"].includes(entry.role) ||
      typeof entry.content !== "string" || !entry.content.trim() || entry.content.length > 4096) ||
      Buffer.byteLength(JSON.stringify(history), "utf8") > 16384) {
    invalid("El historial de la conversación no tiene un formato válido. Reiniciá la prueba.");
  }
  return structuredClone(history);
}

function reservationHandler(request) {
  try {
    const url = new URL(request.url);
    return url.origin === 'https://viproomertest5.vercel.app'
      ? /^\/api\/chatExtractWithRespuestaIAHandler([123])(?:\.(?:js|mjs))?\/?$/u.exec(url.pathname)?.[1] : null;
  } catch { return null; }
}

function requestObject(value) {
  if (object(value)) return value;
  if (typeof value !== 'string' || value.length > 300000) return null;
  try { const parsed = JSON.parse(value); return object(parsed) ? parsed : null; } catch { return null; }
}

/** Upgrade saved requests at execution time. Immutable snapshots and generic external API requests stay intact. */
export function prepareConversationHttpRequest(config, variables, options = {}) {
  const fields = conversationApiFields(config);
  if (!fields || !object(variables)) return { config, variables };
  const handler = reservationHandler(config), nrRequest = handler ? requestObject(variables.nr_request) : null;
  const hasRuntimeContext = Object.hasOwn(variables, FLOW_ASSISTANT_MESSAGE_VARIABLE) || Object.hasOwn(variables, FLOW_CONVERSATION_HISTORY_VARIABLE);
  const hasProbeMetadata = handler && (nrRequest?.interpretar_cambios === true || variables['nr_request.interpretar_cambios'] === true ||
    typeof config.body === 'string' && /"interpretar_cambios"\s*:/u.test(config.body));
  if (!hasRuntimeContext && !hasProbeMetadata) return { config, variables };
  // Some immutable copies supplied the internal request as JSON text. Normalize
  // only this private variable; the saved request definition stays untouched.
  if (nrRequest && typeof variables.nr_request === 'string') variables = { ...variables, nr_request: nrRequest };
  let resolved, body;
  try {
    resolved = prepareHttpRequest(config, variables, options);
    body = JSON.parse(resolved.body);
  } catch (error) { invalid(error.message || "No se pudo resolver la solicitud de conversación."); }
  if (!object(body)) invalid("La solicitud de conversación necesita un objeto JSON.");
  const probe = handler === '1' && (body.interpretar_cambios === true || nrRequest?.interpretar_cambios === true || variables['nr_request.interpretar_cambios'] === true);
  // The marker belongs to the orchestrator. Legacy handlers retain their exact
  // body contract; an H1 interpretation probe must never authorize confirmation.
  if (handler) delete body.interpretar_cambios;
  const visible = variables[FLOW_ASSISTANT_MESSAGE_VARIABLE];
  if (Object.hasOwn(variables, FLOW_ASSISTANT_MESSAGE_VARIABLE)) {
    if (typeof visible !== "string") invalid("La última respuesta visible debe ser texto.");
    body[fields.previous] = visible.slice(0, 4000);
  }
  if (probe) body.respuesta_ia = '';
  if (Object.hasOwn(variables, FLOW_USER_MESSAGE_VARIABLE)) {
    const current = variables[FLOW_USER_MESSAGE_VARIABLE];
    if (typeof current !== "string" || current.length > 4096) invalid("El mensaje actual del huésped no es válido.");
    if (!fields.preserveRequestMessage) body.user_message = current;
  }
  if (fields.history && Object.hasOwn(variables, FLOW_CONVERSATION_HISTORY_VARIABLE)) {
    body[fields.history] = readHistory(variables[FLOW_CONVERSATION_HISTORY_VARIABLE]);
  }
  const materialized = materializeConversationJson(body, variables);
  return { config: { ...config, body: materialized.body }, variables: materialized.variables };
}
