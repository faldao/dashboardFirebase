import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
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
  queueConfigured: true, workspaceDirectory: WORKSPACE, turnTimeoutMs: 1_200_000, idleSeconds: 300, timeoutMs: 300_000, previewPort: 5173,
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
    publishTurn: false, finishTurn: false, sessionStatus: 'idle', resource: null, commandCounter: 0, processRecords: new Map(), receipts: new Map(),
    autoPassCommands: true, tree: BASE_TREE, checkedOut: false, branchHead: null, deployment: null, failSessionPoll: false,
    files: new Map([
      ['package.json', Buffer.from(JSON.stringify({ scripts: { dev: 'vite', lint: 'node lint.mjs', test: 'node --test', build: 'vite build' } }))],
      ['package-lock.json', Buffer.from('{"lockfileVersion":3}')],
      ['src/view.jsx', Buffer.from('export const greeting = "Hola";\n')],
    ]),
  };
  function currentSession() {
    return { ...state.session, status: state.sessionStatus, required_actions: [] };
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
        state.items = [{ id: 'item_result', role: 'assistant', type: 'message', content: [{ type: 'output_text', text: 'Actualicé el saludo y conservé el resto.' }] }];
      }
    }
  }
  const openaiFetch = async (rawUrl, options) => {
    const url = new URL(rawUrl), body = options.body ? JSON.parse(options.body) : null;
    calls.push({ provider: 'openai', method: options.method, path: url.pathname, body, idempotencyKey: new Headers(options.headers).get('Idempotency-Key') });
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
      } else assert.equal(event.type, 'agent.session.input.cancel');
      return new Response(null, { status: 202 });
    }
    if (url.pathname.endsWith('/turns')) { materializeTurn(); return Response.json(page(state.turns)); }
    if (url.pathname.endsWith('/items')) {
      const after = url.searchParams.get('after');
      return Response.json(page(after ? state.items.slice(state.items.findIndex(item => item.id === after) + 1) : state.items));
    }
    if (url.pathname.endsWith('/sessions/sess_workflow')) {
      if (state.failSessionPoll) return Response.json({ error: { message: 'temporary fixture transport error' } }, { status: 503 });
      materializeTurn(); return Response.json(currentSession());
    }
    throw Error(`Unexpected in-memory OpenAI route: ${url.pathname}`);
  };
  function commandRecord({ exitCode = 0, stdout = '', detached = false } = {}) {
    const id = `cmd_${++state.commandCounter}`;
    const record = { cmdId: id, exitCode: detached ? null : exitCode, startedAt: Date.now(), async *logs() { if (stdout) yield { stream: 'stdout', data: stdout }; }, async kill() { record.exitCode = 143; } };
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
    const programIndex = params.args.indexOf('-e') + 1, program = params.args[programIndex], args = params.args.slice(programIndex + 1);
    if (program.includes('studio.baseSha')) {
      assert.deepEqual(args, [`https://github.com/${config.repository}.git`, BASE, state.resource.branch, WORKSPACE]);
      state.checkedOut = true; return commandRecord({ stdout: '{}' });
    }
    if (program.includes("fs.openSync(prefix+'.json','wx')")) {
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
      if (resume) state.resource.status = 'running';
      return state.resource;
    },
    async create(options) {
      assert.equal(state.resource, null);
      assert.equal(options.env, undefined);
      assert.equal(options.token, config.sandboxToken);
      calls.push({ provider: 'sandbox', action: 'create', name: options.name });
      const relative = p => path.posix.relative(WORKSPACE, p);
      state.resource = { name: options.name, branch: `codex/desarrollo-${options.name.slice(7)}`, status: 'running', persistent: true, timeout: options.timeout, image: options.image,
        currentSession: () => ({ sessionId: 'vm_workflow', runCommand: virtualCommand, getCommand: async id => state.processRecords.get(id), domain: port => `https://preview-${port}.fixture.vercel.run` }),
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
    const store = createDevelopmentStore(databaseFixture.database, KEY);
    const client = new OpenAI({ apiKey: config.apiKey, fetch: openaiFetch, maxRetries: 0, logLevel: 'off' });
    const agents = createOpenAIAgentsProvider({ apiKey: config.apiKey, model: config.model, workspaceDirectory: WORKSPACE, client });
    const sandbox = createVercelSandboxProvider({ token: config.sandboxToken, teamId: config.sandboxTeamId, projectId: config.sandboxProjectId, executorApiKey: config.executorApiKey, mainApiKey: config.apiKey, workspaceDirectory: WORKSPACE, repository: config.repository, executorPackage: `@openai/codex@${config.executorVersion}`, Sandbox });
    const workspace = createWorkspaceService(sandbox, config), commands = createCommandService(sandbox, workspace, config);
    const git = createGitService(config, { fetchImpl: gitFetch }), deploy = createDeployService(config, { git, fetchImpl: deployFetch });
    const queue = { async send(payload) { queued.push(structuredClone(payload)); } };
    const coordinator = createDevelopmentCoordinator({ store, queue, agents, sandbox, workspace, commands, git, deploy, config });
    instances.add(client);
    return { store, agents, sandbox, coordinator, workspace, config, configuration: configuration(config), allowedOrigins: new Set(['https://studio.fixture.test']), uids: new Set([OWNER]), auth: { async verifyIdToken(token, revoked) { assert.equal(token, 'test-operator-token'); assert.equal(revoked, true); return { uid: OWNER, firebase: { sign_in_provider: 'password' } }; } } };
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
