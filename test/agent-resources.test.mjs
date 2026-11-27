import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentPromptStore, readLegacyWorkspace, replaceWorkspaceResources, updateWorkspacePrompt, workspaceResources, LEGACY_FLOW_STORAGE_KEY } from '../lib/studio/agent-resources.mjs';
import { agentPath } from '../lib/studio/agent-path.mjs';

function fixture(id, source) {
  let workspace = structuredClone(source), revision = 0;
  const writes = [];
  return {
    writes, get workspace() { return workspace; }, get revision() { return revision; },
    replace(next) { workspace = next; },
    store: createAgentPromptStore({ agentId: id, getWorkspace: () => workspace, saveWorkspace: async updater => {
      assert.equal(typeof updater, 'function');
      const next = updater(workspace); writes.push({ agentId: id, expectedRevision: revision, workspace: structuredClone(next) });
      workspace = structuredClone(next); revision++; return workspace;
    } }),
  };
}
const initial = () => ({ flows: [{ id: 'inicio', steps: [] }], genericApis: [{ id: 'buscar', name: 'API de prueba' }], prompts: [{ id: 'HANDLER1', descripcion: 'Copia del agente', rol_principal: { activo: true, contenido: 'Texto original' } }], custom: { preserved: true } });

test('same prompt IDs are isolated by owning agent and preserve the original import', async () => {
  const original = initial(), before = structuredClone(original), a = fixture('a', original), b = fixture('b', original);
  const changed = await a.store.savePrompt({ ...(await a.store.readPrompt('HANDLER1')), descripcion: 'Sólo agente A' }, { expectedRevision: 0 });
  assert.equal(changed.descripcion, 'Sólo agente A');
  assert.equal((await b.store.readPrompt('HANDLER1')).descripcion, 'Copia del agente');
  assert.deepEqual(original, before); assert.deepEqual(a.workspace.flows, before.flows); assert.deepEqual(a.workspace.genericApis, before.genericApis);
  assert.equal(a.writes[0].agentId, 'a'); assert.equal(b.writes.length, 0);
  await a.store.trashPrompt('HANDLER1', true, { expectedRevision: changed._studio.revision });
  assert.equal((await a.store.readPrompt('HANDLER1'))._studio.deleted, true);
  assert.equal((await b.store.readPrompt('HANDLER1'))._studio?.deleted, undefined);
});

test('prompt mutations merge the latest flow/API workspace and reject stale resource revisions', async () => {
  const a = fixture('a', initial()), draft = await a.store.readPrompt('HANDLER1');
  const newer = replaceWorkspaceResources(a.workspace, { flows: [{ id: 'otro', steps: [] }], genericApis: [{ id: 'api-nueva' }] });
  a.replace(newer);
  const saved = await a.store.savePrompt({ ...draft, descripcion: 'Editado' }, { expectedRevision: 0 });
  assert.equal(a.workspace.flows[0].id, 'otro'); assert.equal(a.workspace.genericApis[0].id, 'api-nueva'); assert.equal(a.workspace.custom.preserved, true);
  await assert.rejects(a.store.savePrompt({ ...draft, descripcion: 'Borrador viejo' }, { expectedRevision: 0 }), /Otra edición/u);
  assert.equal(a.writes.length, 1); assert.equal((await a.store.readPrompt('HANDLER1')).descripcion, saved.descripcion);
  await assert.rejects(a.store.trashPrompt('HANDLER1', true, { expectedRevision: 0 }), /Otra edición/u);
  assert.equal(a.writes.length, 1);
});

test('flow/API replacement cannot erase prompts or leak mutable resource references', () => {
  const original = initial(), flows = [{ id: 'nuevo', steps: [] }];
  const changed = replaceWorkspaceResources(original, { flows });
  flows[0].id = 'mutation';
  assert.equal(changed.flows[0].id, 'nuevo'); assert.equal(original.flows[0].id, 'inicio'); assert.deepEqual(changed.prompts, original.prompts);
  assert.throws(() => replaceWorkspaceResources(original, { agentId: 'other' }), /ajenos/u);
  assert.throws(() => workspaceResources({ prompts: [{ id: 'x' }, { id: 'x' }] }), /no son válidos/u);
  assert.throws(() => updateWorkspacePrompt(original, { id: 'HANDLER1' }, { create: true }), /Ya existe/u);
});

test('legacy import reads a copy explicitly, never writes storage or seeds empty agents', () => {
  const raw = JSON.stringify({ flows: [{ id: 'legacy', steps: [] }], genericApis: [{ id: 'legacy-api' }], prompts: [{ id: 'not-imported-here' }], entryFlowId:'legacy', custom:{preserved:true} });
  let reads = 0;
  const storage = { getItem(key) { assert.equal(key, LEGACY_FLOW_STORAGE_KEY); reads++; return raw; }, setItem() { assert.fail('read-only import must not write'); }, removeItem() { assert.fail('import must preserve browser data'); } };
  const imported = readLegacyWorkspace(storage); imported.flows[0].id = 'changed';
  assert.equal(JSON.parse(raw).flows[0].id, 'legacy'); assert.equal(reads, 1); assert.equal(Object.hasOwn(imported, 'prompts'), false);
  assert.equal(imported.entryFlowId,'legacy');assert.deepEqual(imported.custom,{preserved:true});
  assert.deepEqual(readLegacyWorkspace({ getItem: () => null }), { flows: [], genericApis: [] });
  assert.deepEqual(workspaceResources({}), { flows: [], genericApis: [], prompts: [] });
});

test('resource links stay under their agent and encode path segments', () => {
  assert.equal(agentPath('agente-a', 'flujos', 'inicio'), '/agentes/agente-a/flujos/inicio');
  assert.equal(agentPath('agente-b', 'prompts', 'HANDLER1'), '/agentes/agente-b/prompts/HANDLER1');
  assert.equal(agentPath('a b', 'apis', 'buscar:uno/dos'), '/agentes/a%20b/apis/buscar%3Auno%2Fdos');
  assert.equal(agentPath('a', ''), '/agentes/a');
});
