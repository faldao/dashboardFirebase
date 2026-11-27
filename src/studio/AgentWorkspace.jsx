import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { getApp, getApps, initializeApp } from "firebase/app";
import { getAuth, onAuthStateChanged } from "firebase/auth";
import "../firebase";
import { studioOperatorAuth } from './operator-auth';

const AgentContext = createContext(null);
const ACTIONS = new Set(["list", "create", "load", "save", "new_version", "implement", "history", "load_snapshot"]);
const MUTATIONS = new Set(["save", "new_version", "implement"]);
const operatorAuth = studioOperatorAuth;
export function useAgentOperatorSession() {
  const [session, setSession] = useState({ ready: false, allowed: false, uid: null });
  useEffect(() => onAuthStateChanged(operatorAuth(), user => setSession({ ready: true, allowed: Boolean(user && !user.isAnonymous), uid: user?.uid || null })), []);
  return session;
}

export { agentPath } from "../../lib/studio/agent-path.mjs";

export async function requestAgentApi(action, payload = {}, { signal } = {}) {
  if (!ACTIONS.has(action)) throw new Error("La operación de agentes no está disponible.");
  const user = operatorAuth().currentUser;
  if (!user || user.isAnonymous) throw Object.assign(new Error("Ingresá con tu cuenta de operador para administrar agentes."), { status: 401 });
  let token;
  try { token = await user.getIdToken(); }
  catch { throw Object.assign(new Error("Tu sesión venció. Volvé a ingresar con la cuenta de operador."), { status: 401 }); }
  if (operatorAuth().currentUser?.uid !== user.uid) throw Object.assign(new Error("La cuenta de operador cambió. Volvé a cargar el agente."), { status: 401 });
  let response;
  try {
    response = await fetch("/api/agents", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...payload, action }), signal: signal || AbortSignal.timeout(30000), cache: "no-store", redirect: "error" });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("No pudimos contactar al servidor de agentes. Revisá la conexión e intentá de nuevo.");
  }
  const data = await response.json().catch(() => null);
  if (operatorAuth().currentUser?.uid !== user.uid) throw Object.assign(new Error("La cuenta de operador cambió. Volvé a cargar el agente."), { status: 401 });
  if (!response.ok || !data || typeof data !== "object" || Array.isArray(data)) {
    throw Object.assign(new Error(response.status === 409 ? "El agente cambió en otra pestaña. Recargalo antes de guardar otra vez."
      : typeof data?.error === "string" ? data.error : "No pudimos completar la operación del agente."), { status: response.status, code: data?.code });
  }
  return data;
}

function fullAgent(value, id) {
  if (!value || value.id !== id || !value.workspace || !["flows", "genericApis", "prompts"].every(key => Array.isArray(value.workspace[key]))) {
    throw new Error("El servidor devolvió un espacio de trabajo incompleto. Recargá el agente.");
  }
  return value;
}

export const useAgentWorkspace = () => useContext(AgentContext);

export function AgentWorkspaceProvider({ children }) {
  const { agentId } = useParams();
  const [agent, setAgent] = useState(null), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const auth = useAgentOperatorSession();
  const [savingCount, setSavingCount] = useState(0), [toast, setToast] = useState(""), [saveError, setSaveError] = useState("");
  const [dirtyResources, setDirtyResources] = useState(new Set());
  const scopeKey = `${agentId}:${auth.uid || ""}:${auth.allowed}`;
  const current = useRef(null), selectedId = useRef(agentId), selectedScope = useRef(scopeKey), acceptedScope = useRef(null), loadSequence = useRef(0), queue = useRef(Promise.resolve()), blocked = useRef(false), routeEpoch = useRef(0);
  selectedId.current = agentId;
  if (selectedScope.current !== scopeKey) { selectedScope.current = scopeKey; routeEpoch.current++; }

  const accept = useCallback((next, id) => {
    const checked = fullAgent(next, id);
    if (selectedId.current === id) {
      if (current.current?.id === id && current.current.draftRevision > checked.draftRevision) return current.current;
      current.current = checked; acceptedScope.current = selectedScope.current; setAgent(checked);
    }
    return checked;
  }, []);

  const reload = useCallback(async () => {
    if (!auth.ready || !auth.allowed || !agentId) return null;
    const sequence = ++loadSequence.current;
    const epoch = routeEpoch.current;
    setLoading(true); setError("");
    try {
      const data = await requestAgentApi("load", { id: agentId });
      if (sequence !== loadSequence.current || selectedId.current !== agentId || routeEpoch.current !== epoch) return null;
      const next = accept(data.agent, agentId); blocked.current = false; setSaveError(""); return next;
    } catch (failure) {
      if (sequence === loadSequence.current && selectedId.current === agentId && routeEpoch.current === epoch) setError(failure.message);
      throw failure;
    } finally { if (sequence === loadSequence.current && selectedId.current === agentId && routeEpoch.current === epoch) setLoading(false); }
  }, [agentId, auth.ready, auth.allowed, auth.uid, accept]);

  useEffect(() => {
    current.current = null; acceptedScope.current = null; blocked.current = false; setAgent(null); setError(""); setSaveError(""); setToast(""); setDirtyResources(new Set()); ++loadSequence.current;
    if (!auth.ready) { setLoading(true); return; }
    if (!auth.allowed) { setLoading(false); return; }
    reload().catch(() => {});
    return () => { ++loadSequence.current; };
  }, [agentId, auth.ready, auth.allowed, auth.uid, reload]);

  const dispatch = useCallback(async (id, action, payload = {}) => {
    const prior = current.current;
    const epoch = routeEpoch.current;
    if (!prior || prior.id !== id || acceptedScope.current !== selectedScope.current) throw new Error("Esperá a que termine de cargar el agente.");
    const mutation = MUTATIONS.has(action);
    try {
      const data = await requestAgentApi(action, { ...payload, id, ...(mutation ? { expectedRevision: payload.expectedRevision ?? prior.draftRevision } : {}) });
      if (routeEpoch.current !== epoch || selectedId.current !== id) throw Object.assign(new Error("La sesión o el agente cambió; se descartó la respuesta anterior."), { code: "AGENT_SCOPE_CHANGED" });
      if (data.agent) data.agent = accept(data.agent, id);
      if (mutation && selectedId.current === id) setSaveError("");
      return data;
    } catch (failure) {
      if (mutation && selectedId.current === id && routeEpoch.current === epoch) {
        setSaveError(failure.message);
        if (failure.status === 409 || !failure.status) blocked.current = true;
      }
      throw failure;
    }
  }, [accept]);

  const enqueue = useCallback((id, task) => {
    const epoch = routeEpoch.current;
    setSavingCount(value => value + 1);
    const job = queue.current.catch(() => {}).then(() => {
      if (selectedId.current !== id || current.current?.id !== id || routeEpoch.current !== epoch || acceptedScope.current !== selectedScope.current) throw new Error("Cambiaste de agente o de cuenta; el guardado pendiente no se ejecutó.");
      if (blocked.current) throw new Error("Recargá el agente para revisar los cambios antes de volver a guardar.");
      return task();
    });
    queue.current = job.catch(() => {});
    return job.finally(() => setSavingCount(value => Math.max(0, value - 1)));
  }, []);

  const apiAction = useCallback((action, payload = {}) => MUTATIONS.has(action)
    ? enqueue(agentId, () => dispatch(agentId, action, payload)) : dispatch(agentId, action, payload), [agentId, enqueue, dispatch]);

  const saveWorkspace = useCallback((next, { expectedRevision } = {}) => enqueue(agentId, async () => {
    const prior = current.current;
    const workspace = { ...prior.workspace, ...(typeof next === "function" ? next(prior.workspace) : next) };
    const data = await dispatch(agentId, "save", { name: prior.name, description: prior.description || "", whatsapp: prior.whatsapp || {}, workspace,
      expectedRevision: expectedRevision ?? prior.draftRevision });
    setSaveError(""); return data.agent.workspace;
  }), [agentId, enqueue, dispatch]);

  const saveAgentDetails = useCallback((details) => enqueue(agentId, async () => {
    const prior = current.current;
    return (await dispatch(agentId, "save", { name: prior.name, description: prior.description || "", whatsapp: prior.whatsapp || {}, workspace: prior.workspace,
      ...details, expectedRevision: prior.draftRevision })).agent;
  }), [agentId, enqueue, dispatch]);
  const setResourceDirty = useCallback((key, dirty) => setDirtyResources(prior => {
    if (prior.has(key) === Boolean(dirty)) return prior;
    const next = new Set(prior); if (dirty) next.add(key); else next.delete(key); return next;
  }), []);

  const visibleAgent = agent?.id === agentId && acceptedScope.current === scopeKey ? agent : null;
  const value = useMemo(() => ({ agentId, agent: visibleAgent, workspace: visibleAgent?.workspace, prompts: visibleAgent?.workspace.prompts || [], flows: visibleAgent?.workspace.flows || [],
    genericApis: visibleAgent?.workspace.genericApis || [], loading: loading || Boolean(auth.allowed && !visibleAgent && !error), error, saveError, failure: error || saveError, saving: savingCount > 0,
    backendReady: auth.ready, backendAccess: auth.allowed, reload, saveWorkspace, saveAgentDetails, apiAction,
    setResourceDirty, hasUnsavedChanges: dirtyResources.size > 0,
    history: async () => (await apiAction("history")).snapshots || [],
    loadSnapshot: async snapshotId => (await apiAction("load_snapshot", { snapshotId })).snapshot,
    notify: setToast, toast, dismissToast: () => setToast("") }), [agentId, visibleAgent, loading, error, saveError, savingCount, auth, reload, saveWorkspace, saveAgentDetails, apiAction, toast, setResourceDirty, dirtyResources]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(""), 6000); return () => clearTimeout(timer); }, [toast]);
  return <AgentContext.Provider value={value}>{children}</AgentContext.Provider>;
}
