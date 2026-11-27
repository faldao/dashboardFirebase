import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDevelopmentStore } from '../lib/development/store.mjs';
import { createDevelopmentCoordinator } from '../lib/development/coordinator.mjs';
import { createGitService } from '../lib/development/git-service.mjs';
import { createDeployService } from '../lib/development/deploy-service.mjs';
import { invalidate, assertDeployable, DevelopmentError } from '../lib/development/model.mjs';
import { fixture, KEY } from './agents-fixture.mjs';

const OWNER = 'development-owner', BASE = 'a'.repeat(40), TREE = 'b'.repeat(40), COMMIT = 'c'.repeat(40), WRONG = 'd'.repeat(40);
const config = { repository: 'fixture/public-project', baseBranch: 'main', projectId: 'project-test', teamId: 'team-test', githubToken: 'fixture-github-private', deployToken: 'fixture-vercel-private', turnTimeoutMs: 1200000, idleSeconds: 300, timeoutMs: 1800000 };
function storage() { const app = fixture(); return { ...app, store: createDevelopmentStore(app.database, KEY) }; }
function deployable() {
  return { id: randomUUID(), owner: OWNER, branch: 'codex/development-test', baseBranch: 'main', baseSha: BASE, currentSha: COMMIT, revision: TREE, savedRevision: TREE, verifiedRevision: TREE,
    checks: [{ id: 'tests', required: true, state: 'passed', revision: TREE }], versions: [{ sha: COMMIT, revision: TREE }] };
}
async function running(overrides = {}) {
  const app = storage(), task = await app.store.create(OWNER, { operationId: randomUUID(), title: 'Tarea privada QA' }, config);
  await app.store.update(task.id, OWNER, value => Object.assign(value, { baseSha: BASE, currentSha: BASE, revision: TREE,
    sandbox: { name: 'sandbox-test', status: 'running' }, agent: { sessionId: 'sess_fixture', environmentId: 'env_fixture', status: 'in_progress' } }));
  const operationId = randomUUID();
  await app.store.begin(task.id, OWNER, { action: 'instruct', taskId: task.id, operationId, instruction: 'Modificá sólo el fixture', expectedRevision: TREE });
  await app.store.checkpoint(task.id, operationId, (_task, operation) => { operation.phase = 'turn'; operation.state = 'queued'; operation.startedTurnAt = Date.now(); });
  const calls = [], queued = [];
  const agents = { cancelSession: async id => { calls.push(['cancel', id]); }, retrieveSession: async () => ({ id: 'sess_fixture', status: 'in_progress' }),
    listItems: async () => ({ data: [], has_more: false }), listTurns: async () => ({ data: [{ id: 'turn_fixture', status: 'in_progress', session_id: 'sess_fixture', subagent_id: null }], has_more: false }),
    retrieveTurn: async () => ({ id: 'turn_fixture', status: 'in_progress', session_id: 'sess_fixture', subagent_id: null }), ...overrides.agents };
  const coordinator = createDevelopmentCoordinator({ store: app.store, queue: { send: async (...values) => queued.push(values) }, agents,
    sandbox: { attach: async () => ({ name: 'sandbox-test', status: 'running' }), ...overrides.sandbox },
    workspace: { name: () => 'sandbox-test', inventory: async () => ({ tree: TREE, files: [], diff: '', truncated: false }) }, commands: {}, git: {}, deploy: {}, config });
  return { ...app, task, operationId, coordinator, calls, queued, agents };
}

test('owner y operación idempotente son independientes entre cuentas y rechazan payload/revisión cambiados', async () => {
  const app = storage(), idempotency = randomUUID();
  const first = await app.store.create(OWNER, { operationId: idempotency, title: 'Privada A' }, config), other = await app.store.create('another-owner', { operationId: idempotency, title: 'Privada B' }, config);
  assert.notEqual(first.id, other.id);
  for (const action of [() => app.store.load(first.id, 'another-owner'), () => app.store.begin(first.id, 'another-owner', { operationId: randomUUID(), action: 'checks' }), () => app.store.update(first.id, 'another-owner', task => { task.title = 'No permitido'; }), () => app.store.events(first.id, 'another-owner')]) await assert.rejects(action(), { status: 404 });
  const op = { operationId: randomUUID(), action: 'instruct', instruction: 'Primera instrucción', expectedRevision: null };
  const created = await app.store.begin(first.id, OWNER, op), commits = app.commits.length;
  const repeated = await app.store.begin(first.id, OWNER, { ...op, expectedRevision: 'old-revision' });
  assert.equal(repeated.reused, true); assert.equal(repeated.operation.id, created.operation.id); assert.equal(app.commits.length, commits);
  await assert.rejects(app.store.begin(first.id, OWNER, { ...op, instruction: 'Otra instrucción' }), { status: 409 });
  await assert.rejects(app.store.begin(first.id, OWNER, { ...op, operationId: randomUUID() }), { status: 409 });
});

test('cambio de árbol invalida checks y no permite desplegar SHA o revisión distintos de lo verificado', () => {
  const task = deployable(); assert.equal(assertDeployable(task, COMMIT).sha, COMMIT);
  assert.throws(() => assertDeployable(task, WRONG), { status: 409 });
  invalidate(task, WRONG); assert.equal(task.verifiedRevision, null); assert.equal(task.checks[0].stale, true);
  assert.throws(() => assertDeployable(task, COMMIT), { status: 409 });
  invalidate(task, TREE); assert.throws(() => assertDeployable(task, COMMIT), { status: 409 }, 'volver al árbol anterior no restaura una aprobación invalidada');
});

test('cancelar sólo registra la intención bajo CAS; no manda cancelSession fuera del worker con mutex', async () => {
  const app = await running();
  const task = await app.coordinator.cancel(OWNER, app.task.id);
  assert.equal(task.operation, app.operationId); assert.equal(task.cancelRequested, true);
  assert.deepEqual(app.calls, [], 'el request HTTP no puede cancelar un turno que cambie antes del CAS');
  await assert.rejects(app.coordinator.cancel('another-owner', app.task.id), { status: 404 }); assert.deepEqual(app.calls, []);
});

test('worker cancelando conserva lock hasta confirmar que el turno proveedor terminó', async () => {
  const app = await running(); await app.coordinator.cancel(OWNER, app.task.id);
  await app.coordinator.run({ taskId: app.task.id, operationId: app.operationId, tick: 0 });
  const task = await app.store.load(app.task.id, OWNER);
  assert.equal(task.operation, app.operationId); assert.ok(task.cancelRequested);
  await assert.rejects(app.store.begin(task.id, OWNER, { action: 'file_write', operationId: randomUUID(), expectedRevision: TREE }), { status: 409 });
});

test('una desconexión transitoria durante turn no libera archivos mientras el agente puede seguir trabajando', async () => {
  const disconnected = Object.assign(new Error('Desconectado temporalmente'), { name: 'DevelopmentProviderError', status: 503, code: 'PROVIDER_TEMPORARILY_UNAVAILABLE', retryable: true });
  const app = await running({ agents: { retrieveSession: async () => { throw disconnected; } } });
  await app.coordinator.run({ taskId: app.task.id, operationId: app.operationId, tick: 0 }).catch(error => { assert.equal(error.retryable, true); });
  const task = await app.store.load(app.task.id, OWNER), operation = await app.store.getOperation(task.id, app.operationId);
  assert.equal(task.operation, app.operationId); assert.notEqual(operation.state, 'failed');
  await assert.rejects(app.store.begin(task.id, OWNER, { action: 'file_write', operationId: randomUUID(), expectedRevision: TREE }), { status: 409 });
});

test('Git rechaza árbol subido distinto sin crear commit ni mover referencias', async () => {
  const writes = [], task = deployable(), git = createGitService(config, { fetchImpl: async (raw, options) => {
    const url = new URL(raw); if (options.method !== 'GET') writes.push({ path: url.pathname, method: options.method });
    if (url.pathname.endsWith('/git/ref/heads/main')) return Response.json({ object: { sha: BASE } });
    if (url.pathname.includes('/git/ref/heads/')) return Response.json({}, { status: 404 });
    if (url.pathname.endsWith('/git/commits/' + COMMIT)) return Response.json({ tree: { sha: TREE } });
    if (url.pathname.endsWith('/git/blobs')) return Response.json({ sha: 'e'.repeat(40) });
    if (url.pathname.endsWith('/git/trees')) return Response.json({ sha: WRONG });
    throw Error('Unexpected Git request: ' + url.pathname);
  } });
  await assert.rejects(git.save(task, [{ path: 'src/test.js', content: Buffer.from('fixture') }], 'Guardar QA', randomUUID()), { status: 409, code: 'tree_mismatch' });
  assert.deepEqual(writes.map(row => row.path.split('/').at(-1)), ['blobs', 'trees']);
});

test('Git reintento con marcador del mismo op y árbol exacto reutiliza commit sin otro POST/PATCH', async () => {
  const operationId = randomUUID(), task = deployable(); let mutations = 0;
  const git = createGitService(config, { fetchImpl: async (raw, options) => {
    if (options.method !== 'GET') mutations++;
    const path = new URL(raw).pathname;
    if (path.endsWith('/heads/main')) return Response.json({ object: { sha: BASE } });
    if (path.includes('/git/ref/heads/')) return Response.json({ object: { sha: WRONG } });
    if (path.endsWith('/git/commits/' + WRONG)) return Response.json({ message: `Development-Operation: ${operationId}`, tree: { sha: TREE }, committer: { date: '2026-11-27T00:00:00Z' } });
    throw Error('Unexpected Git request');
  } });
  const saved = await git.save(task, [], 'QA', operationId); assert.equal(saved.sha, WRONG); assert.equal(saved.revision, TREE); assert.equal(mutations, 0);
});

test('deploy no toca Vercel con SHA no verificado o publicación sin confirmación explícita', async () => {
  let calls = 0; const deploy = createDeployService(config, { git: {}, fetchImpl: async () => { calls++; throw Error('No debe llamar'); } });
  await assert.rejects(deploy.create(deployable(), { sha: WRONG, target: 'preview', operationId: randomUUID() }), { status: 409 });
  await assert.rejects(deploy.create(deployable(), { sha: COMMIT, target: 'production', operationId: randomUUID(), confirm: false }), { status: 400 }); assert.equal(calls, 0);
});

for (const mismatch of ['task', 'target']) test(`deploy idempotente exige misma tarea/target/SHA: ${mismatch}`, async () => {
  const task = deployable(), operationId = randomUUID(); let created = 0;
  const deploy = createDeployService(config, { git: { repository: async () => ({ id: 123 }) }, fetchImpl: async (_url, options) => {
    if (options.method !== 'GET') created++;
    return Response.json({ deployments: [{ id: 'dpl_fixture', target: mismatch === 'target' ? undefined : 'production', readyState: 'READY', meta: { studioOperation: operationId, studioSha: COMMIT, studioTask: mismatch === 'task' ? randomUUID() : task.id } }] });
  } });
  await assert.rejects(deploy.create(task, { sha: COMMIT, target: 'production', operationId, confirm: true }), { status: 409 }); assert.equal(created, 0);
});

test('retrieve no acepta que Vercel cambie el SHA del despliegue guardado', async () => {
  const deploy = createDeployService(config, { git: {}, fetchImpl: async () => Response.json({ id: 'dpl_fixture', readyState: 'READY', meta: { studioSha: WRONG } }) });
  await assert.rejects(deploy.retrieve('dpl_fixture', COMMIT), { status: 409 });
});
