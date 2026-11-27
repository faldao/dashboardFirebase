import assert from 'node:assert/strict';
import test from 'node:test';
import OpenAI from 'openai';
import vm from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import { createDevelopmentProvidersFromEnvironment, createOpenAIAgentsProvider, createVercelSandboxProvider, DevelopmentProviderError, isRootTerminalEvent } from '../lib/development/providers/index.mjs';

const remote = 'wss://codex-cloud-environments.chatgpt.com/executor?binding=a%2Fb&signature=x%3D%3D';
const session = () => ({ id: 'sess_test', object: 'agent.session', status: 'idle', environment: { id: 'env_test', type: 'self_hosted', workspace_directory: '/vercel/sandbox', remote_url: remote } });

test('unconfigured providers report variable names and never initialize an SDK', async () => {
  const providers = createDevelopmentProvidersFromEnvironment({});
  for (const provider of Object.values(providers)) {
    assert.equal(provider.status().label, 'Sin configurar');
    assert.equal(provider.status().configured, false);
  }
  await assert.rejects(providers.agents.retrieveSession('sess_test'), { code: 'MISSING_PROVIDER_CONFIGURATION' });
  await assert.rejects(providers.sandbox.attach('test'), { code: 'MISSING_PROVIDER_CONFIGURATION' });
});

test('real official OpenAI SDK serializes Agents self-hosted creation, message, pagination and cancellation', async () => {
  const calls = [];
  const client = new OpenAI({ apiKey: 'main-key-not-for-sandbox', maxRetries: 0, fetch: async (url, options) => {
    calls.push({ url: String(url), method: options.method, headers: new Headers(options.headers), body: options.body && JSON.parse(options.body) });
    if (String(url).endsWith('/events')) return new Response(null, { status: 202 });
    if (String(url).includes('/items?')) return Response.json({ object: 'list', data: [{ id: 'item_1' }], has_more: true, first_id: 'item_1', last_id: 'item_1' });
    return Response.json(session());
  } });
  const provider = createOpenAIAgentsProvider({ client, model: 'explicit-model' });
  const created = await provider.createSession({ instructions: 'Test instructions', spendLimitCents: 100 });
  assert.equal(created.environment.remote_url, remote);
  assert.deepEqual(calls[0].body.environment, { type: 'self_hosted', workspace_directory: '/vercel/sandbox' });
  assert.deepEqual(calls[0].body.spend_control, { limit: 100 });
  assert.equal(calls[0].body.review, 'none');
  assert.equal(calls[0].headers.get('OpenAI-Beta'), 'agents=v1');
  assert.equal(calls[0].url, 'https://api.openai.com/v1/agents/sessions');
  assert.equal((await provider.retrieveEnvironment('sess_test')).remote_url, remote);
  await provider.sendInput('sess_test', 'Inspect the task', { idempotencyKey: 'submission-1' });
  assert.equal(calls[2].headers.get('Idempotency-Key'), 'submission-1');
  assert.deepEqual(calls[2].body, { events: [{ type: 'agent.session.input.message', input: [{ role: 'user', content: [{ type: 'input_text', text: 'Inspect the task' }] }] }] });
  const page = await provider.listItems('sess_test', { after: 'item_0', limit: 2 });
  assert.match(calls[3].url, /after=item_0/u);
  assert.equal(page.has_more, true);
  await provider.cancelSession('sess_test');
  assert.deepEqual(calls[4].body, { events: [{ type: 'agent.session.input.cancel' }] });
  assert.equal(calls.length, 5);
});

test('SDK permission failure is safe, explicit and never falls back or retries', async () => {
  let calls = 0;
  const client = new OpenAI({ apiKey: 'do-not-expose-key', fetch: async () => {
    calls++;
    return Response.json({ error: { message: 'do-not-expose-key request unavailable', type: 'permission_error' } }, { status: 403 });
  } });
  const provider = createOpenAIAgentsProvider({ client, model: 'explicit-model' });
  await assert.rejects(provider.createSession(), error => {
    assert.ok(error instanceof DevelopmentProviderError);
    assert.equal(error.code, 'PROVIDER_ACCESS_DENIED');
    assert.equal(error.status, 403);
    assert.equal(error.retryable, false);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(JSON.stringify(error), /do-not-expose-key/u);
    return true;
  });
  assert.equal(calls, 1);
});

test('environment readiness and eventual task lookup use official SDK endpoints, never infer connected from a process', async () => {
  const calls = [];
  const client = new OpenAI({ apiKey: 'fake', fetch: async (url, options) => {
    calls.push(String(url));
    if (String(url).includes('/environments/')) return Response.json({ id: 'env_test', type: 'self_hosted', status: 'connected', files: [], plugins: [], skills: [] });
    return Response.json({ object: 'list', data: [{ ...session(), metadata: { development_task_id: 'task_1', development_owner_id: 'owner_1' } }], has_more: false, first_id: 'sess_test', last_id: 'sess_test' });
  } });
  const provider = createOpenAIAgentsProvider({ client, model: 'model' });
  assert.deepEqual(await provider.environmentStatus('env_test'), { id: 'env_test', type: 'self_hosted', status: 'connected', connected: true });
  const lookup = await provider.findSessionByTask('task_1', { ownerId: 'owner_1' });
  assert.equal(lookup.session.id, 'sess_test');
  assert.equal(lookup.absenceIsConclusive, false);
  assert.match(calls[0], /\/agents\/environments\/env_test$/u);
  const query = new URL(calls[1]).searchParams;
  assert.equal(query.get('metadata[development_task_id]'), 'task_1');
  assert.equal(query.get('metadata[development_owner_id]'), 'owner_1');
});

test('stored turn lookup binds the session and exposes terminal state without fabricating idle completion', async () => {
  const calls = [];
  const turn = { id: 'turn_1', session_id: 'sess_test', subagent_id: null, status: 'completed' };
  const client = new OpenAI({ apiKey: 'fake', fetch: async url => {
    calls.push(String(url));
    return String(url).includes('?') ? Response.json({ object: 'list', data: [turn], has_more: false, first_id: 'turn_1', last_id: 'turn_1' }) : Response.json(turn);
  } });
  const provider = createOpenAIAgentsProvider({ client, model: 'model' });
  assert.equal((await provider.listTurns('sess_test', { order: 'desc', limit: 2 })).data[0].status, 'completed');
  assert.deepEqual(await provider.retrieveTurn('sess_test', 'turn_1'), turn);
  assert.match(calls[0], /\/sessions\/sess_test\/turns\?/u);
  assert.match(calls[1], /\/sessions\/sess_test\/turns\/turn_1$/u);
});

test('stream opens first, does not complete on idle/subagent, and closes after root terminal', async () => {
  const order = [];
  let aborted = 0;
  const events = [
    { type: 'agent.session.idle' },
    { type: 'agent.session.turn.completed', turn: { subagent_id: 'sub_1' } },
    { type: 'agent.session.turn.completed', turn: { subagent_id: null } },
  ];
  const fakeStream = { controller: { abort() { aborted++; } }, async *[Symbol.asyncIterator]() { yield* events; } };
  const client = { beta: { agents: { sessions: { create() {}, retrieve() {}, items: { list() {} }, events: {
    async stream() { order.push('subscribe'); return fakeStream; },
    async create() { order.push('submit'); },
  } } } } };
  const provider = createOpenAIAgentsProvider({ client, model: 'explicit-model' });
  const received = [];
  const terminal = await provider.streamTurn('sess_test', 'Run', { onEvent: async event => { received.push(event); } });
  assert.deepEqual(order, ['subscribe', 'submit']);
  assert.equal(received.length, 3);
  assert.equal(terminal.turn.subagent_id, null);
  assert.equal(aborted, 1);
  assert.equal(isRootTerminalEvent(events[0]), false);
  assert.equal(isRootTerminalEvent(events[1]), false);
});

test('stream uncertainty does not resubmit input and still closes connection', async () => {
  let submissions = 0;
  let aborted = 0;
  const client = { beta: { agents: { sessions: { create() {}, retrieve() {}, items: { list() {} }, events: {
    async stream() { return { controller: { abort() { aborted++; } }, async *[Symbol.asyncIterator]() { yield { type: 'agent.session.idle' }; } }; },
    async create() { submissions++; },
  } } } } };
  await assert.rejects(createOpenAIAgentsProvider({ client, model: 'model' }).streamTurn('sess_test', 'Run', { onEvent() {} }), { code: 'AGENTS_STREAM_ENDED_WITHOUT_TERMINAL' });
  assert.equal(submissions, 1);
  assert.equal(aborted, 1);
});

test('oversize input, unsafe IDs and invalid spend limits fail before transport', async () => {
  let calls = 0;
  const client = { beta: { agents: { sessions: { create() { calls++; }, retrieve() { calls++; }, items: { list() {} }, events: { create() { calls++; }, stream() {} } } } } };
  const provider = createOpenAIAgentsProvider({ client, model: 'model' });
  await assert.rejects(provider.sendInput('sess_test', 'x'.repeat(3_900_001)), { code: 'AGENTS_INPUT_TOO_LARGE' });
  await assert.rejects(provider.createSession({ spendLimitCents: -1 }), { status: 400 });
  assert.throws(() => provider.retrieveSession('../other'), { status: 400 });
  assert.equal(calls, 0);
});

function sandboxFixture(overrides = {}) {
  const calls = [];
  const files = new Map([['/vercel/sandbox/a.txt', 'hello']]);
  let currentId = 'vm_1';
  let vmStatus = 'running';
  const processes = new Map();
  function command(params) {
    const id = `cmd_${processes.size + 1}`;
    const result = { cmdId: id, exitCode: params.detached ? null : 0, startedAt: 1,
      async wait({ signal } = {}) { calls.push(['wait', id]); if (result.exitCode === null) await delay(60_000, undefined, { signal }); return result; },
      async *logs() { calls.push(['logs', id]); yield { stream: 'stdout', data: 'ok' }; }, async kill() { calls.push(['kill', id]); } };
    processes.set(id, result);
    return result;
  }
  const vm = { sessionId: currentId,
    async runCommand(params) { calls.push(['run', params]); return command(params); },
    async getCommand(id) { calls.push(['getCommand', id]); return processes.get(id); },
    domain(port) { return `https://exact-${port}.sandbox.vercel.run`; },
  };
  const sandbox = {
    name: 'task_test', persistent: true, timeout: 300_000, image: 'vercel/sandbox/node:24',
    get status() { return vmStatus; },
    currentSession() { return { ...vm, sessionId: currentId }; },
    fs: {
      async mkdir(p) { calls.push(['mkdir', p]); },
      async realpath(p) { calls.push(['realpath', p]); return p; },
      async stat(p) { return { size: Buffer.byteLength(files.get(p) ?? ''), isFile: () => true }; },
      async readFile(p) { return files.get(p); },
      async writeFile(p, content) { calls.push(['write', p]); files.set(p, content); },
      async readdir() { return [{ name: 'a.txt', isDirectory: () => false, isSymbolicLink: () => false }, { name: '.env', isDirectory: () => false, isSymbolicLink: () => false }]; },
    },
    async stop() { calls.push(['stop']); vmStatus = 'stopped'; return { snapshot: { id: 'snap_stop' } }; },
    async snapshot(params) { calls.push(['snapshot', params]); vmStatus = 'stopped'; return { snapshotId: 'snap_manual', expiresAt: new Date('2026-12-27') }; },
    ...overrides,
  };
  const Sandbox = {
    async create(params) { calls.push(['create', params]); return sandbox; },
    async get(params) { calls.push(['get', params]); if (params.resume) { currentId = 'vm_2'; vmStatus = 'running'; } return sandbox; },
  };
  const config = { token: 'dedicated-sandbox-token', teamId: 'team_dev', projectId: 'prj_dev', executorApiKey: 'environment-only-key', mainApiKey: 'main-only-key', Sandbox, commandPollWaitMs: 1 };
  return { calls, files, processes, sandbox, config, provider: createVercelSandboxProvider(config), setStatus(status) { vmStatus = status; } };
}

test('Sandbox create uses dedicated scope and real workspace without any API/Git credential in VM', async () => {
  const { calls, provider } = sandboxFixture();
  const created = await provider.create({ name: 'task_test' });
  assert.equal(created.workspaceDirectory, '/vercel/sandbox');
  const [, params] = calls[0];
  assert.equal(params.token, 'dedicated-sandbox-token');
  assert.equal(params.projectId, 'prj_dev');
  assert.equal(params.teamId, 'team_dev');
  assert.equal(params.persistent, true);
  assert.equal(params.env, undefined);
  assert.equal(params.source, undefined);
  assert.ok(calls.some(([type, p]) => type === 'mkdir' && p === '/vercel/sandbox'));
});

test('executor connection URL is unchanged and environment key is per-process env only', async () => {
  const { calls, provider } = sandboxFixture();
  const process = await provider.startExecutor('task_test', session());
  assert.equal(process.running, true);
  const params = calls.find(([type]) => type === 'run')[1];
  assert.deepEqual(params.args, ['exec-server', '--remote', remote, '--environment-id', 'env_test']);
  assert.deepEqual(params.env, { CODEX_API_KEY: 'environment-only-key' });
  assert.equal(params.cwd, session().environment.workspace_directory);
  assert.equal(params.detached, true);
  assert.equal(params.cmd, 'codex');
  assert.doesNotMatch(JSON.stringify(params.args), /environment-only-key|main-only-key|dedicated-sandbox-token/u);
  assert.doesNotMatch(JSON.stringify(process), /key|remote_url/u);
});

test('executor rejects same main key, wrong workspace and missing environment key', async () => {
  assert.throws(() => createVercelSandboxProvider({ executorApiKey: 'same', mainApiKey: 'same' }), { code: 'EXECUTOR_KEY_MUST_BE_SEPARATE' });
  const fixture = sandboxFixture();
  await assert.rejects(fixture.provider.startExecutor('task_test', { ...session(), environment: { ...session().environment, workspace_directory: '/other' } }), { code: 'AGENTS_WORKSPACE_MISMATCH' });
  const missing = createVercelSandboxProvider({ ...fixture.config, executorApiKey: undefined });
  assert.equal(missing.status().executorConfigured, false);
  await assert.rejects(missing.startExecutor('task_test', session()));
  assert.equal(fixture.calls.length, 0);
});

test('attach never resumes; pause and snapshot stop filesystem state; resume does not claim old processes live', async () => {
  const { calls, provider } = sandboxFixture();
  await provider.attach('task_test');
  assert.equal(calls.at(-1)[1].resume, false);
  assert.deepEqual(await provider.pause('task_test'), { name: 'task_test', status: 'stopped', snapshotId: 'snap_stop', processesMustRestart: true });
  const resumed = await provider.resume('task_test');
  assert.equal(resumed.sessionId, 'vm_2');
  assert.equal(resumed.processesMustRestart, true);
  const snapshot = await provider.snapshot('task_test');
  assert.equal(snapshot.status, 'stopped');
  assert.equal(snapshot.snapshotId, 'snap_manual');
  const getCount = calls.filter(([type]) => type === 'get').length;
  await assert.rejects(provider.runCommand('task_test', { command: 'npm', args: ['test'] }), { code: 'SANDBOX_NOT_RUNNING' });
  assert.equal(calls.filter(([type]) => type === 'get').length, getCount + 1);
  assert.equal(calls.at(-1)[1].resume, false);
});

test('detached command IDs are VM-bound; output never waits for a live server', async () => {
  const { provider, calls } = sandboxFixture();
  const started = await provider.runCommand('task_test', { command: 'npm', args: ['install'], detached: true });
  assert.equal(started.running, true);
  const health = await provider.retrieveCommand('task_test', { ...started, includeOutput: true });
  assert.equal(health.running, true);
  assert.equal(health.stdout, undefined);
  assert.equal(calls.filter(([type]) => type === 'wait').length, 1);
  assert.equal(calls.some(([type]) => type === 'kill' || type === 'logs'), false);
  await provider.resume('task_test');
  await assert.rejects(provider.retrieveCommand('task_test', started), { code: 'SANDBOX_PROCESS_SESSION_CHANGED' });
});

test('bounded command polling recognizes wait completion despite stale null metadata and reads only terminal output', async () => {
  const { provider, processes, calls } = sandboxFixture();
  const started = await provider.runCommand('task_test', { command: 'npm', args: ['ci'], detached: true });
  const command = processes.get(started.commandId);
  command.wait = async ({ signal }) => {
    assert.equal(signal.aborted, false);
    return { ...command, exitCode: 0, durationMs: 123 };
  };
  const completed = await provider.retrieveCommand('task_test', { ...started, includeOutput: true });
  assert.equal(command.exitCode, null);
  assert.equal(completed.exitCode, 0);
  assert.equal(completed.running, false);
  assert.equal(completed.durationMs, 123);
  assert.equal(completed.stdout, 'ok');
  assert.equal(calls.filter(([type]) => type === 'logs').length, 1);
  assert.equal(calls.some(([type]) => type === 'kill'), false);
  command.exitCode = 7;
  command.wait = async () => { throw Error('Terminal metadata must not wait again'); };
  const failed = await provider.retrieveCommand('task_test', started);
  assert.equal(failed.exitCode, 7);
  assert.equal(failed.running, false);
});

test('command poll timeout leaves process running while caller cancellation and other SDK errors propagate', async () => {
  const fixture = sandboxFixture();
  const provider = createVercelSandboxProvider({ ...fixture.config, commandPollWaitMs: 100 });
  const started = await provider.runCommand('task_test', { command: 'npm', args: ['ci'], detached: true });
  const controller = new AbortController();
  const pending = provider.retrieveCommand('task_test', { ...started, signal: controller.signal });
  setTimeout(() => controller.abort(), 1);
  await assert.rejects(pending, { code: 'PROVIDER_REQUEST_ABORTED' });
  fixture.processes.get(started.commandId).wait = async () => { throw Object.assign(new Error('SDK failure'), { status: 503 }); };
  await assert.rejects(provider.retrieveCommand('task_test', started), { code: 'PROVIDER_REQUEST_FAILED', status: 503 });
  assert.equal(fixture.processes.get(started.commandId).exitCode, null);
  assert.equal(fixture.calls.some(([type]) => type === 'kill' || type === 'logs'), false);
  for (const commandPollWaitMs of [0, 5001, 1.5]) assert.throws(() => createVercelSandboxProvider({ ...fixture.config, commandPollWaitMs }), { status: 400 });
});

test('preview URL is the exact SDK domain and readiness verifies the real backend and demo emulators', async () => {
  const { provider, calls } = sandboxFixture();
  const preview = await provider.startDevServer('task_test');
  assert.equal(preview.url, 'https://exact-5173.sandbox.vercel.run');
  assert.equal(preview.ready, false);
  assert.deepEqual(await provider.devServerHealth('task_test'), { ready: true, port: 5173 });
  const probe = calls.filter(([type]) => type === 'run').at(-1)[1].args[1];
  for (const [status, payload, expected] of [
    [200, { ready: true, backend: true, emulators: true, project: 'demo-agent-studio' }, 0],
    [200, { ready: true, backend: false, emulators: true, project: 'demo-agent-studio' }, 1],
    [200, { ready: true, backend: true, emulators: true, project: 'production' }, 1],
    [404, {}, 1],
  ]) {
    let exitCode;
    await vm.runInNewContext(probe, { fetch: async url => { assert.equal(url, 'http://127.0.0.1:5173/__studio_health'); return { status, async json() { return payload; } }; }, AbortSignal, process: { argv: ['node', '5173'], exit(code) { exitCode = code; } } });
    assert.equal(exitCode, expected);
  }
  await assert.rejects(provider.startDevServer('task_test', { port: 3000 }), { code: 'SANDBOX_PORT_NOT_EXPOSED' });
});

test('files use bounded workspace paths and actual symlink containment', async () => {
  const { provider, files, sandbox } = sandboxFixture();
  assert.deepEqual(await provider.readFile('task_test', 'a.txt'), { path: 'a.txt', content: 'hello' });
  await provider.writeFiles('task_test', [{ path: 'src/new.js', content: 'export default 1;' }]);
  assert.equal(files.get('/vercel/sandbox/src/new.js'), 'export default 1;');
  assert.equal((await provider.listFiles('task_test')).length, 1);
  await assert.rejects(provider.readFile('task_test', '../other'), { code: 'PATH_OUTSIDE_WORKSPACE' });
  await assert.rejects(provider.readFile('task_test', '/etc/passwd'), { code: 'PATH_OUTSIDE_WORKSPACE' });
  await assert.rejects(provider.readFile('task_test', '.env'), { code: 'SENSITIVE_WORKSPACE_PATH' });
  sandbox.fs.realpath = async p => p.endsWith('/escape') ? '/etc' : p;
  await assert.rejects(provider.writeFiles('task_test', [{ path: 'escape', content: 'bad' }]), { code: 'PATH_OUTSIDE_WORKSPACE' });
  sandbox.fs.realpath = async p => p.endsWith('/link.txt') ? '/vercel/sandbox/.env' : p;
  await assert.rejects(provider.readFile('task_test', 'link.txt'), { code: 'SENSITIVE_WORKSPACE_PATH' });
});

test('internal symlink aliases to reserved files are rejected for reads and writes while normal paths and .env.example remain usable', async () => {
  const blocked = sandboxFixture();
  blocked.sandbox.fs.realpath = async p => {
    if (p === '/vercel/sandbox/source.js') return '/vercel/sandbox/.env';
    if (p === '/vercel/sandbox/settings.js') return '/vercel/sandbox/.git/config';
    if (p === '/vercel/sandbox/metadata/new.js') throw Object.assign(new Error('Absent test file'), { code: 'ENOENT' });
    if (p === '/vercel/sandbox/metadata') return '/vercel/sandbox/.git';
    return p;
  };
  for (const filePath of ['source.js', 'settings.js']) {
    await assert.rejects(blocked.provider.readFile('task_test', filePath), { code: 'SENSITIVE_WORKSPACE_PATH' });
    await assert.rejects(blocked.provider.writeFiles('task_test', [{ path: filePath, content: 'blocked' }]), { code: 'SENSITIVE_WORKSPACE_PATH' });
  }
  await assert.rejects(blocked.provider.writeFiles('task_test', [{ path: 'metadata/new.js', content: 'blocked' }]), { code: 'SENSITIVE_WORKSPACE_PATH' });
  assert.equal(blocked.calls.some(([type]) => type === 'write' || type === 'mkdir'), false);
  const normal = sandboxFixture();
  await normal.provider.writeFiles('task_test', [{ path: 'src/normal.js', content: 'export default true;' }, { path: '.env.example', content: 'EXAMPLE_VALUE=public-placeholder' }]);
  assert.equal((await normal.provider.readFile('task_test', 'src/normal.js')).content, 'export default true;');
  assert.equal((await normal.provider.readFile('task_test', '.env.example')).content, 'EXAMPLE_VALUE=public-placeholder');
  assert.equal((await normal.provider.runCommand('task_test', { command: 'node', args: ['--version'] })).exitCode, 0, 'normal workspace root remains an allowed cwd');
});

test('binary export reads real bytes directly without command-log truncation and rejects keys', async () => {
  const { provider, files } = sandboxFixture();
  const bytes = Buffer.alloc(400_000);
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 256;
  files.set('/vercel/sandbox/asset.bin', bytes);
  const result = await provider.readFile('task_test', 'asset.bin', { encoding: 'base64' });
  assert.equal(result.encoding, 'base64');
  assert.equal(result.bytes, bytes.length);
  assert.deepEqual(Buffer.from(result.content, 'base64'), bytes);
  files.set('/vercel/sandbox/leak.bin', Buffer.from('environment-only-key'));
  await assert.rejects(provider.readFile('task_test', 'leak.bin', { encoding: 'base64' }), { code: 'SECRET_FILE_CONTENT_NOT_ALLOWED' });
});

test('commands never interpolate a shell or accept credentials; Git is explicit and branch-scoped', async () => {
  const { provider, calls } = sandboxFixture();
  await provider.runCommand('task_test', { command: 'npm', args: ['run', 'test; whoami'], detached: true });
  assert.deepEqual(calls.find(([type]) => type === 'run')[1].args, ['run', 'test; whoami']);
  await assert.rejects(provider.runCommand('task_test', { command: 'bash', args: ['-c', 'curl bad'] }), { code: 'INVALID_SANDBOX_COMMAND' });
  await assert.rejects(provider.runCommand('task_test', { command: 'node', args: ['-v'], env: { OPENAI_API_KEY: 'private' } }), { code: 'SECRET_ENVIRONMENT_NOT_ALLOWED' });
  await assert.rejects(provider.runCommand('task_test', { command: 'node', args: ['environment-only-key'] }), { code: 'SECRET_ARGUMENT_NOT_ALLOWED' });
  await assert.rejects(provider.git('task_test', 'push'), { code: 'UNSUPPORTED_GIT_ACTION' });
  await assert.rejects(provider.git('task_test', 'branch', { branch: 'main' }), { code: 'INVALID_DEVELOPMENT_BRANCH' });
  await provider.git('task_test', 'branch', { branch: 'codex/task-123' });
  const git = calls.filter(([type]) => type === 'run').at(-1)[1];
  assert.deepEqual(git.args, ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'core.askPass=/bin/false', 'switch', '--create', 'codex/task-123']);
  assert.equal(git.env.GIT_TERMINAL_PROMPT, '0');
});

test('preview capability is short-lived, env-only and cannot override permanent credentials', async () => {
  const { provider, calls } = sandboxFixture();
  const accessToken = 'n'.repeat(43);
  const expiresAt = Date.now() + 10 * 60_000;
  const result = await provider.startDevServer('task_test', { command: 'node', args: ['tools/development-preview.mjs'], env: { DEVELOPMENT_ISOLATED_PREVIEW: '1', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }, accessToken, expiresAt, allowedFrameOrigin: 'https://studio.example.com' });
  const params = calls.find(([type]) => type === 'run')[1];
  assert.equal(params.env.STUDIO_PREVIEW_ACCESS_TOKEN, accessToken);
  assert.equal(params.env.STUDIO_PREVIEW_EXPIRES_AT, String(expiresAt));
  assert.equal(params.env.STUDIO_PREVIEW_ALLOWED_FRAME_ORIGIN, 'https://studio.example.com');
  assert.equal(params.env.STUDIO_PREVIEW_HOST, new URL(result.url).hostname);
  assert.equal(params.env.DEVELOPMENT_ISOLATED_PREVIEW, '1');
  assert.doesNotMatch(JSON.stringify(params.args), new RegExp(accessToken));
  assert.doesNotMatch(JSON.stringify(result), new RegExp(accessToken));
  await assert.rejects(provider.startDevServer('task_test', { accessToken, expiresAt: Date.now() + 31 * 60_000, allowedFrameOrigin: 'https://studio.example.com' }), { status: 400 });
  await assert.rejects(provider.startDevServer('task_test', { accessToken, expiresAt, allowedFrameOrigin: 'https://studio.example.com/path' }), { code: 'INVALID_PREVIEW_FRAME_ORIGIN' });
});

test('public repository checkout is pinned, credential-free, detached and reconciles an existing task branch', async () => {
  const fixture = sandboxFixture();
  const baseSha = 'a'.repeat(40);
  await fixture.provider.checkoutPublicRepository('task_test', { repository: 'faldao/dashboardFirebase', baseSha, branch: 'codex/task-1' });
  const params = fixture.calls.find(([type]) => type === 'run')[1];
  assert.equal(params.cmd, 'node');
  assert.equal(params.detached, true);
  assert.deepEqual(params.args.slice(2), ['https://github.com/faldao/dashboardFirebase.git', baseSha, 'codex/task-1', '/vercel/sandbox']);
  const gitCalls = [];
  const state = { exists: false, base: '', branch: '', head: '' };
  function execute() {
    let result;
    const sandbox = {
      require(name) {
        if (name === 'node:fs') return { existsSync: () => state.exists, readdirSync: () => [] };
        assert.equal(name, 'node:child_process');
        return { spawnSync(cmd, args, options) {
          assert.equal(cmd, 'git');
          assert.equal(options.env.GIT_TERMINAL_PROMPT, '0');
          assert.equal(options.cwd, '/vercel/sandbox');
          const actual = [...args].slice(6);
          gitCalls.push(actual);
          const op = actual[0];
          if (op === 'init') state.exists = true;
          if (op === 'config' && actual[2] === 'studio.baseSha' && actual[3]) state.base = actual[3];
          if (op === 'checkout') state.head = baseSha;
          if (op === 'switch') state.branch = actual[2];
          let stdout = '';
          if (op === 'remote' && actual[1] === 'get-url') stdout = 'https://github.com/faldao/dashboardFirebase.git';
          if (op === 'config' && actual.length === 3) stdout = state.base;
          if (op === 'cat-file') stdout = 'commit';
          if (op === 'symbolic-ref') stdout = state.branch;
          if (op === 'rev-parse') stdout = state.head;
          return { status: op === 'rev-parse' && !state.head ? 1 : 0, stdout };
        } };
      },
      process: { env: {}, argv: ['node', ...params.args.slice(2)], stdout: { write(value) { result = JSON.parse(value); } }, exit() { throw new Error('finished'); } },
    };
    try { vm.runInNewContext(params.args[1], sandbox); } catch (error) { if (error.message !== 'finished') throw error; }
    return result;
  }
  assert.equal(execute().reconciled, false);
  const callsAfterFirst = gitCalls.length;
  state.head = 'b'.repeat(40); // existing user commit is retained on a retry
  assert.equal(execute().reconciled, true);
  assert.equal(state.head, 'b'.repeat(40));
  assert.equal(gitCalls.slice(callsAfterFirst).some(args => ['checkout', 'switch', 'reset', 'clean', 'fetch'].includes(args[0])), false);
  await assert.rejects(fixture.provider.checkoutPublicRepository('task_test', { repository: 'https://github.com/other/repo.git', baseSha, branch: 'codex/task-1' }), { code: 'REPOSITORY_SCOPE_MISMATCH' });
});

test('command results redact all known provider keys and SDK errors expose no response details', async () => {
  const fixture = sandboxFixture();
  fixture.sandbox.currentSession = () => ({ sessionId: 'vm_1', async runCommand() {
    return { cmdId: 'cmd_1', exitCode: 1, async *logs() { yield { stream: 'stdout', data: 'main-only-key environment-only-key dedicated-sandbox-token' }; yield { stream: 'stderr', data: 'environment-only-key' }; } };
  } });
  const result = await fixture.provider.runCommand('task_test', { command: 'node', args: ['test.js'] });
  assert.doesNotMatch(JSON.stringify(result), /main-only-key|environment-only-key|dedicated-sandbox-token/u);
  fixture.sandbox.currentSession = () => ({ sessionId: 'vm_1', async runCommand() { throw { status: 500, message: 'main-only-key', response: { headers: { authorization: 'environment-only-key' } } }; } });
  await assert.rejects(fixture.provider.runCommand('task_test', { command: 'node', args: ['test.js'] }), error => {
    assert.doesNotMatch(JSON.stringify(error), /main-only-key|environment-only-key|response|authorization/u);
    assert.equal(error.code, 'PROVIDER_REQUEST_FAILED');
    return true;
  });
});

test('bounded command log streaming closes early and keys cannot be written into checkout files', async () => {
  const fixture = sandboxFixture();
  let closed = 0;
  fixture.sandbox.currentSession = () => ({ sessionId: 'vm_1', async runCommand() {
    return { cmdId: 'cmd_1', exitCode: 0, async *logs() { try { yield { stream: 'stdout', data: 'x'.repeat(300_000) }; throw Error('must not consume another chunk'); } finally { closed++; } } };
  } });
  const result = await fixture.provider.runCommand('task_test', { command: 'node', args: ['test.js'] });
  assert.equal(result.truncated, true);
  assert.equal(result.stdout.length, 256 * 1024);
  assert.equal(closed, 1);
  await assert.rejects(fixture.provider.writeFiles('task_test', [{ path: 'oops.js', content: 'const key="main-only-key";' }]), { code: 'SECRET_FILE_CONTENT_NOT_ALLOWED' });
});

test('OIDC requires explicit matching dedicated scope; no CLI token fallback', async () => {
  const fixture = sandboxFixture();
  const invalid = createVercelSandboxProvider({ ...fixture.config, token: undefined, authMode: 'oidc', oidcProjectId: 'production', oidcTeamId: 'team_dev' });
  assert.equal(invalid.status().configured, false);
  await assert.rejects(invalid.attach('task_test'), { code: 'MISSING_PROVIDER_CONFIGURATION' });
  const valid = createVercelSandboxProvider({ ...fixture.config, token: undefined, authMode: 'oidc', oidcProjectId: 'prj_dev', oidcTeamId: 'team_dev' });
  await valid.attach('task_test');
  const options = fixture.calls.at(-1)[1];
  assert.equal(options.token, undefined);
  assert.equal(options.projectId, undefined);
  assert.equal(options.teamId, undefined);
});

test('current Sandbox duration limits and application-managed idle are explicit', () => {
  assert.throws(() => createVercelSandboxProvider({ timeoutMs: 45 * 60_000 + 1 }), { status: 400 });
  assert.throws(() => createVercelSandboxProvider({ plan: 'pro', timeoutMs: 24 * 60 * 60_000 + 1 }), { status: 400 });
  const provider = createVercelSandboxProvider({ plan: 'pro', timeoutMs: 8 * 60 * 60_000 });
  assert.equal(provider.status().lifecycle.maxRuntimeMs, 24 * 60 * 60_000);
  assert.equal(provider.status().lifecycle.idleManagedByApplication, true);
});
