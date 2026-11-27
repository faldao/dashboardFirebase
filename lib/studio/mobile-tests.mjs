import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import { validateFlow, getTargetFlowId } from "./flow-model.mjs";
import { getFlowHttpApi, isHttpApiStep } from "./flow-http.mjs";
import { prepareHttpRequest } from "./http-api.mjs";
import { StudioHttpError } from "./http-api-secrets.mjs";
import { materializeConversationJson, prepareConversationHttpRequest } from "./conversation-http.mjs";

export const MOBILE_TEST_COLLECTION = "studio_mobile_tests";
export const MOBILE_DEFAULT_VERSION = "guest-contact-profile-v1";
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const MAX_BYTES = 700 * 1024;
const TTL = 30 * 86400000;
const ORIGIN = "https://viproomertest5.vercel.app";
const SIMPLE_PATHS = new Set(['inicioConversacion', 'datosUsuario', 'buscarReserva', 'reservaFutura', 'consultas', 'modificarReserva']);
const PATHS = new Set(["entryPoint", "chatExtractWithRespuestaIAHandler0", "chatExtractWithRespuestaIAHandler1", "chatExtractWithRespuestaIAHandler2", "chatExtractWithRespuestaIAHandler3", "identifyReservation", "reservationGuest", "guestAssistance", ...SIMPLE_PATHS]);
const json = (value) => JSON.stringify(value);
const copy = (value) => JSON.parse(json(value));
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const invalid = (message) => { throw new StudioHttpError(400, message); };

function secrets(value, depth = 0) {
  if (depth > 24) invalid("La configuración del flujo tiene demasiados niveles.");
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) invalid("La configuración contiene un campo reservado.");
    if (/^(?:password|token|access_token|refresh_token|client_secret|api_key|private_key|secret)$/iu.test(key) &&
        item != null && item !== "" && !(typeof item === "string" && /^\{\{[^{}]+\}\}$/u.test(item))) {
      invalid("Guardá los secretos como credenciales del backend antes de compartir una prueba.");
    }
    if (key === "body" && typeof item === "string") {
      try { secrets(JSON.parse(item), depth + 1); } catch (error) { if (error instanceof StudioHttpError) throw error; }
    } else secrets(item, depth + 1);
  }
}

/** Copy only reachable definitions. Versions, conversations and initial variable values never leave this browser. */
export function prepareMobileTest(input) {
  if (!record(input) || !Array.isArray(input.flows) || input.flows.length > 100 ||
      !Array.isArray(input.genericApis ?? []) || (input.genericApis?.length ?? 0) > 200) invalid("Revisá los flujos que querés probar.");
  const all = new Map(input.flows.map((flow) => [flow?.id, flow]));
  if (!all.has(input.flowId) || all.size !== input.flows.length) invalid("Elegí un flujo guardado con identificadores únicos.");
  const selected = [], pending = [input.flowId], visited = new Set(), usedGeneric = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const flow = all.get(id);
    if (!record(flow) || !Array.isArray(flow.steps) || flow.steps.length > 200) invalid("Un flujo de destino no está disponible o tiene demasiados pasos.");
    const { versions, publishedSnapshot, ...definition } = flow;
    const clean = copy(definition);
    // Only definitions are needed by the executor. No arbitrary workspace metadata or chat fixtures.
    const allowed = ["id", "name", "description", "startStepId", "steps", "apis", "prompts", "exampleKey", "variables"];
    const projected = Object.fromEntries(allowed.filter((key) => clean[key] !== undefined).map((key) => [key, clean[key]]));
    projected.variables = (projected.variables || []).map(({ id: variableId, name, type, scope, stepId }) =>
      ({ id: variableId, name, type, scope, stepId })).map((item) => JSON.parse(json(item)));
    const usedApis = new Set();
    for (const step of projected.steps) {
      for (const target of [step.defaultNextStepId, step.errorNextStepId, ...(step.conditions || []).map((condition) => condition.nextStepId)]) {
        const destination = getTargetFlowId(target);
        if (destination) pending.push(destination);
      }
      if (isHttpApiStep(step)) {
        const api = getFlowHttpApi(flow, step.operation, input.genericApis || []);
        if (api?.scope === "exclusive") usedApis.add(api.id);
        else if (api) usedGeneric.add(api.id);
      }
    }
    projected.apis = (projected.apis || []).filter((api) => usedApis.has(api.id));
    selected.push(projected);
  }
  const genericApis = copy((input.genericApis || []).filter((api) => usedGeneric.has(api.id)));
  const errors = selected.flatMap((flow) => validateFlow(flow, selected, genericApis));
  if (errors.length) invalid(`El flujo necesita correcciones antes de probarlo: ${errors.slice(0, 3).join(" ")}`);
  const snapshot = { name: selected.find((flow) => flow.id === input.flowId).name, flowId: input.flowId, flows: selected, genericApis };
  secrets(snapshot);
  if (Buffer.byteLength(json(snapshot)) > MAX_BYTES) invalid("La prueba supera los 700 KiB. Reducí las definiciones incluidas.");
  return snapshot;
}

function aad(id, owner, createdAt, expiresAt) { return Buffer.from(json(["studio-mobile.v1", id, owner, createdAt, expiresAt])); }
function seal(snapshot, metadata, key) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(metadata.id, metadata.owner, metadata.createdAt, metadata.expiresAt));
  const ciphertext = Buffer.concat([cipher.update(json(snapshot), "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), ciphertext: ciphertext.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}
function open(value, metadata, key) {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(value.iv, "base64"));
    decipher.setAAD(aad(metadata.id, metadata.owner, metadata.createdAt, metadata.expiresAt));
    decipher.setAuthTag(Buffer.from(value.tag, "base64"));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.ciphertext, "base64")), decipher.final()]).toString("utf8"));
  } catch { throw new StudioHttpError(409, "No se puede abrir esta prueba. Generá un nuevo enlace desde el editor."); }
}

export function createMobileTestStore(collection, key, { now = Date.now, createDefault, defaultVersion = MOBILE_DEFAULT_VERSION } = {}) {
  if (typeof defaultVersion !== 'string' || !/^[a-z0-9-]{1,80}$/u.test(defaultVersion)) throw new Error('Versión de prueba inicial inválida.');
  async function create(input, owner, fixedId) {
    const snapshot = prepareMobileTest(input), id = fixedId || randomUUID(), createdAt = now(), expiresAt = createdAt + TTL;
    const metadata = { id, owner, createdAt, expiresAt };
    await collection.doc(id).create({ owner, createdAt, expiresAt, box: seal(snapshot, metadata, key) });
    return { id, name: snapshot.name, flowId: snapshot.flowId, createdAt, expiresAt };
  }
  async function load(id, owner) {
    if (!ID.test(id || "")) throw new StudioHttpError(404, "El enlace de prueba no es válido.");
    const doc = await collection.doc(id).get(), stored = doc.exists && doc.data();
    // Do not disclose whether another operator owns this ID.
    if (!stored || stored.owner !== owner) throw new StudioHttpError(404, "No se encontró esta prueba para tu cuenta.");
    if (stored.expiresAt <= now()) throw new StudioHttpError(410, "Este enlace de prueba venció. Generá uno nuevo desde el editor.");
    const metadata = { id, owner, createdAt: stored.createdAt, expiresAt: stored.expiresAt };
    return { ...open(stored.box, metadata, key), id, createdAt: stored.createdAt, expiresAt: stored.expiresAt };
  }
  return {
    create, load,
    async default(owner) {
      if (!createDefault) throw new StudioHttpError(404, "Generá un enlace de prueba desde el editor de Flujos.");
      // A bucket cannot outlive the snapshot TTL, including in months with 31 days.
      const stamp = Math.floor(now() / TTL);
      const digest = createHmac("sha256", key).update(`mobile-default.v3:${defaultVersion}:${owner}:${stamp}`).digest("hex").slice(0, 32);
      const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20)}`;
      try { return await load(id, owner); } catch (error) { if (error.status !== 404) throw error; }
      try { await create(await createDefault(), owner, id); } catch (error) { if (error.code !== 6 && error.code !== "already-exists") throw error; }
      return load(id, owner);
    },
  };
}

function stable(value) {
  const ordered = (item) => Array.isArray(item) ? item.map(ordered) : record(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, ordered(item[key])])) : item;
  return json(ordered(value));
}

/** Only requests present in this immutable snapshot can run; force protected application endpoints into simulation. */
export function prepareMobileExecution(snapshot, config, variables, { internalOrigin } = {}) {
  const definitions = [...snapshot.genericApis, ...snapshot.flows.flatMap((flow) => flow.apis || [])];
  const originalRequest = definitions.find((api) => stable(api.request) === stable(config))?.request;
  if (!originalRequest || !record(variables)) invalid("Esta solicitud no pertenece a la prueba abierta.");
  let simple = false;
  try {
    const original = new URL(originalRequest.url);
    simple = original.origin === ORIGIN && SIMPLE_PATHS.has(original.pathname.replace(/^\/api\//u, '').replace(/\.(?:js|mjs)$/u, ''));
  } catch { /* The normal request validation below reports invalid endpoints. */ }
  const sessionField = simple ? 'id_sesion' : 'session_id';
  const sessionPattern = new RegExp(`^studio_${snapshot.id}_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`, "u");
  if (!sessionPattern.test(variables[sessionField] || "")) invalid("Reiniciá la conversación para generar una sesión de prueba válida.");
  const contextual = prepareConversationHttpRequest(originalRequest, variables, { internalOrigin });
  const request = contextual.config;
  variables = contextual.variables;
  let resolved;
  try { resolved = prepareHttpRequest(request, variables, { internalOrigin }); }
  catch (error) { invalid(error.message); }
  const endpoint = resolved.url.pathname.replace(/^\/api\//u, "").replace(/\.(?:js|mjs)$/u, "");
  if (resolved.url.origin !== ORIGIN || resolved.method !== "POST" || !PATHS.has(endpoint) || resolved.url.search || request.bodyFormat !== "json") {
    invalid("Esta API no tiene un modo de prueba seguro para celular. Probala desde el editor de APIs.");
  }
  let body;
  try { body = JSON.parse(resolved.body); } catch { invalid("Esta API necesita un cuerpo JSON válido."); }
  if (!record(body) || body[sessionField] !== variables[sessionField]) invalid("La llamada debe conservar el identificador de esta conversación.");
  // The simple endpoints only update their isolated conversation/session state.
  // Keep their five-field contract; simulation is mandatory only for the legacy
  // endpoints that can register reservation requests or import contact data.
  const materialized = materializeConversationJson(simple ? body : { ...body, simulation: true }, variables, "studio_mobile_literal_");
  return { config: { ...request, query: [], headers: request.headers || [], body: materialized.body }, variables: materialized.variables, endpoint };
}

/** Bind polling/test replies to a private snapshot that actually executes Consultas. */
export function validateMobileConsultasSession(snapshot, sessionId) {
  const flow = snapshot?.flows?.find(item => item.id === '96a887d1-3364-4f09-8d71-c0649e88000d');
  const available = flow?.steps?.some(step => {
    if (!isHttpApiStep(step)) return false;
    const request = getFlowHttpApi(flow,step.operation,snapshot.genericApis || [])?.request;
    try { const url = new URL(request?.url);return request.method === 'POST' && url.origin === ORIGIN && url.pathname === '/api/consultas' && !url.search && !url.hash; }
    catch { return false; }
  });
  if (!ID.test(snapshot?.id || '') || !available) invalid('Esta prueba no contiene el flujo Consultas.');
  const sessionPattern = new RegExp(`^studio_${snapshot.id}_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`,'u');
  if (!sessionPattern.test(sessionId || '')) invalid('La sesión no pertenece a esta prueba de Consultas.');
  return sessionId;
}
