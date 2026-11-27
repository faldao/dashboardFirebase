import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import OpenAI from 'openai';
import { createDevelopmentHandler } from '../api/development.mjs';
import { createDevelopmentStore } from '../lib/development/store.mjs';
import { createDevelopmentCoordinator } from '../lib/development/coordinator.mjs';
import { createCommandService } from '../lib/development/commands.mjs';
import { createWorkspaceService } from '../lib/development/workspace.mjs';
import { createGitService } from '../lib/development/git-service.mjs';
import { createDeployService } from '../lib/development/deploy-service.mjs';
import { createOpenAIAgentsProvider } from '../lib/development/providers/openai-agents.mjs';
import { createVercelSandboxProvider } from '../lib/development/providers/vercel-sandbox.mjs';
import { configuration } from '../lib/development/config.mjs';
import { loadDevelopmentServices } from '../lib/development/server.mjs';
import { fixture, KEY } from './agents-fixture.mjs';

const OWNER = 'workflow-owner';
const BASE = 'a'.repeat(40), BASE_TREE = 'b'.repeat(40), TREE = 'c'.repeat(40), COMMIT = 'd'.repeat(40), OTHER_SHA = 'e'.repeat(40);
const WORKSPACE = '/vercel/sandbox/project';
const CONNECTION = 'wss://codex-cloud-environments.chatgpt.com/fixture?opaque=a%2Fb%3D';
const CHANGED_SOURCE = 'export const greeting = "Hola, Osvaldo";\n';
const config = {
  repository: 'workflow-fixture/public-project', baseBranch: 'main', projectId: 'project_fixture', teamId: 'team_fixture',
  sandboxProjectId: 'sandbox_project_fixture', sandboxTeamId: 'sandbox_team_fixture', sandboxToken: 'fixture-dedicated-sandbox-token',
  githubToken: 'fixture-github-backend-only', deployToken: 'fixture-vercel-deploy-backend-only',
  apiKey: 'fixture-openai-backend-only', executorApiKey: 'fixture-executor-environment-only', model: 'fixture-explicit-model', executorVersion: '0.174.0-alpha.8',
  queueConfigured: true, workspaceDirectory: WORKSPACE, turnTimeoutMs: 1_200_000, idleSeconds: 300, timeoutMs: 300_000, previewPort: 5173, adminOrigin: 'https://studio.fixture.test',
};

/** All synthetic providers and virtual VM state are confined to this test file.
 * API, coordinator, encrypted persistent store, SDK adapters, real OpenAI SDK,
 * command/workspace brokers, Git and deploy services remain the production code.
 */
function workflowFixture() {
  const databaseFixture = fixture();
  const queued = [], ignoredIdle = [], instances = new Set(), calls = [];
  const state = {
    session: null, connected: false, submissions: new Map(), turns: [{ id: 'turn_previous', status: 'completed', subagent_id: null }], items: [],
    requiredActions: [], requiresAction: false, rootStatus: null, actionResponses: [],
    publishTurn: false, finishTurn: false, sessionStatus: 'idle', resource: null, commandCounter: 0, processRecords: new Map(), receipts: new Map(),
    autoPassCommands: true, autoItems: true, tree: BASE_TREE, checkedOut: false, branchHead: null, deployment: null, failSessionPoll: false, failItemsPoll: false, vmGeneration: 1, configOverrides: {}, previewReady: true, deferProcessKill: false,
    files: new Map([
      ['package.json', Buffer.from(JSON.stringify({ scripts: { dev: 'vite', lint: 'node lint.mjs', test: 'node --test', build: 'vite build' } }))],
      ['package-lock.json', Buffer.from('{"lockfileVersion":3}')],
      ['src/view.jsx', Buffer.from('export const greeting = "Hola";\n')],
    ]),
  };
  function currentSession() {
    return { ...state.session, status: state.requiresAction ? 'requires_action' : state.sessionStatus, required_actions: state.requiredActions };
  }
  function page(data) { return { object: 'list', data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null }; }
  function materializeTurn() {
    if (state.publishTurn && !state.turns.some(turn => turn.id === 'turn_new')) {
      state.turns.unshift({ id: 'turn_new', session_id: 'sess_workflow', subagent_id: null, status: 'in_progress' });
      state.sessionStatus = 'in_progress';
    }
    if (state.finishTurn) {
      const turn = state.turns.find(turn => turn.id === 'turn_new');
      if (turn) {
        turn.status = 'completed'; state.sessionStatus = 'idle'; state.tree = TREE;
        state.files.set('src/view.jsx', Buffer.from(CHANGED_SOURCE));
        if (state.autoItems) state.items = [{ id: 'item_result', role: 'assistant', type: 'message', status: 'completed', content: [{ type: 'output_text', text: 'Actualicé el saludo y conservé el resto.' }] }];
      }
    }
    if (state.rootStatus) {
      const turn = state.turns.find(turn => turn.id === 'turn_new');
      if (turn) turn.status = state.rootStatus;
    }
  }
  const openaiFetch = async (rawUrl, options) => {
    const url = new URL(rawUrl), body = options.body ? JSON.parse(options.body) : null;
    calls.push({ provider: 'openai', method: options.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, idempotencyKey: new Headers(options.headers).get('Idempotency-Key') });
    assert.equal(new Headers(options.headers).get('OpenAI-Beta'), 'agents=v1');
    if (url.pathname === '/v1/agents/sessions' && options.method === 'POST') {
      assert.deepEqual(body.environment, { type: 'self_hosted', workspace_directory: WORKSPACE });
      assert.equal(state.session, null, 'a provider restart must not create another session');
      state.session = { id: 'sess_workflow', object: 'agent.session', metadata: body.metadata, environment: { type: 'self_hosted', id: 'env_workflow', remote_url: CONNECTION, workspace_directory: WORKSPACE } };
      return Response.json(currentSession());
    }
    if (url.pathname === '/v1/agents/sessions') return Response.json(page(state.session ? [currentSession()] : []));
    if (url.pathname === '/v1/agents/environments/env_workflow') return Response.json({ id: 'env_workflow', type: 'self_hosted', status: state.connected ? 'connected' : 'pending', files: [], plugins: [], skills: [] });
    if (url.pathname.endsWith('/events')) {
      const event = body.events[0];
      if (event.type === 'agent.session.input.message') {
        const key = new Headers(options.headers).get('Idempotency-Key');
        assert.ok(key);
        if (state.submissions.has(key)) assert.deepEqual(state.submissions.get(key), body);
        else state.submissions.set(key, body);
        // Deliberately idle with no new turn yet: coordinator may not claim completion.
        state.sessionStatus = 'idle';
      } else if (['agent.session.input.mcp_approval_request_result', 'agent.session.input.tool_result'].includes(event.type)) {
        state.actionResponses.push({ event: structuredClone(event), idempotencyKey: new Headers(options.headers).get('Idempotency-Key') });
        // Acceptance does not clear the next polled required_actions snapshot.
      } else assert.equal(event.type, 'agent.session.input.cancel');
      return new Response(null, { status: 202 });
    }
    if (url.pathname.endsWith('/turns')) { materializeTurn(); return Response.json(page(state.turns)); }
    if (url.pathname.endsWith('/items')) {
      if (state.failItemsPoll) return Response.json({ error: { message: 'temporary fixture items disconnect' } }, { status: 503 });
      const after = url.searchParams.get('after'), limit = Number(url.searchParams.get('limit')) || 100;
      const ordered = url.searchParams.get('order') === 'desc' ? [...state.items].reverse() : [...state.items];
      const remaining = after ? ordered.slice(ordered.findIndex(item => item.id === after) + 1) : ordered;
      return Response.json({ ...page(remaining.slice(0, limit)), has_more: remaining.length > limit });
    }
    if (url.pathname.endsWith('/sessions/sess_workflow')) {
      if (state.failSessionPoll) return Response.json({ error: { message: 'temporary fixture transport error' } }, { status: 503 });
      materializeTurn(); return Response.json(currentSession());
    }
    throw Error(`Unexpected in-memory OpenAI route: ${url.pathname}`);
  };
  function commandRecord({ exitCode = 0, stdout = '', detached = false } = {}) {
    const id = `cmd_${++state.commandCounter}`;
    const record = { cmdId: id, exitCode: detached ? null : exitCode, startedAt: Date.now(),
      async wait({ signal } = {}) { if (record.exitCode === null) await delay(60_000, undefined, { signal }); return record; },
      async *logs() { if (stdout) yield { stream: 'stdout', data: stdout }; }, async kill() { calls.push({ provider: 'vm_command', action: 'kill', id }); record.terminationRequested = true; if (!state.deferProcessKill) record.exitCode = 143; } };
    state.processRecords.set(id, record);
    return record;
  }
  async function virtualCommand(params) {
    calls.push({ provider: 'vm', command: params.cmd, args: params.args, env: params.env });
    assert.equal(params.cwd, WORKSPACE);
    assert.equal(Object.values(params.env ?? {}).includes(config.apiKey), false);
    assert.equal(Object.values(params.env ?? {}).includes(config.githubToken), false);
    assert.equal(Object.values(params.env ?? {}).includes(config.deployToken), false);
    if (params.cmd === 'codex') {
      assert.deepEqual(params.args, ['exec-server', '--remote', CONNECTION, '--environment-id', 'env_workflow']);
      assert.deepEqual(params.env, { CODEX_API_KEY: config.executorApiKey });
      state.connected = true; return commandRecord({ detached: true });
    }
    if (params.cmd === 'npm') { assert.deepEqual(params.args, ['install', '--global', '@openai/codex@0.174.0-alpha.8']); return commandRecord(); }
    assert.equal(params.cmd, 'node');
    if (params.args[0] === 'tools/development-preview.mjs') {
      assert.equal(params.detached, true);
      assert.match(params.env.STUDIO_PREVIEW_ACCESS_TOKEN, /^[a-f0-9]{64}$/u);
      assert.equal(params.env.STUDIO_PREVIEW_ALLOWED_FRAME_ORIGIN, config.adminOrigin);
      return commandRecord({ detached: true });
    }
    const programIndex = params.args.indexOf('-e') + 1, program = params.args[programIndex], args = params.args.slice(programIndex + 1);
    if (program.includes('/__studio_health')) return commandRecord({ exitCode: state.previewReady ? 0 : 1 });
    if (program.includes('studio.baseSha')) {
      assert.deepEqual(args, [`https://github.com/${config.repository}.git`, BASE, state.resource.branch, WORKSPACE]);
      state.checkedOut = true; return commandRecord({ stdout: '{}' });
    }
    if (program.includes("fs.openSync(prefix+'.lock','wx')")) {
      const [id, command, argsJSON] = args;
      if (!state.receipts.has(id)) state.receipts.set(id, { state: state.autoPassCommands ? 'passed' : 'running', exitCode: state.autoPassCommands ? 0 : null, log: `${command} ${JSON.parse(argsJSON).join(' ')}`, boot: 'boot_fixture', pid: 10, childPid: 11 });
      return commandRecord();
    }
    if (program.includes('result.log=buf.toString()')) return commandRecord({ stdout: JSON.stringify(state.receipts.get(args[0]) ?? { state: 'pending' }) });
    if (program.includes("process.kill(-r.childPid,'SIGTERM')")) {
      const receipt = state.receipts.get(args[0]);
      assert.ok(receipt); receipt.cancellationRequested = true;
      // Signal delivery does not fabricate a terminal receipt.
      return commandRecord({ stdout: '{}' });
    }
    if (program.includes("run(['write-tree'])")) {
      return commandRecord({ stdout: JSON.stringify({ tree: state.tree, files: state.tree === TREE && args[0] !== COMMIT ? [{ path: 'src/view.jsx', status: 'M' }] : [], diff: state.tree === TREE ? '+export const greeting = "Hola, Osvaldo";' : '', truncated: false }) });
    }
    if (program.includes("['ls-files','--stage'")) return commandRecord({ stdout: '{"mode":"100644"}' });
    if (program.includes("['ls-files','-z'")) return commandRecord({ stdout: JSON.stringify([...state.files.keys()]) });
    if (program.includes("run(['reset','--soft'")) { state.branchHead = args[1]; return commandRecord({ stdout: '{}' }); }
    throw Error('Unexpected virtual VM program in workflow test');
  }
  const Sandbox = {
    async get({ name, resume }) {
      calls.push({ provider: 'sandbox', action: 'get', name, resume });
      if (!state.resource) throw { status: 404 };
      if (resume) { if (state.resource.status !== 'running') state.vmGeneration++; state.resource.status = 'running'; }
      return state.resource;
    },
    async create(options) {
      assert.equal(state.resource, null);
      assert.equal(options.env, undefined);
      assert.equal(options.token, config.sandboxToken);
      calls.push({ provider: 'sandbox', action: 'create', name: options.name });
      const relative = p => path.posix.relative(WORKSPACE, p);
      state.resource = { name: options.name, branch: `codex/desarrollo-${options.name.slice(7)}`, status: 'running', persistent: true, timeout: options.timeout, image: options.image,
        currentSession: () => ({ sessionId: `vm_workflow_${state.vmGeneration}`, runCommand: virtualCommand, getCommand: async id => state.processRecords.get(id), domain: port => `https://preview-${port}.fixture.vercel.run` }),
        fs: {
          async mkdir() {}, async realpath(p) { return p; },
          async stat(p) { const data = state.files.get(relative(p)); return { size: data?.length ?? 0, isFile: () => Boolean(data) }; },
          async readFile(p) { return state.files.get(relative(p)); },
          async writeFile(p, content) { state.files.set(relative(p), Buffer.from(content)); },
        },
        async stop() { state.resource.status = 'stopped'; calls.push({ provider: 'sandbox', action: 'stop' }); return { snapshot: { id: 'snap_workflow' } }; },
      };
      return state.resource;
    },
  };
  const gitFetch = async (rawUrl, options) => {
    const route = new URL(rawUrl).pathname, body = options.body ? JSON.parse(options.body) : null;
    calls.push({ provider: 'github', method: options.method, route, body });
    assert.equal(options.headers.Authorization, `Bearer ${config.githubToken}`);
    if (route.endsWith('/git/ref/heads/main')) return Response.json({ object: { sha: BASE } });
    if (route.includes('/git/ref/heads/')) return state.branchHead ? Response.json({ object: { sha: state.branchHead } }) : Response.json({}, { status: 404 });
    if (route.endsWith('/git/commits/' + BASE)) return Response.json({ tree: { sha: BASE_TREE } });
    if (route.endsWith('/git/blobs')) { assert.equal(Buffer.from(body.content, 'base64').toString(), CHANGED_SOURCE); return Response.json({ sha: 'f'.repeat(40) }); }
    if (route.endsWith('/git/trees')) return Response.json({ sha: TREE });
    if (route.endsWith('/git/commits')) return Response.json({ sha: COMMIT, committer: { date: '2026-11-27T12:00:00Z' } });
    if (route.endsWith('/git/refs')) { assert.equal(body.sha, COMMIT); state.branchHead = COMMIT; return Response.json({ object: { sha: COMMIT } }); }
    if (route === `/repos/${config.repository}`) return Response.json({ id: 123, default_branch: 'main' });
    throw Error(`Unexpected in-memory GitHub route: ${route}`);
  };
  const deployFetch = async (rawUrl, options) => {
    const url = new URL(rawUrl), body = options.body ? JSON.parse(options.body) : null;
    calls.push({ provider: 'vercel', method: options.method, route: url.pathname, body });
    assert.equal(options.headers.Authorization, `Bearer ${config.deployToken}`);
    if (url.pathname === '/v6/deployments') return Response.json({ deployments: [] });
    if (url.pathname === `/v9/projects/${config.projectId}`) return Response.json({ id: config.projectId, name: 'workflow-fixture', link: { repoId: 123 } });
    if (url.pathname === '/v13/deployments' && options.method === 'POST') {
      assert.equal(body.gitSource.sha, COMMIT);
      state.deployment = { id: 'dpl_workflow', readyState: 'BUILDING', gitSource: body.gitSource, meta: body.meta, target: body.target, url: 'deployment.fixture.vercel.app' };
      return Response.json(state.deployment);
    }
    if (url.pathname === '/v13/deployments/dpl_workflow') return Response.json({ ...state.deployment, readyState: 'READY' });
    throw Error(`Unexpected in-memory Vercel route: ${url.pathname}`);
  };
  function restart() {
    const activeConfig = { ...config, ...state.configOverrides };
    const store = createDevelopmentStore(databaseFixture.database, KEY);
    const client = new OpenAI({ apiKey: config.apiKey, fetch: openaiFetch, maxRetries: 0, logLevel: 'off' });
    const agents = createOpenAIAgentsProvider({ apiKey: config.apiKey, model: config.model, workspaceDirectory: WORKSPACE, client });
    const sandbox = createVercelSandboxProvider({ token: config.sandboxToken, teamId: config.sandboxTeamId, projectId: config.sandboxProjectId, executorApiKey: config.executorApiKey, mainApiKey: config.apiKey, workspaceDirectory: WORKSPACE, repository: config.repository, executorPackage: `@openai/codex@${config.executorVersion}`, commandPollWaitMs: 1, Sandbox });
    const workspace = createWorkspaceService(sandbox, config), commands = createCommandService(sandbox, workspace, config);
    const git = createGitService(config, { fetchImpl: gitFetch }), deploy = createDeployService(config, { git, fetchImpl: deployFetch });
    const queue = { async send(payload, options) { calls.push({ provider: 'queue', payload: structuredClone(payload), options: structuredClone(options) }); queued.push(structuredClone(payload)); } };
    const coordinator = createDevelopmentCoordinator({ store, queue, agents, sandbox, workspace, commands, git, deploy, config: activeConfig });
    instances.add(client);
    return { store, agents, sandbox, coordinator, workspace, config: activeConfig, configuration: configuration(activeConfig), allowedOrigins: new Set(['https://studio.fixture.test']), uids: new Set([OWNER]), auth: { async verifyIdToken(token, revoked) { assert.equal(token, 'test-operator-token'); assert.equal(revoked, true); return { uid: OWNER, firebase: { sign_in_provider: 'password' } }; } } };
  }
  async function api(input) {
    const handler = createDevelopmentHandler({ services: async () => restart() });
    const result = { headers: {}, setHeader(key, value) { this.headers[key] = value; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await handler({ method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test-operator-token', origin: 'https://studio.fixture.test' }, body: input }, result);
    return result;
  }
  async function step() {
    let job;
    while (queued.length && !job) { const next = queued.shift(); if (next.kind === 'idle') ignoredIdle.push(next); else job = next; }
    assert.ok(job, 'expected a queued durable operation');
    await restart().coordinator.run(job);
    return job;
  }
  async function until(taskId, predicate, max = 80) {
    for (let index = 0; index < max; index++) {
      const task = await restart().store.load(taskId, OWNER);
      const operation = task.operation ? await restart().store.getOperation(taskId, task.operation) : null;
      if (task.state === 'error') assert.fail(`workflow failed: ${JSON.stringify(task.error)}`);
      if (predicate(task, operation)) return { task, operation };
      await step();
    }
    assert.fail('workflow did not reach the expected persistent state');
  }
  async function create() {
    const response = await api({ action: 'create', operationId: randomUUID(), instruction: 'Cambiá el saludo del fixture y verificá el resultado.' });
    assert.equal(response.statusCode, 201);
    return response.body.task;
  }
  return { state, calls, queued, ignoredIdle, instances, restart, api, step, until, create, databaseFixture };
}

async function completedPreviewFixture() {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.publishTurn = true; app.state.finishTurn = true;
  await app.until(created.id, task => !task.operation);
  return { app, id: created.id };
}

const previewLaunches = app => app.calls.filter(call => call.provider === 'vm' && call.args[0] === 'tools/development-preview.mjs');

test('preview launch waits for backend health and restart waits for the old process to exit before relaunching', async () => {
  const { app, id } = await completedPreviewFixture();
  const operationId = randomUUID();
  assert.equal((await app.api({ action: 'preview', taskId: id, operationId, expectedRevision: TREE })).statusCode, 202);
  await app.until(id, (_task, operation) => operation?.phase === 'preview_launch');
  assert.equal(previewLaunches(app).length, 0);
  app.state.previewReady = false;
  await app.step();
  const starting = await app.restart().store.load(id, OWNER);
  assert.equal(starting.preview.status, 'starting');
  assert.equal(starting.preview.revision, TREE);
  assert.equal(new URL(starting.preview.url).searchParams.get('studio_preview'), starting.connection.previewToken);
  await app.step();
  const waiting = await app.restart().store.load(id, OWNER);
  assert.equal(waiting.operation, operationId);
  assert.equal(waiting.preview.status, 'starting');
  assert.equal((await app.api({ action: 'file_read', taskId: id, path: 'src/view.jsx' })).statusCode, 409);
  app.state.previewReady = true;
  const { task: ready } = await app.until(id, task => !task.operation);
  assert.equal(ready.preview.status, 'ready');
  assert.equal(previewLaunches(app).length, 1);

  app.state.deferProcessKill = true;
  const restartId = randomUUID();
  assert.equal((await app.api({ action: 'preview', taskId: id, operationId: restartId, expectedRevision: TREE })).statusCode, 202);
  await app.until(id, (_task, operation) => operation?.phase === 'preview_stop_wait');
  const oldProcess = app.state.processRecords.get(ready.preview.process.commandId);
  assert.equal(oldProcess.terminationRequested, true);
  assert.equal(oldProcess.exitCode, null);
  for (let tick = 0; tick < 2; tick++) await app.step();
  const stopping = await app.restart().store.load(id, OWNER);
  assert.equal(stopping.operation, restartId);
  assert.equal(stopping.preview.status, 'stopping');
  assert.equal(previewLaunches(app).length, 1, 'no overlapping preview server while termination is pending');
  oldProcess.exitCode = 143;
  await app.step();
  assert.equal((await app.restart().store.getOperation(id, restartId)).phase, 'preview_launch');
  assert.equal(previewLaunches(app).length, 1);
  await app.step();
  const relaunched = await app.restart().store.load(id, OWNER);
  assert.notEqual(relaunched.preview.process.commandId, ready.preview.process.commandId);
  assert.notEqual(relaunched.connection.previewToken, ready.connection.previewToken);
  assert.equal(previewLaunches(app).length, 2);
  const { task: complete } = await app.until(id, task => !task.operation);
  assert.equal(complete.preview.status, 'ready');
  assert.equal(complete.revision, TREE);
});

test('terminal preview process failure releases the operation with a sanitized durable error instead of reconnecting forever', async () => {
  const { app, id } = await completedPreviewFixture();
  const operationId = randomUUID();
  assert.equal((await app.api({ action: 'preview', taskId: id, operationId, expectedRevision: TREE })).statusCode, 202);
  const { task: starting } = await app.until(id, (_task, operation) => operation?.phase === 'preview_wait');
  const process = app.state.processRecords.get(starting.preview.process.commandId);
  process.exitCode = 1;
  process.logs = async function* () { yield { stream: 'stderr', data: `Java 21 unavailable ${starting.connection.previewToken} ${config.apiKey}` }; };
  const queuedBefore = app.calls.filter(call => call.provider === 'queue').length;
  await app.step();
  const failed = await app.restart().store.load(id, OWNER), operation = await app.restart().store.getOperation(id, operationId);
  assert.equal(failed.operation, null);
  assert.equal(failed.state, 'error');
  assert.equal(operation.state, 'failed');
  assert.equal(failed.error.code, 'preview_process_failed');
  assert.equal(failed.preview.status, 'error');
  assert.match(failed.error.message, /Java 21 unavailable/u);
  assert.equal(failed.error.message.includes(starting.connection.previewToken), false);
  assert.equal(failed.error.message.includes(config.apiKey), false);
  assert.equal(app.calls.filter(call => call.provider === 'queue').length, queuedBefore, 'terminal startup failure is not a reconnect retry');
  assert.equal((await app.api({ action: 'file_read', taskId: id, path: 'src/view.jsx' })).statusCode, 200);
  assert.equal(failed.revision, TREE);
});

test('idle pause preserves the Git backup and waits for preview export shutdown under the same mutex, including cancellation', async () => {
  for (const cancel of [false, true]) {
    const { app, id } = await completedPreviewFixture();
    assert.equal((await app.api({ action: 'preview', taskId: id, operationId: randomUUID(), expectedRevision: TREE })).statusCode, 202);
    const { task: preview } = await app.until(id, task => !task.operation);
    const process = app.state.processRecords.get(preview.preview.process.commandId);
    app.state.deferProcessKill = true;
    const inactive = await app.restart().store.update(id, OWNER, task => { task.lastActivityAt = new Date(Date.now() - (config.idleSeconds + 5) * 1000).toISOString(); });
    await app.restart().coordinator.idle({ taskId: id, activity: inactive.lastActivityAt });
    const { task: waiting, operation } = await app.until(id, (_task, op) => op?.phase === 'idle_preview_stop_wait');
    assert.equal(waiting.savedRevision, TREE);
    assert.equal(waiting.currentSha, COMMIT);
    assert.equal(waiting.versions.length, 1, 'source is backed up before graceful emulator shutdown');
    assert.equal(waiting.preview.status, 'stopping');
    assert.equal(process.terminationRequested, true);
    assert.equal(process.exitCode, null);
    const launches = previewLaunches(app).length;
    if (cancel) assert.equal((await app.api({ action: 'cancel', taskId: id })).statusCode, 200);
    for (let tick = 0; tick < 2; tick++) await app.step();
    const locked = await app.restart().store.load(id, OWNER);
    assert.equal(locked.operation, operation.id);
    assert.equal(app.calls.some(call => call.provider === 'sandbox' && call.action === 'stop'), false, 'Sandbox cannot pause before emulator export finishes');
    assert.equal((await app.api({ action: 'file_read', taskId: id, path: 'src/view.jsx' })).statusCode, 409);
    app.state.files.set('emulator-data/exported.json', Buffer.from('{"exported":true}'));
    process.exitCode = 143;
    const { task: complete } = await app.until(id, task => !task.operation);
    assert.equal(complete.state, cancel ? 'cancelled' : 'completed');
    assert.equal(complete.versions.length, 1, 'polling does not repeat the Git save');
    assert.equal(complete.sandbox.name, preview.sandbox.name);
    assert.equal(previewLaunches(app).length, launches, 'idle shutdown never restarts the preview');
    assert.equal(app.state.files.get('emulator-data/exported.json').toString(), '{"exported":true}');
    assert.equal(app.calls.filter(call => call.provider === 'sandbox' && call.action === 'stop').length, cancel ? 0 : 1);
    if (!cancel) { assert.equal(complete.sandbox.status, 'stopped'); assert.equal(complete.preview.status, 'stopped'); }
  }
});

for (const phase of ['preview_stop_wait', 'preview_wait', 'preview_launch']) {
  test(`cancel during ${phase} keeps the mutex until the relevant process terminates and never launches another preview`, async () => {
    const { app, id } = await completedPreviewFixture();
    if (phase === 'preview_stop_wait') {
      assert.equal((await app.api({ action: 'preview', taskId: id, operationId: randomUUID(), expectedRevision: TREE })).statusCode, 202);
      await app.until(id, task => !task.operation);
    }
    app.state.deferProcessKill = true;
    const operationId = randomUUID();
    assert.equal((await app.api({ action: 'preview', taskId: id, operationId, expectedRevision: TREE })).statusCode, 202);
    const { task: beforeCancel } = await app.until(id, (_task, operation) => operation?.phase === phase);
    const launchesBeforeCancel = previewLaunches(app).length;
    assert.equal((await app.api({ action: 'cancel', taskId: id })).statusCode, 200);
    if (phase !== 'preview_launch') {
      await app.step(); await app.step();
      const stopping = await app.restart().store.load(id, OWNER);
      assert.equal(stopping.operation, operationId);
      assert.equal(stopping.state, 'stopping');
      assert.equal((await app.api({ action: 'file_read', taskId: id, path: 'src/view.jsx' })).statusCode, 409);
      const process = app.state.processRecords.get(beforeCancel.preview.process.commandId);
      assert.equal(process.terminationRequested, true);
      assert.equal(process.exitCode, null);
      process.exitCode = 143;
    }
    const { task: cancelled } = await app.until(id, task => !task.operation);
    assert.equal(cancelled.state, 'cancelled');
    assert.equal((await app.restart().store.getOperation(id, operationId)).state, 'cancelled');
    assert.equal(previewLaunches(app).length, launchesBeforeCancel);
    assert.equal(cancelled.revision, TREE);
    assert.equal(app.state.files.get('src/view.jsx').toString(), CHANGED_SOURCE);
  });
}

test('API → durable resources → official SDK turn → diff → checks → commit → deployment preserves the verified revision across restarts', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.publishTurn = true; app.state.finishTurn = true;
  const { task: completed } = await app.until(created.id, task => !task.operation);
  assert.equal(completed.state, 'completed');
  assert.equal(completed.checkoutReady, true);
  assert.equal(completed.agent.sessionId, 'sess_workflow');
  assert.equal(completed.revision, TREE);
  assert.equal(completed.messages.filter(message => message.role === 'assistant').length, 1);
  assert.equal(app.state.submissions.size, 1);
  assert.equal(app.calls.filter(call => call.provider === 'sandbox' && call.action === 'create').length, 1);
  assert.equal(app.calls.filter(call => call.provider === 'openai' && call.method === 'POST' && call.path === '/v1/agents/sessions').length, 1);
  const diff = await app.api({ action: 'diff', taskId: created.id });
  assert.equal(diff.statusCode, 200); assert.match(diff.body.diff.text, /Osvaldo/u);
  assert.doesNotMatch(JSON.stringify(diff.body), /opaque=a%2Fb|fixture-openai-backend-only|fixture-executor-environment-only/u);
  const checksId = randomUUID();
  assert.equal((await app.api({ action: 'checks', taskId: created.id, operationId: checksId, expectedRevision: TREE })).statusCode, 202);
  const { task: checked } = await app.until(created.id, task => !task.operation);
  assert.equal(checked.verifiedRevision, TREE);
  assert.deepEqual(checked.checks.filter(check => check.required).map(check => check.state), ['passed', 'passed', 'passed']);
  assert.equal((await app.api({ action: 'commit', taskId: created.id, operationId: randomUUID(), expectedRevision: TREE, message: 'Saludo verificado' })).statusCode, 202);
  const { task: saved } = await app.until(created.id, task => !task.operation);
  assert.equal(saved.currentSha, COMMIT); assert.equal(saved.savedRevision, TREE);
  assert.equal(saved.verifiedRevision, TREE); assert.equal(saved.versions[0].revision, TREE);
  const beforeDeploy = app.calls.filter(call => call.provider === 'vercel').length;
  assert.equal((await app.api({ action: 'deploy_preview', taskId: created.id, operationId: randomUUID(), expectedRevision: TREE, sha: OTHER_SHA })).statusCode, 409);
  assert.equal(app.calls.filter(call => call.provider === 'vercel').length, beforeDeploy);
  assert.equal((await app.api({ action: 'deploy_preview', taskId: created.id, operationId: randomUUID(), expectedRevision: TREE, sha: COMMIT })).statusCode, 202);
  const { task: deployed } = await app.until(created.id, task => !task.operation);
  assert.equal(deployed.deployments[0].state, 'READY');
  assert.equal(deployed.deployments[0].sourceVerified, true);
  assert.equal(deployed.deployments[0].sha, COMMIT);
  assert.equal(deployed.revision, TREE); assert.equal(deployed.verifiedRevision, TREE);
  assert.ok(app.instances.size > 30, 'SDK/provider/coordinator objects were recreated between queue/API steps');
});

test('an idle session before its new root turn exists cannot complete, unlock files or trigger idle pause', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  for (let count = 0; count < 3; count++) await app.step();
  const task = await app.restart().store.load(created.id, OWNER);
  assert.ok(task.operation); assert.notEqual(task.state, 'completed');
  assert.equal(task.agent.status, 'idle');
  assert.equal((await app.api({ action: 'file_read', taskId: task.id, path: 'src/view.jsx' })).statusCode, 409);
  await app.restart().coordinator.idle({ taskId: task.id, activity: task.lastActivityAt });
  assert.equal(app.calls.some(call => call.provider === 'sandbox' && call.action === 'stop'), false);
  assert.equal(app.state.submissions.size, 1);
});

test('cancel in check_wait preserves the task mutex until the wrapper receipt is terminal', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.publishTurn = true; app.state.finishTurn = true;
  await app.until(created.id, task => !task.operation);
  app.state.autoPassCommands = false;
  const operationId = randomUUID();
  assert.equal((await app.api({ action: 'checks', taskId: created.id, operationId, expectedRevision: TREE })).statusCode, 202);
  const waiting = await app.until(created.id, (_task, operation) => operation?.phase === 'check_wait');
  const receiptId = `${operationId}-check-${waiting.operation.checkIndex}`;
  assert.equal(app.state.receipts.get(receiptId).state, 'running');
  assert.equal((await app.api({ action: 'cancel', taskId: created.id })).statusCode, 200);
  await app.step(); await app.step();
  const locked = await app.restart().store.load(created.id, OWNER);
  assert.equal(locked.operation, operationId);
  assert.equal(locked.state, 'stopping');
  assert.equal(app.state.receipts.get(receiptId).cancellationRequested, true);
  assert.equal((await app.api({ action: 'file_write', taskId: created.id, operationId: randomUUID(), expectedRevision: TREE, path: 'src/view.jsx', content: 'other', expectedFileRevision: 'other' })).statusCode, 409);
  Object.assign(app.state.receipts.get(receiptId), { state: 'failed', exitCode: 143 });
  const { task: cancelled } = await app.until(created.id, task => !task.operation);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal((await app.restart().store.getOperation(created.id, operationId)).state, 'cancelled');
});

test('incomplete items survive reconnects and upsert the same final assistant ID without duplicate or lost messages', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.autoItems = false; app.state.publishTurn = true;
  app.state.items = [{ id: 'item_mutable', role: 'assistant', type: 'message', status: 'in_progress', content: [] }];
  await app.step();
  let task = await app.restart().store.load(created.id, OWNER);
  assert.equal(task.itemsCursor, 'item_mutable');
  assert.equal(task.messages.some(message => message.id === 'item_mutable'), false);
  assert.deepEqual(task.connection.itemRecovery.pending.map(item => item.id), ['item_mutable']);
  app.state.items[0].content = [{ type: 'output_text', text: 'Estoy revisando el archivo…' }];
  await app.step();
  task = await app.restart().store.load(created.id, OWNER);
  const partial = task.messages.find(message => message.id === 'item_mutable');
  assert.equal(partial.text, 'Estoy revisando el archivo…');
  await app.step();
  assert.deepEqual((await app.restart().store.load(created.id, OWNER)).messages.find(message => message.id === 'item_mutable'), partial, 'an unchanged snapshot is a no-op for the displayed message');
  app.state.failItemsPoll = true;
  await app.step();
  const disconnected = await app.restart().store.load(created.id, OWNER);
  assert.ok(disconnected.operation);
  assert.equal(disconnected.itemsCursor, 'item_mutable');
  assert.deepEqual(disconnected.messages.find(message => message.id === 'item_mutable'), partial);
  assert.equal((await app.api({ action: 'file_read', taskId: created.id, path: 'src/view.jsx' })).statusCode, 409);
  await app.restart().store.update(created.id, OWNER, value => { value.seenItems = ['item_mutable']; });
  app.state.failItemsPoll = false;
  app.state.items[0] = { ...app.state.items[0], status: 'completed', content: [{ type: 'output_text', text: 'Terminé: el saludo quedó actualizado y verificado.' }] };
  app.state.finishTurn = true;
  const { task: completed } = await app.until(created.id, value => !value.operation);
  const finalMessages = completed.messages.filter(message => message.id === 'item_mutable');
  assert.equal(finalMessages.length, 1);
  assert.equal(finalMessages[0].text, 'Terminé: el saludo quedó actualizado y verificado.');
  assert.equal(finalMessages[0].status, 'completed');
  assert.equal(finalMessages[0].createdAt, partial.createdAt);
  assert.deepEqual(completed.connection.itemRecovery.pending, []);
});

test('a pending item older than the latest100 is reconciled by its durable predecessor while long history keeps its cursor', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.autoItems = false; app.state.publishTurn = true;
  app.state.items = Array.from({ length: 650 }, (_, index) => index === 1
    ? { id: 'item_0001', role: 'assistant', type: 'message', status: 'incomplete', content: [] }
    : { id: `item_${String(index).padStart(4, '0')}`, type: 'command_execution', command: `node task-${index}.mjs`, output: `resultado ${index}`, status: 'completed' });
  await app.step();
  const firstPage = await app.restart().store.load(created.id, OWNER);
  assert.equal(firstPage.itemsCursor, 'item_0499');
  assert.ok(firstPage.operation);
  await app.step();
  const caughtUp = await app.restart().store.load(created.id, OWNER);
  assert.equal(caughtUp.itemsCursor, 'item_0649');
  assert.equal(caughtUp.connection.itemRecovery.pending[0].after, 'item_0000');
  app.state.items[1] = { ...app.state.items[1], status: 'completed', content: [{ type: 'output_text', text: 'Respuesta final recuperada fuera de la ventana reciente.' }] };
  app.state.finishTurn = true;
  const { task: completed } = await app.until(created.id, value => !value.operation);
  assert.equal(completed.itemsCursor, 'item_0649');
  assert.equal(completed.messages.filter(message => message.id === 'item_0001').length, 1);
  assert.equal(completed.messages.find(message => message.id === 'item_0001').text, 'Respuesta final recuperada fuera de la ventana reciente.');
  assert.equal(new Set(completed.messages.map(message => message.id)).size, completed.messages.length);
  assert.ok(app.calls.some(call => call.provider === 'openai' && call.path.endsWith('/items') && call.query.after === 'item_0000' && call.query.limit === '1' && call.query.order === 'asc'));
});

test('a bounded pending refresh pass cannot skip final updates when completed IDs disappear from its queue', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.autoItems = false; app.state.publishTurn = true;
  app.state.items = Array.from({ length: 650 }, (_, index) => index < 35
    ? { id: `pending_${index}`, role: 'assistant', type: 'message', status: 'incomplete', content: [{ type: 'output_text', text: `Borrador ${index}` }] }
    : { id: `finished_${index}`, type: 'command_execution', command: 'node check.mjs', output: 'ok', status: 'completed' });
  await app.step(); await app.step();
  assert.equal((await app.restart().store.load(created.id, OWNER)).connection.itemRecovery.pending.length, 35);
  for (let index = 0; index < 35; index++) app.state.items[index] = { ...app.state.items[index], status: 'completed', content: [{ type: 'output_text', text: `Respuesta final ${index}` }] };
  app.state.finishTurn = true;
  let completed;
  for (let attempt = 0; attempt < 30; attempt++) {
    const task = await app.restart().store.load(created.id, OWNER);
    assert.notEqual(task.state, 'error');
    if (!task.operation) { completed = task; break; }
    const before = app.calls.filter(call => call.provider === 'openai' && call.path.endsWith('/items')).length;
    await app.step();
    const after = app.calls.filter(call => call.provider === 'openai' && call.path.endsWith('/items')).length;
    assert.ok(after - before <= 7, 'history recovery is bounded per durable job');
  }
  assert.ok(completed);
  for (let index = 0; index < 35; index++) {
    const messages = completed.messages.filter(message => message.id === `pending_${index}`);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].text, `Respuesta final ${index}`);
  }
  assert.deepEqual(completed.connection.itemRecovery.pending, []);
});

test('a final truncated item remains honest incomplete output without holding a completed turn forever', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.autoItems = false; app.state.publishTurn = true; app.state.finishTurn = true;
  app.state.items = [{ id: 'item_truncated', role: 'assistant', type: 'message', status: 'incomplete', content: [{ type: 'output_text', text: 'Salida parcial del proveedor.' }] }];
  const { task: completed } = await app.until(created.id, task => !task.operation, 10);
  assert.equal(completed.messages.find(message => message.id === 'item_truncated').status, 'incomplete');
  assert.equal(completed.messages.find(message => message.id === 'item_truncated').text, 'Salida parcial del proveedor.');
});

test('a stale partial API snapshot cannot regress an already completed assistant message', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.autoItems = false; app.state.publishTurn = true;
  const previous = { id: 'item_settled', role: 'assistant', status: 'completed', text: 'Respuesta completa conservada.', createdAt: '2026-11-27T12:00:00Z' };
  await app.restart().store.update(created.id, OWNER, value => { value.messages.push(previous); });
  app.state.items = [{ id: previous.id, role: 'assistant', type: 'message', status: 'in_progress', content: [{ type: 'output_text', text: 'Respuesta' }] }];
  await app.step();
  const task = await app.restart().store.load(created.id, OWNER);
  assert.deepEqual(task.messages.find(message => message.id === previous.id), previous);
  assert.equal(task.messages.filter(message => message.id === previous.id).length, 1);
});

function requiredAction(type, id = 'approval_original') {
  return type === 'function_call'
    ? { type, call_id: id, turn_id: 'turn_new', name: 'ask_user', arguments: { question: '¿Cuál es el dato de prueba?' } }
    : { type, request_id: id, turn_id: 'turn_new', request: { type: 'mcp_tool_call', server_label: 'fixture_docs', name: 'read_docs', arguments: { path: 'README.md' }, message: '¿Autorizás leer la documentación de prueba?' } };
}

for (const type of ['mcp_approval_request', 'function_call']) for (const rootStatus of ['waiting', 'completed']) {
  test(`requires_action ${type} with root ${rootStatus} retains the same operation through explicit SDK acknowledgement and stale snapshots`, async () => {
    const app = workflowFixture(), created = await app.create();
    await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
    const originalOperationId = (await app.restart().store.load(created.id, OWNER)).operation;
    app.state.autoItems = false; app.state.publishTurn = true; app.state.requiresAction = true; app.state.rootStatus = rootStatus;
    const action = requiredAction(type);
    app.state.requiredActions = [action]; app.state.items = [];
    await app.step();
    const awaiting = await app.restart().store.load(created.id, OWNER);
    assert.equal(awaiting.operation, originalOperationId);
    assert.equal(awaiting.state, 'waiting');
    assert.equal(awaiting.pendingInput.actions[0].id, action.request_id ?? action.call_id);
    const publicAwaiting = await app.api({ action: 'load', taskId: created.id });
    assert.equal(publicAwaiting.body.task.activeOperation.id, originalOperationId);
    assert.equal((await app.api({ action: 'file_read', taskId: created.id, path: 'src/view.jsx' })).statusCode, 409);
    assert.equal((await app.api({ action: 'instruct', taskId: created.id, operationId: randomUUID(), expectedRevision: awaiting.revision, instruction: 'Aprobar' })).statusCode, 409, 'approval text alone cannot pick an action');
    assert.equal((await app.api({ action: 'instruct', taskId: created.id, operationId: randomUUID(), actionId: 'different-action', expectedRevision: awaiting.revision, instruction: 'Aprobar' })).statusCode, 409, 'a stale or unrelated action ID cannot be approved');
    assert.equal(app.state.actionResponses.length, 0);
    const responseId = randomUUID(), responseText = type === 'mcp_approval_request' ? 'Aprobar' : 'El dato de prueba es 42.';
    const reply = { action: 'instruct', taskId: created.id, operationId: responseId, actionId: action.request_id ?? action.call_id, expectedRevision: awaiting.revision, instruction: responseText };
    const accepted = await app.api(reply);
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.body.operation.id, originalOperationId);
    assert.equal((await app.api(reply)).statusCode, 202);
    const queued = await app.restart().store.load(created.id, OWNER);
    assert.equal(queued.pendingResponse.actionId, action.request_id ?? action.call_id);
    assert.equal(queued.pendingResponse.id, responseId);
    assert.equal(queued.operation, originalOperationId);
    await app.step();
    assert.equal(app.state.actionResponses.length, 1);
    const sent = app.state.actionResponses[0];
    assert.equal(sent.idempotencyKey, responseId);
    assert.deepEqual(sent.event, type === 'mcp_approval_request'
      ? { type: 'agent.session.input.mcp_approval_request_result', request_id: action.request_id, response: { type: 'mcp_tool_call', decision: 'approve' } }
      : { type: 'agent.session.input.tool_result', call_id: action.call_id, turn_id: action.turn_id, success: true, output: responseText });
    const operation = await app.restart().store.getOperation(created.id, originalOperationId);
    assert.ok(operation.resolvedActionIds.includes(action.request_id ?? action.call_id));
    for (let tick = 0; tick < 3; tick++) {
      await app.step();
      const stale = await app.restart().store.load(created.id, OWNER);
      assert.equal(stale.operation, originalOperationId);
      assert.equal(stale.pendingInput, null);
      assert.equal(stale.messages.filter(message => message.id === responseId).length, 1);
      assert.equal(app.state.actionResponses.length, 1);
    }
    const duplicate = await app.api(reply);
    assert.ok([200, 202, 409].includes(duplicate.statusCode));
    assert.equal(app.state.actionResponses.length, 1);
    app.state.requiresAction = false; app.state.requiredActions = []; app.state.rootStatus = 'in_progress';
    await app.step();
    assert.equal((await app.restart().store.load(created.id, OWNER)).operation, originalOperationId);
    app.state.rootStatus = 'completed'; app.state.finishTurn = true;
    const { task: completed } = await app.until(created.id, value => !value.operation);
    assert.equal(completed.state, 'completed');
    assert.equal(app.state.submissions.size, 1, 'the response continues the active operation instead of starting another instruction turn');
    assert.equal(app.state.actionResponses.length, 1);
  });
}

test('a queued answer stays bound to its action ID when the provider reorders actions or introduces another approval', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.autoItems = false; app.state.publishTurn = true; app.state.requiresAction = true; app.state.rootStatus = 'waiting';
  const original = requiredAction('mcp_approval_request', 'approval_A'), other = requiredAction('mcp_approval_request', 'approval_B');
  app.state.requiredActions = [original];
  await app.step();
  const awaiting = await app.restart().store.load(created.id, OWNER), responseId = randomUUID();
  const reply = { action: 'instruct', taskId: created.id, operationId: responseId, actionId: 'approval_A', expectedRevision: awaiting.revision, instruction: 'Aprobar' };
  assert.equal((await app.api(reply)).statusCode, 202);
  app.state.requiredActions = [other, original];
  await app.step();
  assert.equal(app.state.actionResponses.length, 1);
  assert.equal(app.state.actionResponses[0].event.request_id, 'approval_A');
  await app.step();
  const next = await app.restart().store.load(created.id, OWNER);
  assert.deepEqual(next.pendingInput.actions.map(action => action.id), ['approval_B']);
  assert.equal((await app.api(reply)).statusCode, 202, 'the old UUID is a no-op even while a different approval is visible');
  await app.step();
  assert.equal(app.state.actionResponses.length, 1);
  assert.equal((await app.restart().store.load(created.id, OWNER)).pendingInput.actions[0].id, 'approval_B');
});

test('an answer is never rerouted to a replacement action after its original action disappears', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.autoItems = false; app.state.publishTurn = true; app.state.requiresAction = true; app.state.rootStatus = 'waiting';
  app.state.requiredActions = [requiredAction('mcp_approval_request', 'approval_A')];
  await app.step();
  const awaiting = await app.restart().store.load(created.id, OWNER);
  assert.equal((await app.api({ action: 'instruct', taskId: created.id, operationId: randomUUID(), actionId: 'approval_A', expectedRevision: awaiting.revision, instruction: 'Aprobar' })).statusCode, 202);
  app.state.requiredActions = [requiredAction('mcp_approval_request', 'approval_B')];
  await app.step();
  const changed = await app.restart().store.load(created.id, OWNER);
  assert.equal(changed.pendingResponse, null);
  assert.equal(changed.error.code, 'provider_action_changed');
  assert.equal(changed.operation, awaiting.operation);
  assert.equal(changed.pendingInput.actions[0].id, 'approval_B');
  assert.equal(app.state.actionResponses.length, 0);
});

for (const action of [
  { type: 'environment_connection', environment_id: 'env_workflow' },
  { type: 'computer_use_approval_request', request_id: 'computer_approval', turn_id: 'turn_new', request: { type: 'browser_origin_access', origin: 'https://example.com', reason: 'Test only' } },
]) test(`${action.type} does not accept generic approval text or release the existing operation`, async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.autoItems = false; app.state.publishTurn = true; app.state.requiresAction = true; app.state.rootStatus = 'completed'; app.state.requiredActions = [action];
  await app.step();
  const awaiting = await app.restart().store.load(created.id, OWNER);
  const rejected = await app.api({ action: 'instruct', taskId: created.id, operationId: randomUUID(), actionId: action.request_id ?? action.environment_id, expectedRevision: awaiting.revision, instruction: 'Aprobar' });
  assert.equal(rejected.statusCode, 409);
  assert.equal((await app.restart().store.load(created.id, OWNER)).operation, awaiting.operation);
  assert.equal(app.state.actionResponses.length, 0);
});

test('API reload wakes the same stale durable job after delivery loss and skips fresh, leased or terminal operations', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  const initial = await app.restart().store.load(created.id, OWNER), operationId = initial.operation;
  const operation = await app.restart().store.getOperation(created.id, operationId);
  assert.ok(Number.isFinite(Date.parse(operation.updatedAt)));
  app.queued.length = 0; // queue retention/delivery disappeared, Firestore survived
  const fresh = await app.api({ action: 'load', taskId: created.id });
  assert.equal(fresh.statusCode, 200); assert.equal(app.queued.length, 0);
  const aged = createDevelopmentStore(app.databaseFixture.database, KEY, { now: () => Date.now() - 60_000 });
  await aged.checkpoint(created.id, operationId, (_task, op) => { op.createdAt = new Date(Date.now() - 120_000).toISOString(); op.lease = { token: 'active-worker', until: Date.now() + 60_000 }; }, { release: false });
  await app.api({ action: 'load', taskId: created.id });
  assert.equal(app.queued.length, 0, 'an active worker lease blocks wake even with an old heartbeat');
  await aged.checkpoint(created.id, operationId, (_task, op) => { op.lease = { token: 'expired-worker', until: Date.now() - 1000 }; }, { release: false });
  const before = await app.restart().store.getOperation(created.id, operationId);
  const reloaded = await app.api({ action: 'load', taskId: created.id });
  assert.equal(reloaded.body.task.id, created.id);
  assert.equal(reloaded.body.task.activeOperation.id, operationId);
  assert.equal(app.queued.length, 1, 'one reload makes one direct wake, without recursive API loads');
  const recovered = app.queued[0];
  assert.deepEqual(recovered, { taskId: created.id, operationId, tick: before.tick });
  assert.match(app.calls.filter(call => call.provider === 'queue').at(-1).options.key, /^recover:/u);
  assert.equal((await app.restart().store.getOperation(created.id, operationId)).phase, before.phase);
  app.state.publishTurn = true; app.state.finishTurn = true;
  await app.until(created.id, task => !task.operation);
  assert.equal(app.calls.filter(call => call.provider === 'sandbox' && call.action === 'create').length, 1);
  assert.equal(app.calls.filter(call => call.provider === 'vm' && call.args?.some(arg => typeof arg === 'string' && arg.includes('studio.baseSha'))).length, 1);
  const commits = app.databaseFixture.commits.length, providers = app.calls.length;
  await app.restart().coordinator.run(recovered); // old delivery arrives after completion
  assert.equal(app.databaseFixture.commits.length, commits);
  assert.equal(app.calls.length, providers);
  app.queued.length = 0;
  const completed = await app.api({ action: 'load', taskId: created.id });
  assert.equal(completed.body.task.activeOperation, null);
  assert.equal(app.queued.length, 0);
  assert.equal((await app.restart().store.getOperation(created.id, operationId)).state, 'completed');
});

test('forced cancel wake unlocks a stopped sandbox without resuming it, then a new instruction resumes the same filesystem', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.autoItems = false; app.state.publishTurn = true;
  await app.step();
  const originalOperation = (await app.restart().store.load(created.id, OWNER)).operation;
  const preserved = Buffer.from('export const pendingWork = "Debe conservarse";\n');
  app.state.files.set('src/view.jsx', preserved); app.state.tree = TREE;
  app.state.rootStatus = 'completed'; app.state.sessionStatus = 'idle'; app.state.resource.status = 'stopped'; app.state.connected = false;
  await app.restart().store.update(created.id, OWNER, task => { task.revision = TREE; task.verifiedRevision = TREE; task.preview = { status: 'ready', revision: TREE }; });
  app.queued.length = 0;
  const callsBeforeCancel = app.calls.length;
  const cancelledRequest = await app.api({ action: 'cancel', taskId: created.id });
  assert.equal(cancelledRequest.statusCode, 200);
  assert.equal(app.queued.length, 1, 'cancel forces a wake even with a fresh heartbeat');
  assert.equal(app.queued[0].operationId, originalOperation);
  const { task: cancelled } = await app.until(created.id, task => !task.operation);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.sandbox.status, 'stopped');
  assert.equal(cancelled.revision, null); assert.equal(cancelled.verifiedRevision, null);
  assert.deepEqual(app.state.files.get('src/view.jsx'), preserved);
  const cancelCalls = app.calls.slice(callsBeforeCancel);
  assert.equal(cancelCalls.some(call => call.provider === 'sandbox' && call.resume === true), false);
  assert.equal(cancelCalls.some(call => call.provider === 'vm'), false, 'no inventory or filesystem command wakes a stopped VM during cancellation');
  const nextId = randomUUID();
  assert.equal((await app.api({ action: 'instruct', taskId: created.id, operationId: nextId, expectedRevision: null, instruction: 'Continuá con los archivos que quedaron guardados.' })).statusCode, 202);
  const { task: resumed } = await app.until(created.id, (_task, op) => op?.id === nextId && op.phase === 'turn');
  assert.equal(resumed.sandbox.name, cancelled.sandbox.name);
  assert.equal(resumed.sandbox.status, 'running');
  assert.equal(app.state.vmGeneration, 2);
  assert.deepEqual(app.state.files.get('src/view.jsx'), preserved);
  assert.equal(app.calls.filter(call => call.provider === 'sandbox' && call.action === 'create').length, 1);
  assert.equal(app.calls.filter(call => call.provider === 'vm' && call.args?.some(arg => typeof arg === 'string' && arg.includes('studio.baseSha'))).length, 1, 'resume does not reset the checkout');
  assert.equal(app.calls.filter(call => call.provider === 'openai' && call.method === 'POST' && call.path === '/v1/agents/sessions').length, 1);
});

test('missing test/build commands are required unconfigured checks and cannot preserve an old deployment approval', async () => {
  const app = workflowFixture(), created = await app.create();
  await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
  app.state.publishTurn = true; app.state.finishTurn = true;
  await app.until(created.id, task => !task.operation);
  app.state.files.set('package.json', Buffer.from(JSON.stringify({ scripts: { lint: 'node lint.mjs' } })));
  await app.restart().store.update(created.id, OWNER, task => {
    task.currentSha = COMMIT; task.savedRevision = TREE; task.verifiedRevision = TREE;
    task.versions = [{ sha: COMMIT, revision: TREE }];
    task.checks = [{ id: 'tests', required: true, state: 'passed', revision: TREE }, { id: 'build', required: true, state: 'passed', revision: TREE }];
  });
  assert.equal((await app.api({ action: 'checks', taskId: created.id, operationId: randomUUID(), expectedRevision: TREE })).statusCode, 202);
  let result;
  for (let tick = 0; tick < 20; tick++) { result = await app.restart().store.load(created.id, OWNER); if (!result.operation) break; await app.step(); }
  assert.equal(result.operation, null);
  assert.equal(result.state, 'error'); assert.equal(result.error.code, 'checks_failed');
  assert.equal(result.verifiedRevision, null);
  for (const id of ['tests', 'build']) {
    const check = result.checks.find(check => check.id === id);
    assert.equal(check.required, true); assert.equal(check.state, 'not_configured');
  }
  assert.equal(result.checks.find(check => check.id === 'workspace').required, false);
  const before = app.calls.filter(call => call.provider === 'vercel').length;
  assert.equal((await app.api({ action: 'deploy_preview', taskId: created.id, operationId: randomUUID(), expectedRevision: TREE, sha: COMMIT })).statusCode, 409);
  assert.equal(app.calls.filter(call => call.provider === 'vercel').length, before);
});

test('optional workspace preserves explicit missing configuration and real failure outcomes while mandatory checks stay authoritative', async () => {
  const notConfigured = JSON.stringify({ type: 'test_suites', suite: 'workspace', status: 'not_configured', exitCode: 2, suites: [{ suite: 'workspace', status: 'not_configured', exitCode: 2 }] });
  for (const [exitCode, log, expected] of [[2, notConfigured, 'not_configured'], [1, 'A real workspace assertion failed', 'failed'], [2, 'npm error Missing script: test:workspace', 'failed']]) {
    const { app, id } = await completedPreviewFixture();
    app.state.files.set('package.json', Buffer.from(JSON.stringify({ scripts: { test: 'node tools/test-suites.mjs project', build: 'vite build', 'test:workspace': 'node tools/test-suites.mjs workspace' } })));
    const operationId = randomUUID();
    assert.equal((await app.api({ action: 'checks', taskId: id, operationId, expectedRevision: TREE })).statusCode, 202);
    const { task, operation } = await app.until(id, (task, operation) => operation?.phase === 'check_wait' && task.checks[operation.checkIndex].id === 'workspace');
    const workspaceCheck = task.checks[operation.checkIndex];
    assert.equal(workspaceCheck.required, false);
    assert.match(workspaceCheck.name, /opcional/u);
    assert.equal(workspaceCheck.command, 'npm run test:workspace');
    Object.assign(app.state.receipts.get(`${operationId}-check-${operation.checkIndex}`), { state: 'failed', exitCode, log });
    const { task: completed } = await app.until(id, task => !task.operation);
    const result = completed.checks.find(check => check.id === 'workspace');
    assert.equal(result.state, expected);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.log, log);
    assert.notEqual(result.state, 'passed');
    assert.equal(completed.verifiedRevision, TREE, 'optional workspace does not replace mandatory project/build approval');
    for (const required of ['tests', 'build']) { const check = completed.checks.find(check => check.id === required); assert.equal(check.required, true); assert.equal(check.state, 'passed'); }
  }
});

test('a mandatory project check exiting2 cannot borrow the optional workspace not_configured exception', async () => {
  const { app, id } = await completedPreviewFixture();
  const operationId = randomUUID();
  assert.equal((await app.api({ action: 'checks', taskId: id, operationId, expectedRevision: TREE })).statusCode, 202);
  const { operation } = await app.until(id, (task, operation) => operation?.phase === 'check_wait' && task.checks[operation.checkIndex].id === 'tests');
  Object.assign(app.state.receipts.get(`${operationId}-check-${operation.checkIndex}`), { state: 'failed', exitCode: 2, log: JSON.stringify({ type: 'test_suites', suite: 'workspace', status: 'not_configured', exitCode: 2 }) });
  let task;
  for (let tick = 0; tick < 20; tick++) { task = await app.restart().store.load(id, OWNER); if (!task.operation) break; await app.step(); }
  assert.equal(task.operation, null);
  assert.equal(task.state, 'error');
  assert.equal(task.error.code, 'checks_failed');
  assert.equal(task.verifiedRevision, null);
  assert.equal(task.checks.find(check => check.id === 'tests').state, 'failed');
  assert.equal(task.checks.find(check => check.id === 'build').state, 'passed');
});

test('a changed repository or project blocks API mutations and a queued worker before provider calls without resetting the old checkout', async () => {
  for (const override of [{ repository: 'different-fixture/other-project' }, { projectId: 'different-project' }]) {
    const app = workflowFixture(), created = await app.create();
    await app.until(created.id, (_task, operation) => operation?.phase === 'turn');
    app.state.publishTurn = true; app.state.finishTurn = true;
    await app.until(created.id, task => !task.operation);
    const originalSource = Buffer.from(app.state.files.get('src/view.jsx'));
    app.state.configOverrides = override;
    const before = app.calls.filter(call => !['queue'].includes(call.provider)).length;
    for (const input of [
      { action: 'file_read', path: 'src/view.jsx' },
      { action: 'commit', operationId: randomUUID(), expectedRevision: TREE, message: 'No debe escribirse' },
      { action: 'deploy_preview', operationId: randomUUID(), expectedRevision: TREE, sha: COMMIT },
    ]) {
      const response = await app.api({ taskId: created.id, ...input });
      assert.equal(response.statusCode, 409);
      assert.match(response.body.error, /configuración de proyecto/u);
    }
    assert.equal((await app.api({ action: 'load', taskId: created.id })).statusCode, 200, 'archival task state remains readable');
    assert.equal((await app.api({ action: 'cancel', taskId: created.id })).statusCode, 200, 'cancellation remains requestable');
    assert.equal(app.calls.filter(call => !['queue'].includes(call.provider)).length, before);
    app.state.configOverrides = {};
    const operationId = randomUUID();
    assert.equal((await app.api({ action: 'checks', taskId: created.id, operationId, expectedRevision: TREE })).statusCode, 202);
    app.state.configOverrides = override;
    const queuedBefore = app.calls.filter(call => !['queue'].includes(call.provider)).length;
    await app.step();
    const blocked = await app.restart().store.load(created.id, OWNER);
    assert.equal(blocked.error.code, 'project_scope_changed');
    assert.equal((await app.restart().store.getOperation(created.id, operationId)).id, operationId);
    assert.equal(app.calls.filter(call => !['queue'].includes(call.provider)).length, queuedBefore);
    assert.deepEqual(app.state.files.get('src/view.jsx'), originalSource);
    assert.equal(blocked.checkoutReady, true);
    assert.equal(blocked.repository, config.repository);
    assert.equal(blocked.project, config.projectId);
    assert.equal(app.calls.filter(call => call.provider === 'sandbox' && call.action === 'create').length, 1);
  }
});

test('production service loading without configuration reports missing config and never creates a synthetic provider', async () => {
  const names = ['DEVELOPMENT_ISOLATED_PREVIEW', 'FIREBASE_SERVICE_ACCOUNT_JSON', 'STUDIO_HTTP_OPERATOR_UIDS', 'STUDIO_HTTP_CREDENTIAL_KEY_B64', 'STUDIO_HTTP_ALLOWED_ORIGINS'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  let networkAttempts = 0;
  for (const name of names) delete process.env[name];
  globalThis.fetch = async () => { networkAttempts++; throw Error('No network allowed in unconfigured production path'); };
  try {
    await assert.rejects(loadDevelopmentServices(), { status: 503, code: 'configuration_missing' });
    assert.equal(networkAttempts, 0);
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of names) { if (previous[name] == null) delete process.env[name]; else process.env[name] = previous[name]; }
  }
});

