import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, CheckCheck, Code2, MessageCircle, RefreshCw, Send, ShieldCheck, X } from "lucide-react";
import "../firebase";
import { mobileSimulationSessionId } from "../../lib/studio/mobile-test-payload.mjs";
import { INITIAL_CONVERSATION_FLOW_ID, USER_DATA_FLOW_ID, RESERVATION_SEARCH_FLOW_ID, FUTURE_RESERVATION_FLOW_ID, FUTURE_RESERVATION_DESTINATIONS, IN_HOUSE_GUEST_FLOW_ID, CONSULTAS_FLOW_ID } from "../../lib/studio/simple-conversation-flows.mjs";
import { useReservationSearchNotice } from './useReservationSearchNotice.js';
import { SIMPLE_TEST_PHONE, SIMPLE_TEST_PHONE_DISPLAY, createSimulationContext } from "../../lib/studio/simulation-context.mjs";
import { visibleConversationHistory } from "../../lib/studio/visible-conversation-history.mjs";
import { adaptSimpleSnapshotRuntime } from "../../lib/studio/mobile-runtime-compatibility.mjs";
import { useHttpBackend } from "./HttpBackend";
import { useFlowSimulation } from "./useFlowSimulation";
import { reservationInteractionReply } from '../../lib/studio/reservation-media.mjs';
import ReservationAttachments from './ReservationAttachments';
import "./studio.css";
import "./mobile-simulator.css";

const values = (value) => JSON.stringify(value, (_key, entry) => entry === undefined ? "Sin valor" : entry, 2);

function useMobileViewport(ref) {
  useEffect(() => {
    const viewport = window.visualViewport;
    const resize = () => {
      if (ref.current && viewport && viewport.scale === 1) ref.current.style.setProperty("--mobile-viewport-height", `${Math.round(viewport.height)}px`);
    };
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    resize();
    viewport?.addEventListener("resize", resize);
    return () => { viewport?.removeEventListener("resize", resize); document.body.style.overflow = previous; };
  }, [ref]);
}

function MessageText({ text }) {
  return String(text).split(/(https?:\/\/[^\s<>]+)/gu).map((part, index) => /^https?:\/\//u.test(part)
    ? <a key={index} href={part} target="_blank" rel="noopener noreferrer">{part}</a> : part);
}

function HostReplyForm({ query, onAnswer }) {
  const [answer, setAnswer] = useState('');
  const [scope, setScope] = useState('unit');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();if (!answer.trim() || busy) return;
    setBusy(true);setError('');
    try { await onAnswer(query.id,answer.trim(),scope);setAnswer(''); }
    catch (failure) { setError(failure.message || 'No se pudo registrar la respuesta de prueba.'); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} aria-busy={busy}>
    <p><strong>{query.pregunta}</strong></p><small>{query.tema || query.estado}</small>
    <label>Respuesta del anfitrión · Prueba<textarea value={answer} onChange={event => setAnswer(event.target.value)} maxLength={4000} rows={3} disabled={busy} /></label>
    <label>Alcance de la respuesta<select value={scope} onChange={event => setScope(event.target.value)} disabled={busy}>
      <option value="general">General</option><option value="property">Propiedad</option><option value="unit">Unidad</option><option value="reserva">Reserva</option>
    </select></label>
    <small>Respuesta simulada para esta conversación de prueba, sin envío a WhatsApp.</small>
    {error && <p role="alert">{error}</p>}
    <button className="studio-button" type="submit" disabled={busy || !answer.trim()}>{busy ? 'Guardando…' : 'Responder prueba'}</button>
  </form>;
}

function MobileInspector({ simulation, simple = false, hostQueries = [], hostError = '', onAnswer, onClose }) {
  const { current, result, sessionId } = simulation;
  const raw = result?.variables || {};
  const shown = simple ? {
    id_sesion: raw.id_sesion || sessionId,
    mensaje_huesped: raw.user_message || '',
    respuesta_anterior: raw.assistant_message || '',
    historial_conversacion: visibleConversationHistory(raw.historial_conversacion, raw.conversation_history),
    contexto: raw.contexto || {}, intencion: raw.intencion || '', respuesta: raw.respuesta || '',
  } : raw;
  return <section className="mobile-inspector" role="dialog" aria-modal="true" aria-label="Inspector de la prueba">
    <header><h2>Inspector de la prueba</h2><button className="mobile-icon-button" type="button" onClick={onClose} aria-label="Cerrar inspector"><X size={22} /></button></header>
    <div className="mobile-inspector-content">
      <p className="mobile-label">Paso actual</p><strong>{current?.stepName || "Sin iniciar"}</strong>
      <p className="mobile-label">Sesión de prueba</p><code className="mobile-session-id">{sessionId}</code>
      <details open><summary>Variables</summary><pre>{values(shown)}</pre></details>
      {onAnswer && <details open><summary>Consultas pendientes al anfitrión · Prueba</summary>
        {hostError && <p role="alert">{hostError}</p>}
        {!hostQueries.length && <p>No hay preguntas pendientes en esta conversación.</p>}
        {hostQueries.map(query => <HostReplyForm key={`${sessionId}:${query.id}`} query={query} onAnswer={onAnswer} />)}
      </details>}
      <details><summary>Llamadas a APIs y errores</summary>
        <ol className="mobile-api-log">{(result?.trace || []).filter((entry) => entry.operation || entry.error).map((entry) => <li key={`${entry.flowId}:${entry.stepId}:${entry.visitIndex}`}>
          <strong>{entry.stepName}</strong><small>{entry.httpMethod || "API"} · {entry.operation}</small>
          {entry.httpStatus != null && <small>HTTP {entry.httpStatus}{entry.httpDurationMs != null && ` · ${entry.httpDurationMs} ms`}</small>}
          {entry.httpError && <p>{entry.httpError}</p>}{entry.error && <p>{entry.error}</p>}
          {entry.inputs && <details><summary>Entradas</summary><pre>{values(entry.inputs)}</pre></details>}
          {entry.outputs && <details><summary>Salidas</summary><pre>{values(entry.outputs)}</pre></details>}
        </li>)}</ol>
      </details>
    </div>
  </section>;
}

function MobileConversation({ snapshot, compatibilityWarning = '', backendAccess, executeMobileTest, pollConsultas, responderConsultaPrueba, onRequestAccess }) {
  const flow = snapshot.flows.find((entry) => entry.id === snapshot.flowId);
  const simple = [INITIAL_CONVERSATION_FLOW_ID, USER_DATA_FLOW_ID, RESERVATION_SEARCH_FLOW_ID, FUTURE_RESERVATION_FLOW_ID, IN_HOUSE_GUEST_FLOW_ID, CONSULTAS_FLOW_ID,
    ...FUTURE_RESERVATION_DESTINATIONS.map(target => target.id)].includes(snapshot.flowId);
  const hasSearch = simple && snapshot.flows.some((entry) => entry.id === RESERVATION_SEARCH_FLOW_ID);
  const hasConsultas = simple && snapshot.flows.some(entry => entry.id === CONSULTAS_FLOW_ID);
  const testRequest = useCallback((config, variables) => executeMobileTest(snapshot.id, config, variables), [snapshot.id, executeMobileTest]);
  const createSessionId = useCallback(() => mobileSimulationSessionId(snapshot.id), [snapshot.id]);
  const simulation = useFlowSimulation({ flow, flows: snapshot.flows, genericApis: snapshot.genericApis, backendAccess, testRequest, createSessionId,
    initialContext: simple ? { telefono_conversacion: SIMPLE_TEST_PHONE } : undefined });
  const { sessionId, inputKey, messages, current, result, errors, pending, requestError, requestErrorStatus, awaitingReply, recordInput, configureInitialContext, receiveNotifications, executeHttpStep, restart, statusMessage } = simulation;
  const [draft, setDraft] = useState("");
  const [testPhone, setTestPhone] = useState(SIMPLE_TEST_PHONE_DISPLAY);
  const [inspector, setInspector] = useState(false);
  const [hostQueries, setHostQueries] = useState([]);
  const [hostError, setHostError] = useState('');
  const notificationCursor = useRef('');
  const pollBusy = useRef(false);
  const notificationReceiver = useRef({ sessionId, inputKey, awaitingReply, pending, receiveNotifications });
  notificationReceiver.current = { sessionId, inputKey, awaitingReply, pending, receiveNotifications };
  const timeline = useRef(null);
  const composer = useRef(null);
  const times = useRef(new Map());
  const processing = pending || current?.awaitingInput === "http" && !requestError;
  const searchNotice = useReservationSearchNotice({ active: Boolean(processing && current?.flowId === RESERVATION_SEARCH_FLOW_ID), requestKey: inputKey });
  const terminal = result && ["finished", "error", "limit"].includes(result.status);
  const invalidPhone = Boolean(simple && testPhone.trim() && !createSimulationContext({ telefono_conversacion: testPhone }).telefono_conversacion);
  const canSend = awaitingReply && !pending && !errors.length && backendAccess && !invalidPhone;
  const lastMessage = messages.at(-1)?.key;
  const lastAssistantKey = messages.findLast(message => message.role === 'assistant')?.key;
  const consultasReady = hasConsultas && result?.trace.some(entry => entry.flowId === CONSULTAS_FLOW_ID && entry.type === 'api' && entry.httpStatus >= 200 && entry.httpStatus < 300);
  const refreshConsultas = useCallback(async () => {
    const receiver = notificationReceiver.current;
    if (!consultasReady || typeof pollConsultas !== 'function' || pollBusy.current || document.visibilityState !== 'visible' || receiver.sessionId !== sessionId || !receiver.awaitingReply || receiver.pending) return;
    const anchor = receiver.inputKey;
    pollBusy.current = true;
    try {
      const payload = await pollConsultas(snapshot.id,sessionId,notificationCursor.current || undefined);
      if (notificationReceiver.current.sessionId !== sessionId || notificationReceiver.current.inputKey !== anchor || !notificationReceiver.current.awaitingReply || notificationReceiver.current.pending || payload?.id_sesion !== sessionId) return;
      setHostQueries(Array.isArray(payload.pendientes) ? payload.pendientes.filter(query => query && typeof query.id === 'string' && typeof query.pregunta === 'string') : []);
      const batch = Array.isArray(payload.notificaciones) ? payload.notificaciones.slice(0,100) : [];
      const accepted = notificationReceiver.current.receiveNotifications({...payload,notificaciones:batch});
      if (accepted && batch.length) notificationCursor.current = batch.at(-1).id;
      setHostError('');
    } catch (failure) {
      if (notificationReceiver.current.sessionId === sessionId) setHostError(failure.message || 'No se pudieron consultar las respuestas del anfitrión.');
    } finally { pollBusy.current = false; }
  }, [consultasReady,pollConsultas,snapshot.id,sessionId]);

  useEffect(() => {
    const node = timeline.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [lastMessage, processing, searchNotice, sessionId]);
  useEffect(() => {
    if (composer.current) {
      composer.current.style.height = "auto";
      composer.current.style.height = `${Math.min(128, composer.current.scrollHeight)}px`;
    }
  }, [draft]);
  useEffect(() => { setDraft(""); setTestPhone(SIMPLE_TEST_PHONE_DISPLAY); times.current.clear(); }, [sessionId]);
  useEffect(() => { notificationCursor.current = '';setHostQueries([]);setHostError(''); }, [sessionId]);
  useEffect(() => {
    if (!consultasReady || typeof pollConsultas !== 'function') return;
    void refreshConsultas();
    const timer = setInterval(() => { void refreshConsultas(); },4000);
    const visible = () => { if (document.visibilityState === 'visible') void refreshConsultas(); };
    document.addEventListener('visibilitychange',visible);
    return () => { clearInterval(timer);document.removeEventListener('visibilitychange',visible); };
  }, [consultasReady,pollConsultas,refreshConsultas]);

  async function answerHostQuery(queryId,answer,scope) {
    if (typeof responderConsultaPrueba !== 'function') throw new Error('Actualizá el simulador para responder esta prueba.');
    await responderConsultaPrueba(snapshot.id,sessionId,queryId,answer,scope);
    await refreshConsultas();
  }

  function changeTestPhone(event) {
    const value = event.target.value;
    if (configureInitialContext({ telefono_conversacion: value })) setTestPhone(value);
  }

  function send(event) {
    event?.preventDefault();
    const message = draft.trim();
    if (!message || !canSend) return;
    if (recordInput(message)) setDraft("");
  }

  function reset() { if (restart()) { setInspector(false); setDraft(""); setTestPhone(SIMPLE_TEST_PHONE_DISPLAY); } }

  function attachmentAction(action) {
    if (!canSend) return;
    const reply = reservationInteractionReply(action);
    if (reply && recordInput(reply)) setDraft('');
  }

  return <>
    <header className="mobile-chat-header">
      <Link className="mobile-icon-button" to="/flujos" aria-label="Ir a Agent Studio"><ArrowLeft size={22} /></Link>
      <div className="mobile-chat-avatar" aria-hidden="true"><MessageCircle size={23} /></div>
      <div className="mobile-chat-heading"><h1>{hasSearch ? 'Asistente de reservas · Prueba' : simple ? 'Inicio conversación · Prueba' : snapshot.name || flow?.name || "Viproomer"}</h1><p>{processing ? "Escribiendo…" : "Simulador de conversación"}</p></div>
      <button className="mobile-icon-button" type="button" onClick={() => setInspector(true)} aria-label="Ver paso, variables y llamadas" aria-expanded={inspector}><Code2 size={22} /></button>
      <button className="mobile-icon-button" type="button" disabled={pending} onClick={reset} aria-label="Reiniciar conversación"><RefreshCw size={20} /></button>
    </header>
    <div className="mobile-test-banner"><ShieldCheck size={14} aria-hidden="true" /><span>{hasSearch ? 'IA y búsqueda reales · Consulta de reservas sin modificaciones' : simple ? 'IA real · Identificación de intención y datos de contacto · Sin búsqueda de reservas' : 'IA y búsquedas reales · Reservas y solicitudes simuladas'}</span></div>
    <main className="mobile-chat-timeline" ref={timeline} role="log" aria-live="polite" aria-label="Conversación de prueba">
      <div className="mobile-day-label">Conversación de prueba</div>
      {compatibilityWarning && <div className="mobile-chat-notice" role="status">{compatibilityWarning}</div>}
      {!messages.length && !errors.length && <div className="mobile-chat-intro">
        <MessageCircle size={30} /><p>Escribí como si fueras el huésped.</p><small>Podés saludar, consultar una reserva o pedir información del alojamiento.</small>
        {simple && <>
          <label htmlFor="mobile-test-phone">Teléfono de prueba (opcional)</label>
          <input id="mobile-test-phone" type="tel" value={testPhone} onChange={changeTestPhone} disabled={pending || processing} maxLength={80}
            autoComplete="off" inputMode="tel" style={{ fontSize: 16 }} aria-invalid={invalidPhone} aria-describedby={invalidPhone ? 'mobile-test-phone-help mobile-test-phone-error' : 'mobile-test-phone-help'} />
          <small id="mobile-test-phone-help">Número simulado del huésped. Dejalo vacío para probar sin teléfono de conversación.</small>
          {invalidPhone && <small id="mobile-test-phone-error" role="alert">Incluí + y el código de país, o dejá el campo vacío.</small>}
        </>}
      </div>}
      <ol className="mobile-chat-messages">{messages.map((message) => {
        if (!times.current.has(message.key)) times.current.set(message.key, new Date().toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" }));
        return <li key={`${sessionId}:${message.key}`} className={`mobile-chat-bubble${message.attachments?.length ? ' has-reservation-attachments' : ''}`} data-role={message.role}>
          {message.imageUrl && <img src={message.imageUrl} alt="Imagen enviada por el asistente" loading="lazy" />}
          {message.text && <p><MessageText text={message.text} /></p>}
          <ReservationAttachments attachments={message.attachments} onAction={attachmentAction} disabled={!canSend || message.key !== lastAssistantKey} />
          <div className="mobile-bubble-meta"><span>{times.current.get(message.key)}</span>{message.role === "guest" && <CheckCheck size={14} aria-label="Mensaje enviado" />}</div>
        </li>;
      })}
      {processing && (searchNotice
        ? <li className="mobile-chat-bubble" data-role="assistant" role="status"><p>{searchNotice}</p></li>
        : <li className="mobile-chat-bubble mobile-typing" data-role="assistant" role="status" aria-label="El asistente está respondiendo"><i /><i /><i /></li>)}
      </ol>
      {errors.length > 0 && <div className="mobile-chat-notice mobile-chat-error" role="alert"><strong>Revisá la configuración del flujo</strong><ul>{errors.map((error, index) => <li key={index}>{error}</li>)}</ul></div>}
      {requestError && <div className="mobile-chat-notice mobile-chat-error" role="alert"><p>{requestError}</p>
        {[401, 403].includes(requestErrorStatus) ? <button type="button" onClick={onRequestAccess}>Ingresar de nuevo</button>
          : <button type="button" onClick={() => executeHttpStep({ retry: true })} disabled={pending}>Volver a intentar</button>}
      </div>}
      {current?.awaitingInput === "api" && <div className="mobile-chat-notice" role="alert">Este paso necesita una solicitud HTTP configurada para continuar. Revisalo en Agent Studio.</div>}
      {statusMessage && <div className="mobile-chat-notice" role="status"><p>{statusMessage}</p><button type="button" onClick={reset} disabled={pending}>Nueva conversación</button></div>}
    </main>
    <form className="mobile-chat-composer" onSubmit={send}>
      <label className="mobile-sr-only" htmlFor="mobile-guest-message">Mensaje del huésped</label>
      <textarea id="mobile-guest-message" ref={composer} value={draft} rows={1} maxLength={4096} disabled={Boolean(terminal) || errors.length > 0}
        placeholder={terminal ? "Iniciá una nueva conversación" : "Escribí un mensaje"} enterKeyHint="send" autoComplete="off"
        onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) send(event);
        }} />
      <button type="submit" disabled={!canSend || !draft.trim()} aria-label="Enviar mensaje"><Send size={21} /></button>
    </form>
    {inspector && <MobileInspector simulation={simulation} simple={simple} hostQueries={hostQueries} hostError={hostError}
      onAnswer={hasConsultas ? answerHostQuery : undefined} onClose={() => setInspector(false)} />}
  </>;
}

export default function MobileSimulator() {
  const { testId } = useParams();
  const [searchParams] = useSearchParams();
  const simple = !testId && searchParams.get('version') !== 'anterior';
  const requestedId = testId || (simple ? 'simple' : 'default');
  const { editorProps: { backendAccess, backendReady, onRequestAccess, loadMobileTest, executeMobileTest, pollConsultas, responderConsultaPrueba }, access } = useHttpBackend();
  const [snapshot, setSnapshot] = useState(null);
  const [compatibilityWarning, setCompatibilityWarning] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const root = useRef(null);
  useMobileViewport(root);

  useEffect(() => {
    if (!backendReady || !backendAccess) { setSnapshot(null); setLoading(false); setError(""); return; }
    let active = true;
    setLoading(true); setError(""); setSnapshot(null);setCompatibilityWarning('');
    Promise.resolve().then(() => {
      if (typeof loadMobileTest !== "function") throw new Error("El simulador móvil necesita actualizarse. Volvé a cargar la página.");
      return loadMobileTest(requestedId);
    }).then((result) => {
      if (!result?.id || !result.flowId || !Array.isArray(result.flows) || !Array.isArray(result.genericApis) || !result.flows.some((flow) => flow.id === result.flowId)) {
        throw new Error("Esta prueba no contiene un flujo disponible.");
      }
      if (active) { const adapted=adaptSimpleSnapshotRuntime(result);setSnapshot(adapted.snapshot);setCompatibilityWarning(adapted.warnings.join(' ')); }
    }).catch((failure) => { if (active) setError(failure.message || "No se pudo cargar la prueba."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [requestedId, backendAccess, backendReady, loadMobileTest, retry]);

  return <div ref={root} className="studio-app mobile-simulator">
    {snapshot && backendAccess ? <MobileConversation key={snapshot.id} snapshot={snapshot} compatibilityWarning={compatibilityWarning} backendAccess={backendAccess} executeMobileTest={executeMobileTest}
      pollConsultas={pollConsultas} responderConsultaPrueba={responderConsultaPrueba} onRequestAccess={onRequestAccess} /> :
      <main className="mobile-test-landing">
        <div className="mobile-landing-logo" aria-hidden="true"><MessageCircle size={34} /></div><p className="mobile-eyebrow">VIPROOMER · AGENT STUDIO</p>
        <h1>{simple ? 'Asistente de reservas · Prueba' : 'Probá la conversación desde tu celular'}</h1>
        {!backendReady || loading ? <p role="status">{loading ? "Cargando conversación…" : "Preparando el simulador…"}</p> : !backendAccess ? <>
          <p>Ingresá con tu cuenta de operador para abrir {testId ? "esta prueba privada" : simple ? 'la prueba del asistente de reservas' : "la prueba inicial de Osvaldobot"}.</p>
          <button type="button" className="mobile-primary-button" onClick={onRequestAccess}>Ingresar para probar</button>
        </> : <>
          <p role="alert">{error || "No se pudo cargar la conversación."}</p>
          <button type="button" className="mobile-primary-button" onClick={() => setRetry((value) => value + 1)}>Volver a intentar</button>
          <button type="button" className="mobile-account-button" onClick={onRequestAccess}>Usar otra cuenta</button>
        </>}
        <small>{simple ? 'IA y búsqueda reales. Consulta de reservas sin modificaciones.' : 'IA y búsquedas reales. Las reservas y solicitudes de esta prueba son simuladas.'}</small>
        <Link to="/flujos" className="mobile-landing-link">Abrir Agent Studio</Link>
      </main>}
    {access}
  </div>;
}
