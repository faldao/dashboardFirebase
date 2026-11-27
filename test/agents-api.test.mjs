import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentsHandler } from '../api/agents.mjs';
import { MAX_AGENT_BYTES } from '../lib/studio/agents-model.mjs';
import { fixture, OWNER, PHONE, input } from './agents-fixture.mjs';

function endpoint(app, overrides = {}) {
  const tokens = [];
  const handler = createAgentsHandler({ services: async () => ({ store: app.store, uids: new Set([OWNER, 'owner-two']), auth: {
    async verifyIdToken(token, revoked) {
      tokens.push({ token, revoked });
      if (token === 'expired') throw Object.assign(new Error('DO-NOT-EXPOSE-TOKEN'), { code: 'auth/id-token-expired' });
      if (token === 'unavailable') throw new Error('DO-NOT-EXPOSE-SDK');
      return { uid: ['anonymous', 'custom'].includes(token) ? OWNER : token, firebase: { sign_in_provider: ['anonymous', 'custom'].includes(token) ? token : token === 'owner-two' ? 'google.com' : 'password' } };
    },
  }, ...overrides }) });
  return { tokens, async call(body, { token = OWNER, method = 'POST', headers = {} } = {}) {
    const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body }, response);
    return response;
  } };
}

test('las ocho acciones requieren operador allowlisted con sesión real y token no revocado', async () => {
  const app = fixture(), api = endpoint(app);
  for (const action of ['list', 'create', 'load', 'save', 'new_version', 'implement', 'history', 'load_snapshot']) {
    for (const [token, status] of [[null, 401], ['anonymous', 403], ['custom', 403], ['unlisted', 403], ['expired', 401], ['unavailable', 503]]) {
      const result = await api.call({ action, ...input(), owner: OWNER }, { token });
      assert.equal(result.code, status, `${action}:${token}`); assert.doesNotMatch(JSON.stringify(result.body), /DO-NOT-EXPOSE/u);
      assert.equal(result.headers['Cache-Control'], 'no-store');
    }
  }
  assert.equal(app.commits.length, 0); assert.ok(api.tokens.every(row => row.revoked === true));
});

test('API crea, guarda, versiona, implementa y carga historial sin publicar valores no guardados', async () => {
  const app = fixture(), api = endpoint(app);
  const created = await api.call({ action: 'create', ...input(), owner: 'owner-two' });
  assert.equal(created.code, 201); assert.deepEqual(Object.keys(created.body), ['agent']);
  let agent = created.body.agent;
  assert.equal(agent.draftVersion, 1); assert.equal(agent.draftRevision, 1);
  let result = await api.call({ action: 'save', id: agent.id, expectedRevision: 1, name: 'Editado' });
  assert.equal(result.code, 200); agent = result.body.agent; assert.equal(agent.name, 'Editado');
  result = await api.call({ action: 'new_version', id: agent.id, expectedRevision: agent.draftRevision });
  assert.equal(result.code, 200); agent = result.body.agent; assert.equal(agent.draftVersion, 2);
  result = await api.call({ action: 'implement', id: agent.id, expectedRevision: agent.draftRevision, workspace: { injected: true } });
  assert.equal(result.code, 200); agent = result.body.agent;
  assert.equal((await app.store.loadPublishedAgent(PHONE)).workspace.injected, undefined);
  result = await api.call({ action: 'load', id: agent.id }); assert.deepEqual(result.body.agent, agent);
  result = await api.call({ action: 'list' }); assert.deepEqual(result.body.agents.map(row => row.id), [agent.id]);
  result = await api.call({ action: 'history', id: agent.id });
  assert.ok(result.body.snapshots.some(row => row.kind === 'version')); assert.ok(result.body.snapshots.some(row => row.kind === 'production'));
  result = await api.call({ action: 'load_snapshot', id: agent.id, snapshotId: agent.production.snapshotId });
  assert.equal(result.code, 200); assert.deepEqual(result.body.snapshot.workspace, agent.workspace);
  assert.doesNotMatch(JSON.stringify(result.body), /"owner"|ciphertext|encryptionKey|"key"/u);
});

test('otro operador habilitado no puede cargar, guardar, publicar ni abrir snapshot de un agente ajeno', async () => {
  const app = fixture(), api = endpoint(app), own = (await api.call({ action: 'create', ...input() })).body.agent;
  const other = (await api.call({ action: 'create', ...input('Dos') }, { token: 'owner-two' })).body.agent;
  const history = (await api.call({ action: 'history', id: own.id })).body.snapshots;
  for (const action of ['load', 'save', 'new_version', 'implement', 'history', 'load_snapshot']) {
    const result = await api.call({ action, id: own.id, owner: OWNER, expectedRevision: 1, snapshotId: history[0].id }, { token: 'owner-two' });
    assert.equal(result.code, 404, action);
  }
  assert.equal((await api.call({ action: 'load_snapshot', id: other.id, snapshotId: history[0].id }, { token: 'owner-two' })).code, 404);
  assert.deepEqual((await api.call({ action: 'list' }, { token: 'owner-two' })).body.agents.map(row => row.id), [other.id]);
});

test('API conserva CAS y rechaza acciones internas, JSON inválido, formatos incorrectos y cuerpos excesivos', async () => {
  const app = fixture(), api = endpoint(app), created = (await api.call({ action: 'create', ...input() })).body.agent;
  assert.equal((await api.call({ action: 'save', id: created.id, expectedRevision: 9, name: 'Obsoleto' })).code, 409);
  assert.equal((await api.call({ action: 'loadPublishedAgent', phoneNumberId: PHONE })).code, 400);
  assert.equal((await api.call({ action: 'list' }, { method: 'GET' })).code, 405);
  assert.equal((await api.call('{broken')).code, 400);
  assert.equal((await api.call({ action: 'list' }, { headers: { 'content-type': 'text/plain' } })).code, 415);
  assert.equal((await api.call({ action: 'list' }, { headers: { 'content-length': String(MAX_AGENT_BYTES + 65537) } })).code, 413);
  assert.equal((await api.call([])).code, 400);
});

test('errores de almacenamiento se resumen sin registrar ni devolver SDK, credenciales o configuración', async () => {
  const api = endpoint(fixture(), { store: { list: async () => { throw new Error('DO-NOT-EXPOSE-PRIVATE-SDK-AND-KEY'); } } });
  const result = await api.call({ action: 'list' });
  assert.equal(result.code, 503); assert.deepEqual(Object.keys(result.body), ['error']);
  assert.doesNotMatch(JSON.stringify(result.body), /DO-NOT-EXPOSE/u);
});
