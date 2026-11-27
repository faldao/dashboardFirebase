import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getApp, getApps } from "firebase/app";
import { getAuth, onAuthStateChanged } from "firebase/auth";
import { useBlocker } from "react-router-dom";
import { ArrowLeft, Bot, Check, ChevronDown, CircleAlert, MessageCircle, Pause, Play, RefreshCw, Search, Send } from "lucide-react";
import { useHttpBackend } from "./HttpBackend";
import { Modal } from "./StudioShell";
import ConversationHandoff, { ConversationHandoffBadge } from "./ConversationHandoff";
import { useAgentWorkspace } from "./AgentWorkspace";
import "./conversations.css";

const operatorAuth = () => getAuth(getApps().find(app => app.name === "studio-http-operator") || getApp());
const normalize = value => String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("es");
const timestamp = value => {
  const date = new Date(value || 0);
  return Number.isNaN(date.getTime()) ? 0 : date.getTime();
};
const when = (value, full = false) => timestamp(value) ? new Date(value).toLocaleString("es-AR", full
  ? { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }
  : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "Sin fecha";
const iso = value => timestamp(value) ? new Date(value).toISOString() : undefined;
const chatDate = value => timestamp(value) ? new Date(value).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "Sin fecha";
const chatTime = value => timestamp(value) ? new Date(value).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "";
const name = conversation => conversation?.contactName?.trim() || "Contacto sin nombre";
const initials = conversation => (conversation?.contactName || "WA").split(/\s+/).slice(0, 2).map(part => part[0]).join("").toLocaleUpperCase("es");
const merge = (previous, incoming, descending = false) => [...new Map([...previous, ...incoming].map(item => [item.id, item])).values()]
  .sort((a, b) => (descending ? -1 : 1) * (timestamp(descending ? a.updatedAt || a.createdAt : a.createdAt) - timestamp(descending ? b.updatedAt || b.createdAt : b.createdAt)) || a.id.localeCompare(b.id));
const mergeMessages = (previous, incoming, source) => source === "simulations"
  ? [...new Map([...previous, ...incoming].map(item => [item.id, item])).values()]
    .sort((a, b) => (Number.isFinite(a.sequence) ? a.sequence : Number.MAX_SAFE_INTEGER) - (Number.isFinite(b.sequence) ? b.sequence : Number.MAX_SAFE_INTEGER))
  : merge(previous, incoming);
const statusLabel = status => ({ sending: "En proceso", sent: "Enviado a WhatsApp", delivered: "Entregado", read: "Leído", failed: "No enviado", uncertain: "Sin confirmación" })[status] || "Sin estado de entrega";
const isUncertain = message => !message || !["sent", "delivered", "read", "failed"].includes(message.status);
const definiteConflict = new Set(["BOT_PAUSED", "WINDOW_CLOSED", "CONVERSATION_BUSY", "LEASE_LOST", "REQUEST_CONFLICT"]);

async function conversationApi(uid, action, payload = {}, signal) {
  const user = operatorAuth().currentUser;
  if (!user || user.isAnonymous || user.uid !== uid) throw Object.assign(new Error("Iniciá sesión con una cuenta de operador habilitada."), { status: 401 });
  let token;
  try { token = await user.getIdToken(); }
  catch { throw Object.assign(new Error("Tu sesión venció. Volvé a ingresar con la cuenta de operador."), { status: 401 }); }
  const read = action === "list" || action === "messages";
  const query = new URLSearchParams({ action, ...Object.fromEntries(Object.entries(payload).filter(([, value]) => value != null && value !== "")) });
  let response;
  try {
    response = await fetch(read ? `/api/conversations?${query}` : "/api/conversations", {
      method: read ? "GET" : "POST", headers: { Authorization: `Bearer ${token}`, ...(!read ? { "Content-Type": "application/json" } : {}) },
      ...(!read ? { body: JSON.stringify({ action, ...payload }) } : {}), signal: signal || AbortSignal.timeout(read ? 15000 : 30000), cache: "no-store", redirect: "error",
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("No pudimos contactar al servidor. Revisá tu conexión.");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error(typeof body?.error === "string" ? body.error : "No se pudo completar la solicitud."), { status: response.status, code: body?.code });
  }
  return body;
}

function Notice({ children, retry, busy = false }) {
  return <div className="conversations-notice" role="alert"><CircleAlert size={17} /><p>{children}</p>{retry && <button type="button" disabled={busy} onClick={retry}>Reintentar</button>}</div>;
}

export default function ConversationsPage() {
  const agentScope = useAgentWorkspace();
  return <AgentConversationsPage key={agentScope?.agentId || "legacy"} agentId={agentScope?.agentId} />;
}

function AgentConversationsPage({ agentId }) {
  const api = useCallback((uid, action, payload = {}, signal) => conversationApi(uid, action, { ...payload, ...(agentId ? { agentId } : {}) }, signal), [agentId]);
  const { editorProps: { backendAccess, backendReady, onRequestAccess }, access } = useHttpBackend();
  const [uid, setUid] = useState(null);
  const [source, setSource] = useState("whatsapp");
  const [conversations, setConversations] = useState([]);
  const [listCursor, setListCursor] = useState(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState("");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messageCursor, setMessageCursor] = useState(null);
  const [messageLoading, setMessageLoading] = useState(false);
  const [messageError, setMessageError] = useState("");
  const [drafts, setDrafts] = useState({});
  const [unconfirmed, setUnconfirmed] = useState({});
  const [operation, setOperation] = useState(null);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [lastUpdated, setLastUpdated] = useState(null);
  const selected = useRef(selectedId);
  const activeUid = useRef(uid);
  const pendingAttempts = useRef(unconfirmed);
  const listBusy = useRef(null);
  const messageBusy = useRef(null);
  const sourceRevision = useRef(0);
  const activeSource = useRef(source);
  const listInitialized = useRef(false);
  const mutationVersion = useRef(0);
  const mutationBusy = useRef(false);
  const timeline = useRef(null);
  const scroll = useRef(null);
  selected.current = selectedId;
  activeUid.current = uid;
  pendingAttempts.current = unconfirmed;
  const ready = backendReady && backendAccess && Boolean(uid);
  const current = detail?.id === selectedId ? detail : conversations.find(item => item.id === selectedId);
  const simulations = source === "simulations";
  const readOnly = simulations || current?.readOnly === true || current?.source === "simulation";
  const draft = drafts[selectedId] || "";
  const unresolved = unconfirmed[selectedId];
  const visible = useMemo(() => conversations.filter(item => normalize(`${item.contactName || ""} ${item.phone || ""} ${item.preview || ""}`).includes(normalize(search))), [conversations, search]);
  const hasUnsaved = Boolean(operation || Object.values(drafts).some(value => value.trim()) || Object.keys(unconfirmed).length);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => hasUnsaved && currentLocation.pathname !== nextLocation.pathname);

  function changeSource(nextSource) {
    if (nextSource === source || hasUnsaved || mutationBusy.current) return;
    sourceRevision.current += 1;
    activeSource.current = nextSource;
    selected.current = null;
    listBusy.current = null; messageBusy.current = null; listInitialized.current = false; scroll.current = null;
    setSource(nextSource); setSelectedId(null); setConversations([]); setDetail(null); setMessages([]); setSearch("");
    setDrafts({}); setUnconfirmed({});
    setListCursor(null); setMessageCursor(null); setListError(""); setMessageError(""); setActionError("");
    setListLoading(false); setMessageLoading(false); setNotice(""); setLastUpdated(null);
  }

  useEffect(() => onAuthStateChanged(operatorAuth(), user => setUid(user && !user.isAnonymous ? user.uid : null)), []);
  useEffect(() => {
    setConversations([]); setSelectedId(null); setDetail(null); setMessages([]); setDrafts({}); setUnconfirmed({});
    setListCursor(null); setListError(""); setMessageError(""); setActionError(""); setNotice(""); setLastUpdated(null);
    listInitialized.current = false;
  }, [uid]);

  const loadList = useCallback(async ({ cursor, signal, quiet = false } = {}) => {
    if (!ready || activeSource.current !== source || listBusy.current || mutationBusy.current) return;
    const version = mutationVersion.current;
    const revision = sourceRevision.current;
    const request = {};
    listBusy.current = request;
    if (!quiet) setListLoading(true);
    try {
      const result = await api(uid, "list", { cursor, source }, signal);
      if (activeUid.current !== uid || signal?.aborted || mutationVersion.current !== version || sourceRevision.current !== revision || activeSource.current !== source) return;
      if (!Array.isArray(result.conversations)) throw new Error("El servidor devolvió un listado incompleto.");
      const incoming = result.conversations.filter(item => item && typeof item.id === "string");
      setConversations(previous => merge(previous, incoming, true));
      if (cursor || !listInitialized.current) setListCursor(result.nextCursor || null);
      listInitialized.current = true;
      setListError(""); setLastUpdated(new Date().toISOString());
    } catch (error) {
      if (!signal?.aborted && activeUid.current === uid && mutationVersion.current === version && sourceRevision.current === revision && activeSource.current === source) setListError(error.message);
    } finally {
      if (listBusy.current === request) listBusy.current = null;
      if (activeUid.current === uid && sourceRevision.current === revision && activeSource.current === source) setListLoading(false);
    }
  }, [ready, uid, source, api]);

  const loadMessages = useCallback(async ({ conversationId = selected.current, before, signal, quiet = false, reset = false } = {}) => {
    if (!ready || activeSource.current !== source || !conversationId || messageBusy.current || mutationBusy.current) return;
    const version = mutationVersion.current;
    const revision = sourceRevision.current;
    const request = {};
    messageBusy.current = request;
    if (!quiet) setMessageLoading(true);
    try {
      const result = await api(uid, "messages", { conversationId, before, source }, signal);
      if (activeUid.current !== uid || selected.current !== conversationId || signal?.aborted || mutationVersion.current !== version || sourceRevision.current !== revision || activeSource.current !== source) return;
      if (!Array.isArray(result.messages) || result.conversation?.id !== conversationId) throw new Error("El servidor devolvió una conversación incompleta.");
      const incoming = result.messages.filter(item => item && typeof item.id === "string" && typeof item.text === "string");
      const element = timeline.current;
      scroll.current = before ? { height: element?.scrollHeight || 0, top: element?.scrollTop || 0 }
        : reset || !element || element.scrollHeight - element.scrollTop - element.clientHeight < 100 ? "bottom" : null;
      setDetail(result.conversation);
      setMessages(previous => mergeMessages(reset ? [] : previous, incoming, source));
      const attempt = source === "whatsapp" && pendingAttempts.current[conversationId];
      const outcome = attempt && incoming.find(message => message.requestId === attempt.requestId);
      if (outcome && !isUncertain(outcome)) {
        setUnconfirmed(previous => { const next = { ...previous }; delete next[conversationId]; return next; });
        if (outcome.status === "failed") setActionError("El mensaje no se envió. Podés revisar el texto e intentarlo nuevamente.");
        else {
          setDrafts(previous => previous[conversationId]?.trim() === attempt.text ? { ...previous, [conversationId]: "" } : previous);
          setNotice(`Estado del envío actualizado: ${statusLabel(outcome.status).toLocaleLowerCase("es")}.`);
        }
      }
      if (before || reset) setMessageCursor(result.nextCursor || null);
      setConversations(previous => merge(previous, [result.conversation], true));
      setMessageError("");
    } catch (error) {
      if (!signal?.aborted && selected.current === conversationId && activeUid.current === uid && mutationVersion.current === version && sourceRevision.current === revision && activeSource.current === source) setMessageError(error.message);
    } finally {
      if (messageBusy.current === request) messageBusy.current = null;
      if (selected.current === conversationId && activeUid.current === uid && sourceRevision.current === revision && activeSource.current === source) setMessageLoading(false);
    }
  }, [ready, uid, source, api]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const initial = setTimeout(() => loadList({ signal: controller.signal }), 0);
    const interval = setInterval(() => { if (document.visibilityState === "visible") loadList({ quiet: true }); }, 20000);
    return () => { controller.abort(); clearTimeout(initial); clearInterval(interval); };
  }, [ready, loadList]);

  useEffect(() => {
    setDetail(null); setMessages([]); setMessageCursor(null); setMessageError(""); setActionError(""); setNotice("");
    if (!ready || !selectedId) return;
    const controller = new AbortController();
    // The previous selection may still be unwinding its aborted request.
    const initial = setTimeout(() => loadMessages({ conversationId: selectedId, signal: controller.signal, reset: true }), 0);
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") loadMessages({ conversationId: selectedId, quiet: true });
    }, 6000);
    return () => { controller.abort(); clearTimeout(initial); clearInterval(interval); };
  }, [selectedId, ready, loadMessages]);

  useLayoutEffect(() => {
    const element = timeline.current;
    if (!element || !scroll.current) return;
    if (scroll.current === "bottom") element.scrollTop = element.scrollHeight;
    else element.scrollTop = scroll.current.top + element.scrollHeight - scroll.current.height;
    scroll.current = null;
  }, [messages]);

  useEffect(() => {
    const warn = event => {
      if (hasUnsaved) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsaved]);

  function updateConversation(conversation) {
    if (!conversation?.id) return;
    setConversations(previous => merge(previous, [conversation], true));
    if (selected.current === conversation.id) setDetail(conversation);
  }

  async function changeBot() {
    if (activeSource.current !== "whatsapp" || source !== "whatsapp" || readOnly || mutationBusy.current || !current) return;
    const id = selectedId;
    mutationBusy.current = true; mutationVersion.current += 1;
    setOperation("bot"); setActionError(""); setNotice("");
    try {
      const result = await api(uid, current.botPaused ? "resume" : "pause", { conversationId: id });
      if (activeUid.current !== uid) return;
      if (result.conversation?.id !== id) throw new Error("No pudimos confirmar el estado del bot. Actualizá la conversación.");
      updateConversation(result.conversation);
      setNotice(result.conversation.botPaused ? "Bot pausado. Podés responder desde este panel." : "Bot reanudado.");
    } catch (error) {
      if (activeUid.current === uid) setActionError(`${error.message} Actualizá para comprobar el estado del bot.`);
    } finally { mutationBusy.current = false; setOperation(null); }
  }

  async function resolveHandoff() {
    if (activeSource.current !== "whatsapp" || source !== "whatsapp" || readOnly || mutationBusy.current || !detail || !current?.handoff?.id || current.handoff.status === "resolved") return;
    const id = selectedId, handoffId = current.handoff.id, revision = sourceRevision.current;
    mutationBusy.current = true;
    const version = ++mutationVersion.current;
    const stillCurrent = () => activeUid.current === uid && selected.current === id && activeSource.current === "whatsapp" && sourceRevision.current === revision && mutationVersion.current === version;
    setOperation("handoff"); setActionError(""); setNotice("");
    try {
      const result = await api(uid, "handoff_resolve", { conversationId: id, handoffId });
      if (!stillCurrent()) return;
      if (result.conversation?.id !== id || result.conversation.handoff?.id !== handoffId || result.conversation.handoff.status !== "resolved") throw new Error("No pudimos confirmar que la atención quedó resuelta. Actualizá la conversación.");
      updateConversation(result.conversation);
      setNotice(result.conversation.botPaused ? "Atención marcada como resuelta. El bot sigue pausado; podés reanudarlo cuando quieras." : "Atención marcada como resuelta.");
    } catch (error) {
      if (stillCurrent()) {
        setActionError(error.message);
        mutationBusy.current = false;
        loadMessages({ conversationId: id, quiet: true });
      }
    } finally { if (mutationVersion.current === version) { mutationBusy.current = false; setOperation(null); } }
  }

  async function sendReply(event, previousAttempt) {
    event?.preventDefault();
    if (activeSource.current !== "whatsapp" || source !== "whatsapp" || readOnly || mutationBusy.current || !current || (!previousAttempt && (unresolved || !draft.trim()))) return;
    const id = selectedId;
    const attempt = previousAttempt || { text: draft.trim(), requestId: crypto.randomUUID() };
    mutationBusy.current = true; mutationVersion.current += 1;
    setOperation("reply"); setActionError(""); setNotice("");
    try {
      const result = await api(uid, "reply", { conversationId: id, ...attempt });
      if (activeUid.current !== uid) return;
      if (result.conversation?.id !== id || typeof result.message?.id !== "string") throw new Error("El servidor no confirmó el resultado del envío.");
      updateConversation(result.conversation);
      scroll.current = "bottom";
      setMessages(previous => merge(previous, [result.message]));
      if (isUncertain(result.message)) {
        setUnconfirmed(previous => ({ ...previous, [id]: attempt }));
      } else {
        setUnconfirmed(previous => { const next = { ...previous }; delete next[id]; return next; });
        if (result.message.status === "failed") setActionError("El mensaje no se envió. El texto sigue disponible para que puedas intentarlo nuevamente.");
        else {
          setDrafts(previous => ({ ...previous, [id]: "" }));
          setNotice("Mensaje registrado. Podés consultar su estado debajo del texto.");
        }
      }
    } catch (error) {
      if (activeUid.current !== uid) return;
      if ([400, 401, 403, 404].includes(error.status) || error.status === 409 && definiteConflict.has(error.code)) {
        setActionError(error.message);
        setUnconfirmed(previous => { const next = { ...previous }; delete next[id]; return next; });
        mutationBusy.current = false;
        loadMessages({ conversationId: id, quiet: true });
      }
      else setUnconfirmed(previous => ({ ...previous, [id]: attempt }));
    } finally { mutationBusy.current = false; setOperation(null); }
  }

  return <div className="conversations-page">
    <div className="studio-page-heading conversations-heading"><div><h1>Conversaciones</h1><p>{simulations ? "Consultá los historiales guardados de tus pruebas." : "Los mensajes de tu número de WhatsApp, en un solo lugar."}</p></div>
      {ready && <div className="conversations-heading-actions"><div className="conversations-source-switch" role="group" aria-label="Origen de las conversaciones" aria-describedby={hasUnsaved ? "conversations-source-help" : undefined}>
        <button type="button" aria-pressed={!simulations} disabled={hasUnsaved} onClick={() => changeSource("whatsapp")}>Chats reales</button>
        <button type="button" aria-pressed={simulations} disabled={hasUnsaved} onClick={() => changeSource("simulations")}>Simulaciones</button>
      </div><button className="studio-button secondary" type="button" onClick={onRequestAccess}>Mi acceso</button></div>}
    </div>
    {ready && hasUnsaved && <p className="conversations-source-help" id="conversations-source-help" role="status">Para cambiar de vista, comprobá los envíos pendientes y enviá o descartá los borradores de tus chats.</p>}
    {!backendReady ? <div className="studio-panel conversations-access" role="status">Comprobando tu acceso…</div> : !ready ?
      <section className="studio-panel conversations-access"><span className="conversations-access-icon"><MessageCircle size={29} /></span><h2>Tu bandeja de WhatsApp</h2><p>Ingresá con una cuenta de operador habilitada para consultar y responder conversaciones reales.</p><button className="studio-button" type="button" onClick={onRequestAccess}>Ingresar</button></section> :
      <div className={`conversations-workspace ${selectedId ? "has-selection" : ""}`}>
        <section className="conversations-sidebar" aria-label="Lista de conversaciones">
          <header><div><h2>{simulations ? "Simulaciones" : "Chats"} <span className="conversations-count">{conversations.length} {simulations ? "guardadas" : "chats"}</span></h2><p className="conversations-order">Más recientes primero</p></div><button className="studio-icon-button" type="button" title="Actualizar conversaciones" aria-label="Actualizar conversaciones" disabled={listLoading} onClick={() => loadList()}><RefreshCw size={17} /></button></header>
          <label className="conversations-search"><Search size={17} /><input aria-label="Buscar en las conversaciones cargadas" placeholder="Nombre, teléfono o mensaje" value={search} onChange={event => setSearch(event.target.value)} /></label>
          <p className="conversations-search-hint">La búsqueda incluye las conversaciones cargadas.</p>
          {listError && <Notice retry={() => loadList()} busy={listLoading}>{listError}</Notice>}
          <div className="conversations-list" aria-busy={listLoading}>
            {!listInitialized.current && listLoading && <p className="conversations-placeholder" role="status">Cargando conversaciones…</p>}
            {listInitialized.current && !visible.length && <div className="conversations-list-empty">{search ? <p>No hay coincidencias entre las conversaciones cargadas.</p> : <><MessageCircle size={28} /><h3>{simulations ? "Aún no hay simulaciones guardadas" : "Aún no hay mensajes nuevos"}</h3><p>{simulations ? "No encontramos conversaciones de prueba con historial guardado en esta fuente." : "Los chats aparecerán cuando este número reciba mensajes. El panel no importa el historial anterior de WhatsApp."}</p></>}</div>}
            {visible.map(item => <button className={`conversations-contact ${selectedId === item.id ? "is-selected" : ""}`} type="button" key={item.id} disabled={Boolean(operation)} aria-current={selectedId === item.id ? "true" : undefined} onClick={() => setSelectedId(item.id)}>
              <span className="conversations-avatar">{initials(item)}</span><span className="conversations-contact-text">
                <span className="conversations-contact-top"><span className="conversations-identity"><strong>{name(item)}</strong><span className="conversations-phone">{item.phone || "Sin teléfono disponible"}</span></span><time dateTime={iso(item.updatedAt)} title={when(item.updatedAt, true)}><span>{chatDate(item.updatedAt)}</span><span>{chatTime(item.updatedAt)}</span></time></span>
                <span className="conversations-contact-bottom"><span className="conversations-preview">{item.lastDirection === "outbound" ? "Respuesta: " : ""}{item.preview || "Sin vista previa disponible"}</span>{simulations ? <span className="conversations-bot-label">Solo lectura</span> : <span className={`conversations-bot-label ${item.botPaused ? "paused" : ""}`} title={item.botPaused ? "Bot pausado" : "Bot activo"}>{item.botPaused ? <Pause size={12} /> : <Bot size={13} />}{item.botPaused ? "Pausado" : "Activo"}</span>}</span>
                <ConversationHandoffBadge handoff={item.handoff} />
              </span>
            </button>)}
            {listCursor && <button className="conversations-load" type="button" disabled={listLoading} onClick={() => loadList({ cursor: listCursor })}>{listLoading ? "Cargando…" : "Cargar más conversaciones"}<ChevronDown size={15} /></button>}
          </div>
          <footer>{lastUpdated ? `Actualizada ${when(lastUpdated)}` : "Conexión privada para operadores"}</footer>
        </section>
        <section className="conversations-thread" aria-label={current ? `Conversación con ${name(current)}` : "Detalle de la conversación"}>
          {!selectedId ? <div className="conversations-empty"><span><MessageCircle size={35} /></span><h2>{simulations ? "Elegí una simulación" : "Elegí una conversación"}</h2><p>{simulations ? "Revisá los mensajes guardados de tus pruebas. Esta vista es de solo lectura." : "Leé el historial, pausá el bot y respondé desde acá."}</p></div> : <>
            <header className="conversations-thread-heading"><button className="studio-icon-button conversations-back" type="button" aria-label="Volver a la lista" disabled={Boolean(operation)} onClick={() => setSelectedId(null)}><ArrowLeft size={20} /></button><span className="conversations-avatar">{initials(current)}</span><div><h2>{name(current)}</h2><p>{current?.phone || "Sin teléfono disponible"}{simulations && current?.phone ? " · Teléfono de la prueba" : ""}</p></div>{!readOnly && <button className={`studio-button secondary conversations-toggle ${current?.botPaused ? "is-paused" : ""}`} type="button" disabled={Boolean(operation) || !detail} onClick={changeBot}>{current?.botPaused ? <Play size={14} /> : <Pause size={14} />}{operation === "bot" ? "Actualizando…" : current?.botPaused ? "Reanudar bot" : "Pausar bot"}</button>}<button className="studio-icon-button" type="button" aria-label="Actualizar mensajes" disabled={messageLoading} onClick={() => loadMessages()}><RefreshCw size={17} /></button></header>
            <div className={`conversations-mode ${readOnly ? "is-simulation" : current?.botPaused ? "is-paused" : ""}`}><Bot size={14} />{readOnly ? "Simulación · Historial guardado · Solo lectura" : current?.botPaused ? "Atención manual · El bot está pausado" : "Bot activo · Al responder, se pausará automáticamente"}</div>
            <ConversationHandoff handoff={current?.handoff} readOnly={readOnly} onResolve={resolveHandoff} disabled={Boolean(operation) || !detail} busy={operation === "handoff"} />
            {messageError && <Notice retry={() => loadMessages({ reset: !detail })} busy={messageLoading}>{messageError}</Notice>}
            <div className="conversations-timeline" ref={timeline} aria-busy={messageLoading}>
              {messageCursor && <button className="conversations-load" type="button" disabled={messageLoading} onClick={() => loadMessages({ before: messageCursor })}>{messageLoading ? "Cargando…" : "Ver mensajes anteriores"}</button>}
              {!messages.length && <p className="conversations-placeholder" role="status">{messageLoading ? "Cargando mensajes…" : messageError ? "No pudimos cargar los mensajes." : "No hay mensajes disponibles en esta conversación."}</p>}
              <ol className="conversations-messages">{messages.map(message => <li className={`conversations-message ${message.direction === "outbound" ? "outbound" : "inbound"} ${!readOnly && message.status === "failed" ? "failed" : ""}`} key={message.id}><div className="conversations-bubble"><span className="conversations-speaker">{message.direction === "inbound" ? name(current) : message.source === "operator" ? "Operador" : "Asistente"}</span><p>{message.text || "Mensaje sin texto"}</p>{message.type && message.type !== "text" && <p className="conversations-attachment">Archivo adjunto · El panel muestra su referencia, sin vista previa.</p>}<footer><time dateTime={iso(message.createdAt)}>{readOnly && !timestamp(message.createdAt) ? "Sin hora registrada" : when(message.createdAt, true)}</time>{!readOnly && message.direction === "outbound" && <span title={statusLabel(message.status)}>{["sent", "delivered", "read"].includes(message.status) && <Check size={12} />}{statusLabel(message.status)}</span>}</footer></div></li>)}</ol>
            </div>
            {!readOnly && <div className="conversations-compose-area">
              {actionError && <Notice>{actionError}</Notice>}
              {notice && <p className="conversations-confirmation" role="status">{notice}</p>}
              {unresolved && <div className="conversations-pending" role="alert"><CircleAlert size={17} /><div><strong>El envío sigue sin confirmación</strong><p>Tu texto quedó guardado. Comprobá el resultado antes de enviar otro mensaje.</p><button type="button" disabled={Boolean(operation)} onClick={() => sendReply(null, unresolved)}>{operation === "reply" ? "Comprobando…" : "Comprobar envío"}</button></div></div>}
              <form className="conversations-composer" onSubmit={sendReply}><label className="conversations-compose-label" htmlFor="conversation-reply">Respuesta manual</label><textarea id="conversation-reply" placeholder="Escribí una respuesta…" value={draft} maxLength={4000} rows={3} disabled={Boolean(operation) || Boolean(unresolved) || !detail} onChange={event => setDrafts(previous => ({ ...previous, [selectedId]: event.target.value }))} /><div className="conversations-compose-bottom"><small>{draft.length}/4000 · El bot seguirá pausado después del envío.</small><div className="conversations-compose-actions">{draft && <button className="conversations-discard" type="button" disabled={Boolean(operation) || Boolean(unresolved)} onClick={() => setDrafts(previous => ({ ...previous, [selectedId]: "" }))}>Descartar borrador</button>}<button className="studio-button" type="submit" disabled={Boolean(operation) || Boolean(unresolved) || !draft.trim() || !detail}><Send size={15} />{operation === "reply" ? "Procesando…" : "Enviar"}</button></div></div></form>
            </div>}
          </>}
        </section>
      </div>}
    {blocker.state === "blocked" && <Modal title={operation ? "Hay una operación en curso" : "Hay mensajes sin terminar"} onClose={() => blocker.reset()}>
      <p>{operation ? "Esperá a conocer el resultado antes de salir de Conversaciones." : "Los borradores y los avisos de envío pendiente se conservarán mientras sigas en esta página. Si salís, se perderán."}</p>
      <div className="conversations-leave-actions"><button className="studio-button secondary" type="button" disabled={Boolean(operation)} onClick={() => blocker.proceed()}>Salir de todos modos</button><button className="studio-button" type="button" onClick={() => blocker.reset()}>Seguir acá</button></div>
    </Modal>}
    {access}
  </div>;
}
