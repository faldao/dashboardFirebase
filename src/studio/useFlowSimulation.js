import { useEffect, useMemo, useRef, useState } from "react";
import { validateFlow } from "../../lib/studio/flow-model.mjs";
import { getFlowHttpApi } from "../../lib/studio/flow-http.mjs";
import { isHttpStepResult, simulateFlow } from "../../lib/studio/flow-preview.mjs";
import { createSimulationRequestRunner } from "../../lib/studio/flow-simulation-runner.mjs";
import { createSimulationContext } from "../../lib/studio/simulation-context.mjs";
import { adaptNewReservationSimulationDefinitions } from '../../lib/studio/new-reservation-flows.mjs';

const defaultSessionId = () => globalThis.crypto.randomUUID();

export function flowSimulationMessages(trace = []) {
  return trace.flatMap((entry) => {
    const key = entry.assistantEventId ? `notification:${entry.assistantEventId}` : `${entry.flowId}:${entry.stepId}:${entry.visitIndex}`;
    const attachments = Array.isArray(entry.attachments) ? entry.attachments : [];
    const replacement = attachments.find(attachment => attachment?.replaceText === true && typeof attachment.text === 'string');
    return [
      ...(entry.message || entry.imageUrl || attachments.length ? [{ key: `${key}:assistant`, role: "assistant", speaker: "Asistente", text: replacement ? replacement.text : entry.message || "", imageUrl: entry.imageUrl || "", ...(attachments.length ? { attachments } : {}) }] : []),
      ...(entry.reply === undefined || entry.reusedCurrentMessage ? [] : [{ key: `${key}:guest`, role: "guest", speaker: "Huésped", text: entry.reply, imageUrl: "" }]),
    ];
  });
}

export function flowSimulationStatus(result) {
  if (result?.status === "finished") return "La conversación de prueba terminó.";
  if (result?.status === "error") return result.trace.at(-1)?.error || "El flujo se detuvo por un error.";
  if (result?.status === "limit") return result.limitReason === "history"
    ? "Esta prueba alcanzó el máximo de historial. Reiniciá para comenzar otra conversación."
    : "El flujo superó 50 pasos sin una nueva respuesta del huésped. Revisá las conexiones antes de continuar.";
  return "";
}

/** Shared state and real-API runner for the editor and the mobile test page. */
export function useFlowSimulation({ flow: selectedFlow, flows: availableFlows = [], genericApis = [], backendAccess, testRequest, initialMode = "real", createSessionId = defaultSessionId, initialContext }) {
  const { flow, flows } = useMemo(() => adaptNewReservationSimulationDefinitions({ flow: selectedFlow, flows: availableFlows }), [selectedFlow, availableFlows]);
  const createState = () => ({ sessionId: createSessionId(), fixtures: {}, assistantEvents: [], initialContext: Object.freeze(createSimulationContext(initialContext)) });
  const [simulation, setSimulation] = useState(createState);
  const [pending, setPending] = useState(false);
  const [executionMode, setExecutionMode] = useState(initialMode);
  const [requestError, setRequestError] = useState(null);
  const inFlight = useRef(false);
  const hasRecordedInput = useRef(false);
  const acceptingNotifications = useRef(false);
  const mounted = useRef(true);
  const runner = useRef(null);
  if (!runner.current) runner.current = createSimulationRequestRunner();
  const { sessionId, fixtures, assistantEvents, initialContext: sessionContext } = simulation;
  const errors = useMemo(() => validateFlow(flow, flows, genericApis), [flow, flows, genericApis]);
  const result = useMemo(() => errors.length ? null : simulateFlow({ flow, flows, genericApis, stepInputHistory: fixtures, sessionId, initialContext: sessionContext, assistantEvents }),
    [flow, flows, genericApis, fixtures, assistantEvents, sessionId, sessionContext, errors]);
  const current = result?.trace.at(-1);
  const currentFlow = current?.flowId === flow?.id ? flow : flows.find((entry) => entry.id === current?.flowId);
  const currentStep = currentFlow?.steps.find((entry) => entry.id === current?.stepId);
  const request = current?.awaitingInput === "http" && currentStep ? getFlowHttpApi(currentFlow, currentStep.operation, genericApis)?.request : null;
  const inputKey = `${sessionId}:${current?.flowId}:${current?.stepId}:${current?.visitIndex}`;
  const activeRequestError = requestError?.visit === inputKey ? requestError.message : "";
  const messages = useMemo(() => flowSimulationMessages(result?.trace), [result]);
  acceptingNotifications.current = current?.awaitingInput === 'reply' && !pending && !inFlight.current;

  useEffect(() => {
    mounted.current = true;
    // Keep the runner on StrictMode's effect replay: one visit must never send the API twice.
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (executionMode !== "real" || !backendAccess || !request || pending || activeRequestError) return;
    void executeHttpStep();
  }, [inputKey, executionMode, backendAccess, pending, activeRequestError]);

  function recordInput(value) {
    if (!current?.awaitingInput) return false;
    acceptingNotifications.current = false;
    hasRecordedInput.current = true;
    const key = `${current.flowId}:${current.stepId}`;
    setSimulation((previous) => {
      const history = previous.fixtures[key] || [];
      if (previous.sessionId !== sessionId || history.length !== current.visitIndex) return previous;
      return { ...previous, fixtures: { ...previous.fixtures, [key]: [...history, value] } };
    });
    return true;
  }

  function configureInitialContext(value) {
    if (pending || inFlight.current || hasRecordedInput.current || Object.keys(fixtures).length) return false;
    const context = createSimulationContext(value);
    setSimulation((previous) => {
      if (previous.sessionId !== sessionId || Object.keys(previous.fixtures).length || inFlight.current) return previous;
      return { ...previous, initialContext: context };
    });
    return true;
  }

  function receiveNotifications(payload) {
    if (!acceptingNotifications.current || pending || inFlight.current || payload?.id_sesion !== sessionId || !Array.isArray(payload.notificaciones)) return 0;
    const known = new Set(assistantEvents.map(event => event.id));
    const added = [];
    for (const event of payload.notificaciones.slice(0,100)) {
      if (!event || typeof event.id !== 'string' || !event.id.trim() || event.id.length > 200 || known.has(event.id) || typeof event.texto !== 'string' || !event.texto.trim() || event.texto.length > 4096 ||
          event.contexto != null && (typeof event.contexto !== 'object' || Array.isArray(event.contexto))) continue;
      let context;
      try {
        const incoming = event.contexto || {};
        // Host answers update the current query; canonical identity, contacts and booking are owned by their handlers.
        const json = JSON.stringify(incoming.consulta && typeof incoming.consulta === 'object' && !Array.isArray(incoming.consulta) ? { consulta: incoming.consulta } : {});
        if (new TextEncoder().encode(json).byteLength > 300000) continue;context = JSON.parse(json);
      }
      catch { continue; }
      known.add(event.id);added.push({ id:event.id,texto:event.texto,contexto:context,sessionId,flowId:current.flowId,stepId:current.stepId,visitIndex:current.visitIndex });
    }
    if (!added.length) return 0;
    const key = `${current.flowId}:${current.stepId}`;
    setSimulation(previous => {
      if (previous.sessionId !== sessionId || (previous.fixtures[key] || []).length !== current.visitIndex) return previous;
      const existing = new Set(previous.assistantEvents.map(event => event.id));
      return { ...previous, assistantEvents:[...previous.assistantEvents,...added.filter(event => !existing.has(event.id))] };
    });
    return added.length;
  }

  async function executeHttpStep({ retry = false } = {}) {
    if (inFlight.current || !request || !backendAccess) return;
    acceptingNotifications.current = false;
    inFlight.current = true;
    try {
      const outcome = await runner.current.run(inputKey, async () => {
        setPending(true);
        setRequestError(null);
        if (typeof testRequest !== "function") throw new Error("El servicio de prueba no está disponible. Volvé a cargar la página.");
        const response = await testRequest(request, current.inputs);
        if (!isHttpStepResult(response)) throw new Error("El backend no devolvió una respuesta HTTP válida.");
        return response;
      }, { retry });
      if (mounted.current && outcome.status === "completed") recordInput(outcome.result);
    } catch (error) {
      if (mounted.current) setRequestError({ visit: inputKey, status: error.status, message: error.message || "No se pudo completar la solicitud. Intentá de nuevo." });
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  }

  function restart() {
    if (inFlight.current) return false;
    runner.current.dispose();
    runner.current = createSimulationRequestRunner();
    hasRecordedInput.current = false;
    acceptingNotifications.current = false;
    setRequestError(null);
    setSimulation(createState());
    return true;
  }

  function dispose() {
    if (inFlight.current) return false;
    runner.current.dispose();
    return true;
  }

  return { sessionId, errors, result, current, currentFlow, currentStep, request, inputKey, messages,
    pending, executionMode, setExecutionMode, requestError: activeRequestError, requestErrorStatus: activeRequestError ? requestError.status : undefined, awaitingReply: current?.awaitingInput === "reply",
    recordInput, configureInitialContext, receiveNotifications, executeHttpStep, restart, dispose, statusMessage: flowSimulationStatus(result) };
}
