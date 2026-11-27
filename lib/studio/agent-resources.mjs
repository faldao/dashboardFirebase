import { nextResource, resourceId } from './model.mjs';

export const LEGACY_FLOW_STORAGE_KEY = 'viproomer.studio.flow-drafts.v1';
const clone = value => structuredClone(value);
const record = value => value && typeof value === 'object' && !Array.isArray(value);

export function workspaceResources(value = {}) {
  if (!record(value)) throw new Error('El espacio de trabajo del agente no es válido.');
  const result = { ...value };
  for (const key of ['flows', 'genericApis', 'prompts']) {
    const items = value[key] ?? [];
    if (!Array.isArray(items) || items.some(item => !record(item) || typeof item.id !== 'string') || new Set(items.map(item => item.id)).size !== items.length) {
      throw new Error(`Los recursos ${key} del agente no son válidos.`);
    }
    result[key] = items;
  }
  return result;
}

/** Explicit import only. Reading the old browser workspace never migrates,
 * deletes or writes it, and never creates example flows for an empty agent. */
export function readLegacyWorkspace(storage = globalThis.localStorage) {
  const raw = storage?.getItem(LEGACY_FLOW_STORAGE_KEY);
  if (!raw) return { flows: [], genericApis: [] };
  const parsed = JSON.parse(raw), original = Array.isArray(parsed) ? { flows: parsed, genericApis: [] } : parsed;
  const normalized = workspaceResources(original), { flows } = normalized;
  if (flows.some(flow => !Array.isArray(flow.steps))) throw new Error('El espacio anterior contiene un flujo no válido.');
  const { prompts, ...workspace } = normalized;
  return clone(workspace);
}

export function replaceWorkspaceResources(workspace, changes) {
  const current = workspaceResources(workspace), next = { ...current };
  for (const key of Object.keys(changes)) {
    if (!['flows', 'genericApis', 'prompts'].includes(key)) throw new Error('El cambio contiene recursos ajenos a esta edición.');
    next[key] = clone(changes[key]);
  }
  return workspaceResources(next);
}

export function updateWorkspacePrompt(workspace, value, { create = false, expectedRevision, deleted } = {}) {
  const current = workspaceResources(workspace), id = resourceId(value.id), previous = current.prompts.find(item => item.id === id);
  if (create && previous) throw new Error('Ya existe un prompt con ese ID en este agente.');
  if (!create && !previous) throw new Error('El prompt ya no existe en este agente. Recargá antes de editar.');
  if (previous && expectedRevision != null && (previous._studio?.revision || 0) !== expectedRevision) throw new Error('Otra edición guardó cambios en este prompt. Recargalo antes de guardar.');
  const next = nextResource({ ...value, id }, previous || null);
  if (typeof deleted === 'boolean') next._studio.deleted = deleted;
  while (JSON.stringify(next).length > 600000 && next._studioHistory.length) next._studioHistory.pop();
  if (new TextEncoder().encode(JSON.stringify(next)).length > 800000) throw new Error('El prompt es demasiado grande para guardarlo.');
  return { workspace: replaceWorkspaceResources(current, { prompts: previous ? current.prompts.map(item => item.id === id ? next : item) : [...current.prompts, next] }), prompt: next };
}

/** Persist only through the owning agent context. The functional update merges
 * against the latest CAS workspace, preserving other resource libraries. */
export function createAgentPromptStore({ agentId, getWorkspace, saveWorkspace }) {
  if (!agentId || typeof getWorkspace !== 'function' || typeof saveWorkspace !== 'function') throw new Error('Falta el espacio de trabajo del agente.');
  return {
    async readPrompt(id) { return clone(workspaceResources(getWorkspace()).prompts.find(item => item.id === resourceId(id)) || null); },
    async savePrompt(value, options = {}) {
      const saved = await saveWorkspace(current => updateWorkspacePrompt(current, value, options).workspace);
      return clone(workspaceResources(saved).prompts.find(item => item.id === resourceId(value.id)));
    },
    async trashPrompt(id, deleted, options = {}) {
      const saved = await saveWorkspace(current => {
        const previous = workspaceResources(current).prompts.find(item => item.id === resourceId(id));
        if (!previous) throw new Error('El prompt ya no existe en este agente.');
        return updateWorkspacePrompt(current, previous, { ...options, deleted }).workspace;
      });
      return clone(workspaceResources(saved).prompts.find(item => item.id === resourceId(id)));
    },
  };
}
