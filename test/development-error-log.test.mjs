import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { developmentFailureRecord, logDevelopmentFailure } from '../lib/development/safe-error-log.mjs';
import { createDevelopmentHandler } from '../api/development.mjs';

const SECRET = 'synthetic_private_token_and_instruction_NEVER_LOG';
const ID = 'e130abec-178d-4c84-8ddb-e358fa2e1f6b';
function error(properties = {}) {
  return Object.assign(new Error(SECRET), {
    stack: `Error: ${SECRET}\n    at ${SECRET} (/var/task/lib/development/store.mjs:41:9)\n    at request (https://private.invalid/${SECRET}:1:2)\n    at dependency (/var/task/node_modules/@vercel/queue/dist/index.js:2230:11)\n    at ${SECRET} (C:\\private\\api\\development.mjs:18:16)`,
    cause: { token: SECRET }, body: SECRET, headers: { authorization: SECRET }, owner: SECRET,
    ...properties,
  });
}
function response() {
  return { headers: {}, setHeader(key, value) { this.headers[key] = value; }, status(status) { this.statusCode = status; return this; }, json(body) { this.body = body; return this; } };
}
function services(overrides = {}) {
  return {
    auth: { async verifyIdToken() { return { uid: 'synthetic-owner', firebase: { sign_in_provider: 'password' } }; } },
    uids: new Set(['synthetic-owner']), allowedOrigins: new Set(['https://studio.fixture.test']),
    config: { repository: 'fixture/public-project' }, configuration: { configured: true },
    store: { async create() { return { id: randomUUID(), owner: 'synthetic-owner', revision: null, baseSha: null, operation: null }; }, async list() { return []; } },
    coordinator: { async submit() { throw error({ name: 'ForbiddenError', statusCode: 403 }); } },
    ...overrides,
  };
}
async function capture(fn) {
  const records = [], previous = console.error;
  console.error = value => records.push(JSON.parse(value));
  try { const result = await fn(); return { records, result }; }
  finally { console.error = previous; }
}
async function call(serviceFactory, body = { action: 'create', operationId: ID, instruction: SECRET }) {
  const res = response();
  await createDevelopmentHandler({ services: serviceFactory })({ method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json', origin: 'https://studio.fixture.test' }, body }, res);
  return res;
}

test('allowlist conserva gRPC code7, HTTP status y frames estáticos sin ningún dato sensible', () => {
  const record = developmentFailureRecord(error({ code: 7, status: 503 }), { action: 'create', phase: 'store_create', operationId: ID, owner: SECRET, instruction: SECRET });
  assert.deepEqual(record.error, { name: 'Error', code: 7, status: 503 });
  assert.deepEqual(record.frames, [
    { file: 'lib/development/store.mjs', line: 41, column: 9 },
    { file: 'node_modules/@vercel/queue/dist/index.js', line: 2230, column: 11 },
    { file: 'api/development.mjs', line: 18, column: 16 },
  ]);
  assert.equal(record.operationId, ID);
  const serialized = JSON.stringify(record);
  for (const forbidden of [SECRET, 'private.invalid', '/var/task', 'authorization', 'cause', 'headers', 'owner', 'instruction']) assert.equal(serialized.includes(forbidden), false);
});

test('sólo códigos/status/nombres/contexto permitidos; getters fallidos y valores desconocidos no se copian', () => {
  const unknown = developmentFailureRecord(error({ name: SECRET, code: SECRET, status: 999, statusCode: '503' }), { phase: SECRET, action: SECRET, operationId: SECRET });
  assert.deepEqual(unknown.error, { name: 'UnknownError' });
  assert.equal(unknown.phase, 'unknown'); assert.equal(unknown.action, 'unknown'); assert.equal(unknown.operationId, null);
  assert.equal(developmentFailureRecord(error(), { operationId: `${ID}\n` }).operationId, null);
  for (const code of [0, 16, 'ECONNRESET', 'ERR_INVALID_ARG_TYPE']) assert.equal(developmentFailureRecord(error({ code })).error.code, code);
  for (const code of [-1, 17, '7', 'PERMISSION_DENIED', { secret: SECRET }]) assert.equal('code' in developmentFailureRecord(error({ code })).error, false);
  const hostile = Object.defineProperties({}, Object.fromEntries(['name', 'code', 'status', 'statusCode', 'stack'].map(key => [key, { get() { throw Error(SECRET); } }])));
  assert.deepEqual(developmentFailureRecord(hostile).error, { name: 'UnknownError' });
  assert.equal(JSON.stringify(unknown).includes(SECRET), false);
});

test('logger escribe sólo JSON seguro y si el sink falla no reemplaza el error original ni reintenta', () => {
  const output = [];
  logDevelopmentFailure(error({ name: 'TypeError' }), { phase: 'load_services' }, { write: value => output.push(value) });
  assert.equal(output.length, 1);
  assert.equal(JSON.parse(output[0]).error.name, 'TypeError');
  assert.equal(output[0].includes(SECRET), false);
  let calls = 0;
  assert.doesNotThrow(() => logDevelopmentFailure(error(), {}, { write() { calls++; throw Error(SECRET); } }));
  assert.equal(calls, 1);
});

test('API distingue store_create gRPC de coordinator_submit Queues preservando contrato 503 e idempotency ID', async () => {
  let submitCalls = 0;
  const failedCreate = await capture(() => call(async () => services({
    store: { async create(_owner, input) { assert.equal(input.operationId, ID); throw error({ code: 7 }); } },
    coordinator: { async submit() { submitCalls++; } },
  })));
  assert.equal(submitCalls, 0);
  assert.deepEqual(failedCreate.result.body, { error: 'No se pudo completar la operación de Desarrollo.', code: 'development_unavailable' });
  assert.equal(failedCreate.result.statusCode, 503);
  assert.equal(failedCreate.records.length, 1);
  assert.equal(failedCreate.records[0].phase, 'store_create');
  assert.equal(failedCreate.records[0].error.code, 7);
  assert.equal(failedCreate.records[0].operationId, ID);
  const failedQueue = await capture(() => call(async () => services()));
  assert.equal(failedQueue.result.statusCode, 503);
  assert.deepEqual(failedQueue.result.body, failedCreate.result.body);
  assert.equal(failedQueue.records[0].phase, 'coordinator_submit');
  assert.deepEqual(failedQueue.records[0].error, { name: 'ForbiddenError', status: 403 });
  assert.equal(JSON.stringify([failedCreate.records, failedQueue.records]).includes(SECRET), false);
});

test('API registra phase antes de servicios/auth/parse sin copiar body o headers de requests fallidos', async () => {
  const failedLoad = await capture(() => call(async () => { throw error({ name: 'TypeError' }); }));
  assert.equal(failedLoad.records[0].phase, 'load_services');
  assert.equal(failedLoad.records[0].action, 'unknown');
  assert.equal(failedLoad.records[0].operationId, null);
  const failedAuth = await capture(() => call(async () => services({ auth: { async verifyIdToken() { throw error(); } } })));
  assert.equal(failedAuth.records[0].phase, 'auth'); assert.equal(failedAuth.result.statusCode, 401);
  const failedParse = await capture(() => call(async () => services(), `{${SECRET}`));
  assert.equal(failedParse.records[0].phase, 'parse'); assert.equal(failedParse.result.statusCode, 400);
  assert.equal(JSON.stringify([failedLoad.records, failedAuth.records, failedParse.records]).includes(SECRET), false);
});

test('dos fallos concurrentes conservan su fase y UUID propios; lectura exitosa no emite registros', async () => {
  const otherId = randomUUID();
  const captured = await capture(async () => Promise.all([
    call(async () => { await new Promise(resolve => setTimeout(resolve, 4)); return services(); }),
    call(async () => services({ store: { async create() { throw error({ name: 'TypeError' }); } } }), { action: 'create', operationId: otherId, instruction: SECRET }),
  ]));
  assert.equal(captured.records.length, 2);
  assert.equal(captured.records.find(value => value.operationId === ID).phase, 'coordinator_submit');
  assert.equal(captured.records.find(value => value.operationId === otherId).phase, 'store_create');
  const success = await capture(() => call(async () => services(), { action: 'list' }));
  assert.deepEqual(success.records, []); assert.equal(success.result.statusCode, 200); assert.deepEqual(success.result.body, { tasks: [] });
});
