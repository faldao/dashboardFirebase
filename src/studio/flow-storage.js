import { useEffect, useRef, useState } from "react";
import { upgradeHandler0Demo } from "../../lib/studio/handler0-demo.mjs";
import { migrateReservationWorkspace } from "../../lib/studio/workspace-migrations.mjs";
import { replaceWorkspaceResources, workspaceResources } from "../../lib/studio/agent-resources.mjs";
import { useAgentWorkspace } from "./AgentWorkspace";
export { readLegacyWorkspace } from "../../lib/studio/agent-resources.mjs";

const STORAGE_KEY = "viproomer.studio.flow-drafts.v1";

function readStorage() {
  try {
    let raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const workspace = Array.isArray(parsed) ? { flows: parsed, genericApis: [] } : parsed;
    const { flows, genericApis } = workspace;
    if (!Array.isArray(flows) || flows.some((flow) => !Array.isArray(flow?.steps)) || !Array.isArray(genericApis)) {
      throw new Error("Formato inesperado");
    }
    const result = migrateReservationWorkspace({ ...workspace, flows: flows.map(upgradeHandler0Demo) });
    let migrationNotice = result.warnings.join(" ");
    if (result.changed) migrationNotice = "La copia anterior está disponible para importar o guardar como borrador.";
    const { flows: migratedFlows, genericApis: migratedApis, ...metadata } = result.workspace;
    return { flows: migratedFlows, genericApis: migratedApis, metadata, migrationNotice, raw, error: "" };
  } catch {
    return { flows: [], genericApis: [], metadata: {}, migrationNotice: "", raw: null, error: "No se pudo leer el espacio de trabajo de este navegador." };
  }
}

export function useFlowStorage() {
  const agent = useAgentWorkspace();
  const [records, setRecords] = useState(() => agent ? { flows: [], genericApis: [], metadata: {}, raw: null, error: "" } : readStorage());
  const [notice, setNotice] = useState("");
  const [, render] = useState(0);
  const scoped = useRef(null);
  useEffect(() => { setNotice(""); }, [agent?.agentId]);
  if (agent && scoped.current?.agentId !== agent.agentId) scoped.current = { agentId: agent.agentId, workspace: workspaceResources(agent.workspace || {}), saved: workspaceResources(agent.workspace || {}), pending: 0, sequence: 0 };
  useEffect(() => {
    if (!agent || scoped.current?.agentId !== agent.agentId || scoped.current.pending) return;
    scoped.current.workspace = workspaceResources(agent.workspace || {});
    scoped.current.saved = scoped.current.workspace;
    render(value => value + 1);
  }, [agent?.agentId, agent?.workspace]);

  async function save(flows, genericApis) {
    if (agent) {
      const state = scoped.current;
      if (!state || state.agentId !== agent.agentId || agent.loading) return false;
      const changes = { flows, genericApis: genericApis ?? state.workspace.genericApis };
      const sequence = ++state.sequence;
      let registered = false;
      try {
        state.workspace = replaceWorkspaceResources(state.workspace, changes);
        state.pending++; registered = true; render(value => value + 1);
        const saved = await agent.saveWorkspace(current => replaceWorkspaceResources(current, changes));
        state.saved = workspaceResources(saved);
        if (sequence === state.sequence) state.workspace = state.saved;
        if (scoped.current === state) setNotice("");
        return true;
      } catch (error) {
        if (sequence === state.sequence) state.workspace = state.saved;
        if (scoped.current === state) setNotice(error.message || "No se pudo guardar el borrador de este agente. Recargalo antes de continuar.");
        return false;
      } finally { if (registered) state.pending = Math.max(0, state.pending - 1); if (scoped.current === state) render(value => value + 1); }
    }
    try {
      if (records.error || localStorage.getItem(STORAGE_KEY) !== records.raw) {
        setNotice("El espacio de trabajo cambió en otra pestaña. Recargalo antes de editar.");
        return false;
      }
      const nextApis = genericApis ?? records.genericApis;
      const raw = JSON.stringify({ ...records.metadata, flows, genericApis: nextApis });
      localStorage.setItem(STORAGE_KEY, raw);
      setRecords({ ...records, flows, genericApis: nextApis, raw, error: "" });
      setNotice("");
      return true;
    } catch {
      setNotice("El navegador no pudo guardar el cambio. Revisá el almacenamiento e intentá de nuevo.");
      return false;
    }
  }

  async function reload() {
    if (agent) {
      setNotice("");
      try { return await agent.reload(); }
      catch (error) { setNotice(error.message || "No se pudo recargar el agente."); return null; }
    }
    setRecords(readStorage());
    setNotice("");
  }

  if (agent) return { agentId: agent.agentId, scoped: true, flows: scoped.current.workspace.flows, genericApis: scoped.current.workspace.genericApis,
    workspace: scoped.current.workspace, loading: agent.loading, saving: scoped.current.pending > 0 || agent.saving,
    failure: notice || agent.failure || agent.error, migrationNotice: "", save, reload };
  return { scoped: false, flows: records.flows, genericApis: records.genericApis,
    workspace: { ...records.metadata, flows: records.flows, genericApis: records.genericApis },
    failure: notice || records.error, migrationNotice: records.migrationNotice, save, reload };
}
