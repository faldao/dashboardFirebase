import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
const compiled = buildSync({ entryPoints: [fileURLToPath(new URL('../src/studio/development-client.js', import.meta.url))], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['./operator-auth.js'], logLevel: 'silent' });
const loaded = { exports: {} }, require = createRequire(import.meta.url);
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(name => name === './operator-auth.js' ? { studioOperatorAuth: () => { throw Error('Tests must use injected operator authentication'); } } : require(name), loaded, loaded.exports);
const { createDevelopmentClient, createDevelopmentSSEDecoder, DevelopmentClientError, safeDevelopmentPath, developmentAgentActive, developmentTaskBusy, developmentChatBlocked, developmentPreviewState, developmentDiffFiles, developmentConfigurationReasons, developmentCapability, developmentCanDeploy, acceptDevelopmentTask } = loaded.exports;

const OP = '12345678-1234-1234-1234-123456789abc';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const client = (fetchImpl, options = {}) => createDevelopmentClient({ fetchImpl, getAccess: async () => ({ token: 'operator-token-for-test', uid: 'operator-a' }), isCurrent: () => true, makeOperationId: () => OP, ...options });

test('mutations send authenticated exact CAS and a reusable operation ID', async () => {
  const calls = [], c = client(async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return json({ task: { id: 't1' } }); });
  await c.request('file_write', { taskId: 't1', path: 'src/app.jsx', content: 'new code', expectedFileRevision: 'file-sha', expectedRevision: 'tree-sha' });
  await c.request('publish', { taskId: 't1', sha: 'a'.repeat(40), confirm: true, expectedRevision: 'tree-sha', operationId: OP });
  assert.equal(calls[0].url, '/api/development');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer operator-token-for-test');
  assert.deepEqual(calls[0].body, { taskId: 't1', path: 'src/app.jsx', content: 'new code', expectedFileRevision: 'file-sha', expectedRevision: 'tree-sha', action: 'file_write', operationId: OP });
  assert.equal(calls[1].body.operationId, OP); assert.equal(calls[1].body.confirm, true);
  assert.equal(calls[0].init.redirect, 'error'); assert.equal(calls[0].init.cache, 'no-store');
});

test('reads do not create mutation IDs and unsupported actions never reach fetch', async () => {
  const calls = [], c = client(async (_, init) => { calls.push(JSON.parse(init.body)); return json({ tasks: [] }); });
  await c.request('list'); assert.deepEqual(calls, [{ action: 'list' }]);
  await assert.rejects(c.request('execute_shell', { command: 'anything' }), /no está disponible/u);
  assert.equal(calls.length, 1);
});

test('file paths reject traversal and absolute paths before contacting the server', async () => {
  for (const path of ['../secret', '/root/app', 'src/../app', 'C:/file', 'src\\app', 'src//app', 'src/./app', 'src/\0file']) assert.throws(() => safeDevelopmentPath(path));
  assert.equal(safeDevelopmentPath('src/features/app.test.jsx'), 'src/features/app.test.jsx');
  let called = false; await assert.rejects(client(async () => { called = true; }).request('file_read', { path: '../../secret' })); assert.equal(called, false);
});

test('a response from the previous operator is discarded even when HTTP succeeded', async () => {
  let current = true;
  const c = client(async () => { current = false; return json({ task: { id: 'private-a' } }); }, { isCurrent: () => current });
  await assert.rejects(c.request('load', { taskId: 't1' }), error => error.code === 'SESSION_CHANGED');
});

test('unconfirmed writes keep their operation ID, while CAS conflicts are not uncertain', async () => {
  await assert.rejects(client(async () => { throw new TypeError('offline'); }).request('instruct', { taskId: 't1' }), error => error.uncertain === true && error.operationId === OP);
  await assert.rejects(client(async () => json({ error: 'El archivo cambió.', code: 'conflict' }, 409)).request('file_write', { path: 'a.js' }), error => error.status === 409 && !error.uncertain && error.message === 'El archivo cambió.');
  await assert.rejects(client(async () => json({ error: 'Unavailable' }, 503)).request('commit', { taskId: 't1' }), error => error.uncertain === true && error.operationId === OP);
});

test('a malformed successful response cannot claim a mutation succeeded or lose its retry ID', async () => {
  await assert.rejects(client(async () => new Response('incomplete JSON', { status: 202 })).request('commit', { taskId: 't1' }), error => error.uncertain === true && error.operationId === OP);
});

test('SSE decoder resumes complete frames across chunks and handles CRLF and multiline JSON', () => {
  const events = [], decoder = createDevelopmentSSEDecoder(event => events.push(event));
  decoder.feed(': keepalive\r\nid: 4\r\nevent: progress\r\ndata: {"task":\r');
  decoder.feed('\ndata: {"id":"t1","title":"Revisión"}}\r\n\r\n');
  decoder.feed('id: 5\ndata: {"cursor":5}\n\n');
  assert.equal(events.length, 2); assert.equal(events[0].id, '4'); assert.equal(events[0].type, 'progress'); assert.equal(events[0].data.task.title, 'Revisión');
  assert.throws(() => createDevelopmentSSEDecoder(() => {}).feed('data: not-json\n\n'), error => error.code === 'STREAM_INVALID');
});

test('authenticated finite streams preserve UTF-8 and the final state cursor', async () => {
  const bytes = new TextEncoder().encode('id: 2\nevent: progress\ndata: {"message":"área"}\n\nevent: state\ndata: {"task":{"id":"t1"},"cursor":9}\n\n');
  let opened = false; const events = [], c = client(async (url, init) => {
    assert.equal(url, '/api/development-events?taskId=t1&after=1'); assert.equal(init.headers.Authorization, 'Bearer operator-token-for-test'); assert.equal(init.headers.Accept, 'text/event-stream');
    return new Response(new ReadableStream({ start(controller) { for (let i = 0; i < bytes.length; i++) controller.enqueue(bytes.slice(i, i + 1)); controller.close(); } }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  });
  const result = await c.stream('t1', { after: 1, onOpen() { opened = true; }, onEvent(event) { assert.equal(opened, true); events.push(event); } });
  assert.equal(events[0].data.message, 'área'); assert.equal(result.cursor, 9);
});

test('an unavailable stream reports failure for polling and never claims to be open', async () => {
  let opened = false;
  await assert.rejects(client(async () => json({ task: {} })).stream('t1', { onOpen() { opened = true; } }), error => error.code === 'STREAM_UNAVAILABLE');
  assert.equal(opened, false);
});

test('preview embedding requires readiness, explicit embed permission and a distinct safe origin', () => {
  const base = { url: 'https://sandbox.example.test/?preview=one', status: 'ready', canEmbed: true };
  assert.equal(developmentPreviewState(base, 'https://studio.example.test').embed, true);
  assert.equal(developmentPreviewState({ ...base, canEmbed: false }).embed, false);
  assert.equal(developmentPreviewState({ ...base, status: 'starting' }).embed, false);
  assert.equal(developmentPreviewState({ ...base, url: 'https://studio.example.test/preview' }, 'https://studio.example.test').url, null);
  for (const url of ['javascript:alert(1)', 'http://localhost:5173', 'https://127.0.0.1', 'https://user:pass@preview.example.test']) assert.equal(developmentPreviewState({ ...base, url }).embed, false);
});

test('diff normalizes actual coordinator text and file inventories without losing patches', () => {
  const text = 'diff --git a/src/new.js b/src/new.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/new.js\n+new code\ndiff --git a/src/old.js b/src/old.js\ndeleted file mode 100644\n-old code\n';
  const files = developmentDiffFiles({ text, files: [{ path: 'src/new.js', status: 'A' }, { path: 'src/old.js', status: 'D' }] });
  assert.deepEqual(files.map(f => f.status), ['added', 'deleted']); assert.match(files[0].patch, /\+new code/u); assert.match(files[1].patch, /-old code/u);
  assert.deepEqual(developmentDiffFiles({ text: '' }), []);
  assert.equal(developmentDiffFiles({ files: [{ path: 'a.js', status: 'M', patch: '+x' }] })[0].status, 'modified');
});

test('task state, not a stale provider status, keeps preparation and stopping locked', () => {
  assert.equal(developmentTaskBusy({ state: 'preparing', agent: { status: 'completed' } }), true);
  assert.equal(developmentTaskBusy({ state: 'stopping', agent: { status: 'completed' } }), true);
  assert.equal(developmentTaskBusy({ state: 'reconnecting', agent: { status: 'completed' } }), true);
  assert.equal(developmentAgentActive({ state: 'completed', agent: { status: 'in_progress' } }), true);
  assert.equal(developmentTaskBusy({ state: 'completed', agent: { status: 'completed' } }), false);
  assert.equal(developmentTaskBusy({ state: 'waiting', agent: { status: 'requires_action' } }), false);
});

test('provider input unlocks only chat while the active operation retains all other locks', () => {
  const task = { state: 'waiting', agent: { status: 'requires_action' }, activeOperation: { id: OP }, pendingInput: { message: 'Aprobar o rechazar esta acción.' } };
  assert.equal(developmentTaskBusy(task), true); assert.equal(developmentChatBlocked(task), false);
  assert.equal(developmentChatBlocked(task, { fileDirty: true }), true); assert.equal(developmentChatBlocked(task, { pending: true }), true);
  assert.equal(developmentChatBlocked({ ...task, pendingInput: null }), true);
});

test('opaque Git revisions are preserved and cursor ordering discards stale task snapshots', () => {
  const current = { id: 'task-1', revision: 'a'.repeat(40), cursor: 7 };
  assert.equal(acceptDevelopmentTask(current, { ...current, revision: 'z'.repeat(40), cursor: 6 }), current);
  assert.equal(acceptDevelopmentTask(current, { ...current, revision: '0'.repeat(40), cursor: 8 }).cursor, 8);
  assert.equal(acceptDevelopmentTask(null, { id: 'task-1', revision: null, cursor: 0 }).revision, null);
  assert.throws(() => acceptDevelopmentTask(null, { id: 'task-1' }), DevelopmentClientError);
});

test('deployment requires a saved commit of the same verified tree with all required checks', () => {
  const revision = 'b'.repeat(40), currentSha = 'c'.repeat(40), task = { revision, savedRevision: revision, verifiedRevision: revision, currentSha, checks: [{ required: true, state: 'passed', revision }], versions: [{ sha: currentSha, revision }] };
  assert.equal(developmentCanDeploy(task), true);
  assert.equal(developmentCanDeploy({ ...task, savedRevision: 'old' }), false);
  assert.equal(developmentCanDeploy({ ...task, verifiedRevision: null }), false);
  assert.equal(developmentCanDeploy({ ...task, checks: [{ ...task.checks[0], stale: true }] }), false);
  assert.equal(developmentCanDeploy({ ...task, versions: [{ sha: 'other', revision }] }), false);
});

test('configuration uses real diagnostics and optional action-specific capabilities', () => {
  assert.deepEqual(developmentConfigurationReasons({ reasons: [{ message: 'Falta el modelo.' }, 'Falta sandbox.'] }), ['Falta el modelo.', 'Falta sandbox.']);
  assert.equal(developmentCapability({ configured: false }, 'instruct'), false);
  assert.equal(developmentCapability({ configured: true, capabilities: { publish: false } }, 'publish'), false);
  assert.equal(developmentCapability({ configured: true }, 'instruct'), true);
});
