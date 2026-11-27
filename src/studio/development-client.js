import { studioOperatorAuth } from "./operator-auth.js";

const ACTIONS = new Set(["diagnostics", "list", "create", "load", "instruct", "cancel", "preview", "checks", "files", "file_read", "file_write", "diff", "versions", "commit", "deploy_preview", "publish", "events"]);
const WRITES = new Set(["create", "instruct", "cancel", "preview", "checks", "file_write", "commit", "deploy_preview", "publish"]);
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const auth = studioOperatorAuth;
async function operatorAccess() {
  const user = auth().currentUser;
  if (!user || user.isAnonymous) throw new DevelopmentClientError("Ingresá con tu cuenta de operador para abrir Desarrollo.", { status: 401 });
  const token = await user.getIdToken();
  if (auth().currentUser?.uid !== user.uid) throw new DevelopmentClientError("La cuenta de operador cambió. Volvé a cargar Desarrollo.", { status: 401 });
  return { token, uid: user.uid };
}
export class DevelopmentClientError extends Error {
  constructor(message, details = {}) { super(message); this.name = "DevelopmentClientError"; Object.assign(this, details); }
}
export function safeDevelopmentPath(value) {
  if (typeof value !== "string" || !value || value.length > 2048 || value.startsWith("/") || value.includes("\\") || value.includes(":") || /[\x00-\x1f\x7f]/u.test(value) || value.split("/").some(part => !part || part === "." || part === "..")) throw new DevelopmentClientError("El archivo no tiene una ruta válida dentro de la tarea.");
  return value;
}
export function createDevelopmentSSEDecoder(onEvent) {
  let buffer = "", frame = { data: [], event: "", id: undefined };
  const flush = () => {
    if (frame.data.length) {
      const text = frame.data.join("\n");
      if (text !== "[DONE]") {
        let data; try { data = JSON.parse(text); } catch { throw new DevelopmentClientError("La actualización en vivo no es válida.", { code: "STREAM_INVALID" }); }
        onEvent({ type: frame.event || "message", id: frame.id, data });
      }
    }
    frame = { data: [], event: "", id: undefined };
  };
  function line(value) {
    if (!value) return flush();
    if (value.startsWith(":")) return;
    const colon = value.indexOf(":"), field = colon < 0 ? value : value.slice(0, colon), raw = colon < 0 ? "" : value.slice(colon + 1), content = raw.startsWith(" ") ? raw.slice(1) : raw;
    if (field === "data") frame.data.push(content);
    else if (field === "event") frame.event = content;
    else if (field === "id" && !content.includes("\0") && content.length <= 1024) frame.id = content;
  }
  return {
    feed(chunk, final = false) {
      buffer += chunk;
      if (buffer.length + frame.data.reduce((sum, value) => sum + value.length, 0) > 1048576) throw new DevelopmentClientError("La actualización en vivo excedió el tamaño admitido.", { code: "STREAM_INVALID" });
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) { line(buffer.slice(0, end).replace(/\r$/u, "")); buffer = buffer.slice(end + 1); }
      if (final) { if (buffer) line(buffer.replace(/\r$/u, "")); buffer = ""; flush(); }
    },
  };
}

export function createDevelopmentClient({ fetchImpl = globalThis.fetch, getAccess = operatorAccess,
  isCurrent = uid => auth().currentUser?.uid === uid, makeOperationId = () => globalThis.crypto.randomUUID() } = {}) {
  async function access() {
    try { return await getAccess(); }
    catch (failure) { if (failure instanceof DevelopmentClientError) throw failure; throw new DevelopmentClientError("Tu sesión venció. Volvé a ingresar como operador.", { status: 401 }); }
  }
  function current(session) { if (!isCurrent(session.uid)) throw new DevelopmentClientError("La cuenta de operador cambió. Se descartó la respuesta anterior.", { status: 401, code: "SESSION_CHANGED" }); }
  async function request(action, payload = {}, { signal } = {}) {
    if (!ACTIONS.has(action)) throw new DevelopmentClientError("La operación de Desarrollo no está disponible.");
    if (["file_read", "file_write"].includes(action)) safeDevelopmentPath(payload.path);
    const writing = WRITES.has(action), operationId = writing ? payload.operationId || makeOperationId() : undefined;
    if (writing && !UUID.test(operationId || "")) throw new DevelopmentClientError("La operación necesita un identificador válido.");
    const session = await access(); current(session);
    let response;
    try {
      response = await fetchImpl("/api/development", { method: "POST", headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, action, ...(operationId ? { operationId } : {}) }), signal: signal || AbortSignal.timeout(writing ? 60000 : 20000), cache: "no-store", redirect: "error" });
    } catch (failure) {
      if (signal?.aborted) throw failure;
      throw new DevelopmentClientError(writing ? "No se pudo confirmar la operación. Actualizá el estado de la tarea antes de repetirla." : "No pudimos contactar a Desarrollo. Revisá la conexión.", { code: "NETWORK_UNCONFIRMED", operationId, uncertain: writing });
    }
    const data = await response.json().catch(() => null); current(session);
    if (!response.ok || !record(data)) {
      throw new DevelopmentClientError(typeof data?.error === "string" ? data.error : typeof data?.error?.message === "string" ? data.error.message
        : response.status === 409 ? "La revisión de la tarea cambió. Actualizala antes de guardar." : "No se pudo completar la operación de Desarrollo.",
      { status: response.status, code: data?.code, operationId, uncertain: writing && (!record(data) || response.status >= 500) });
    }
    return data;
  }
  async function stream(taskId, { after = "", signal, onEvent = () => {}, onOpen = () => {} } = {}) {
    const session = await access(); current(session);
    const query = new URLSearchParams({ taskId, ...(after !== "" && after != null ? { after: String(after) } : {}) });
    const response = await fetchImpl(`/api/development-events?${query}`, { method: "GET", headers: { Authorization: `Bearer ${session.token}`, Accept: "text/event-stream" }, signal, cache: "no-store", redirect: "error" });
    current(session);
    if (!response.ok) throw new DevelopmentClientError("No pudimos abrir las actualizaciones en vivo.", { status: response.status, code: "STREAM_UNAVAILABLE" });
    if (!response.headers?.get("content-type")?.includes("text/event-stream") || !response.body?.getReader) throw new DevelopmentClientError("Este entorno no ofrece actualizaciones en vivo.", { code: "STREAM_UNAVAILABLE" });
    onOpen();
    const reader = response.body.getReader(), text = new TextDecoder(); let cursor = after;
    const parser = createDevelopmentSSEDecoder(event => { current(session); if (event.id !== undefined || event.data?.cursor !== undefined) cursor = event.id ?? event.data.cursor; onEvent(event); });
    try {
      while (!signal?.aborted) { const next = await reader.read(); if (next.done) { parser.feed(text.decode(), true); break; } parser.feed(text.decode(next.value, { stream: true })); }
      return { cursor };
    } finally { await reader.cancel().catch(() => {}); }
  }
  return { request, stream };
}
export const developmentClient = createDevelopmentClient();

export function developmentAgentActive(task) {
  const active = new Set(["starting", "queued", "running", "working", "in_progress", "cancelling", "canceling", "stopping"]);
  return task?.agent?.status ? active.has(String(task.agent.status).toLowerCase()) : active.has(String(task?.state || "").toLowerCase());
}
export function developmentTaskBusy(task) {
  return Boolean(task?.activeOperation?.id) || developmentAgentActive(task) || ["reconnecting", "preparing", "creating", "queued", "running", "stopping", "provisioning", "previewing", "checking", "committing", "deploying", "publishing"].includes(String(task?.state || "").toLowerCase());
}
export function developmentChatBlocked(task, { pending = false, fileDirty = false } = {}) {
  return pending || fileDirty || (developmentTaskBusy(task) && !(task?.pendingInput && task?.activeOperation?.id));
}
export function acceptDevelopmentTask(previous, next) {
  if (!next || typeof next.id !== "string" || !Object.hasOwn(next, "revision") || !(next.revision === null || typeof next.revision === "string" || Number.isSafeInteger(next.revision))) throw new DevelopmentClientError("El servidor devolvió una tarea incompleta.");
  return previous?.id === next.id && Number.isSafeInteger(previous.cursor) && Number.isSafeInteger(next.cursor) && previous.cursor > next.cursor ? previous : next;
}
export const developmentRevisionLabel = value => value == null ? "pendiente" : typeof value === "string" && value.length > 12 ? value.slice(0, 8) : String(value);
export function developmentCanDeploy(task) {
  return Boolean(task?.currentSha && task.savedRevision === task.revision && task.verifiedRevision != null && task.verifiedRevision === task.revision
    && task.checks?.some(check => check.required) && task.checks.every(check => !check.required || (check.state === "passed" && !check.stale && check.revision === task.revision))
    && task.versions?.some(version => version.sha === task.currentSha && version.revision === task.verifiedRevision));
}
export function developmentConfigured(configuration) { return configuration?.configured === true || configuration?.ready === true; }
export function developmentCapability(configuration, action) {
  return Object.hasOwn(configuration?.capabilities || {}, action) ? configuration.capabilities[action] === true : developmentConfigured(configuration);
}
export function developmentConfigurationReasons(configuration) {
  const values = configuration?.reasons || configuration?.missing || configuration?.issues || [];
  return (Array.isArray(values) ? values : [values]).map(value => typeof value === "string" ? value : value?.message || value?.reason || value?.label || "").filter(Boolean);
}
export function developmentStatusLabel(value) {
  return ({ idle: "En espera", new: "Nueva", reconnecting: "Reconectando con el agente", preparing: "Preparando tarea", creating: "Creando entorno", provisioning: "Preparando entorno", queued: "En cola", starting: "Iniciando agente", running: "En ejecución", working: "Agente trabajando", in_progress: "En curso",
    waiting: "En espera", requires_action: "Espera tu respuesta", unconfigured: "Sin configurar", not_configured: "Sin configurar", waiting_input: "Espera tu respuesta", awaiting_input: "Espera tu respuesta", paused: "Pausada", ready: "Lista", completed: "Completada", succeeded: "Correcta", passed: "Correcta", failed: "Falló", error: "Error", cancelled: "Detenida", canceled: "Detenida", cancelling: "Deteniendo agente", stopping: "Deteniendo agente", checking: "Verificando", deploying: "Desplegando", publishing: "Publicando" })[String(value || "").toLowerCase()] || (typeof value === "string" ? value : "") || "Sin estado informado";
}
export function safeDevelopmentUrl(value) {
  try { const url = new URL(value); if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".") || url.hostname.endsWith(".local") || url.hostname.endsWith(".internal") || /^[\d.]+$/u.test(url.hostname)) return null; return url.href; } catch { return null; }
}
export function developmentPreviewState(preview, parentOrigin = globalThis.location?.origin) {
  let url = safeDevelopmentUrl(preview?.url), reason = preview?.reason || "";
  if (url && new URL(url).origin === parentOrigin) { url = null; reason = "El preview debe usar un origen distinto al Studio."; }
  const ready = ["ready", "running"].includes(String(preview?.status || "").toLowerCase());
  return { url, ready, embed: Boolean(url && ready && preview?.canEmbed === true), reason };
}
export function developmentDiffFiles(diff) {
  const files = Array.isArray(diff) ? diff : diff?.files;
  const patch = typeof diff === "string" ? diff : diff?.patch || diff?.text;
  const parsed = typeof patch !== "string" || !patch.trim() ? [] : patch.split(/(?=^diff --git )/gmu).filter(Boolean).map(section => {
    const paths = /^diff --git a\/(.+) b\/(.+)$/mu.exec(section);
    return { path: paths?.[2] || "Cambios", oldPath: paths?.[1], patch: section, status: /^new file mode /mu.test(section) ? "added" : /^deleted file mode /mu.test(section) ? "deleted" : "modified" };
  });
  if (Array.isArray(files) && files.length) return files.map(item => {
    const path = item.path || item.file || item.newPath;
    return { ...parsed.find(entry => entry.path === path), ...item, path, status: ({ A: "added", M: "modified", D: "deleted", R: "renamed" })[item.status] || item.status || "modified" };
  });
  return parsed;
}
