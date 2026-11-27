import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createConversationsHandler } from '../api/conversations.mjs';
import { createAgentRuntimeStore } from '../lib/studio/agent-runtime-store.mjs';
import { fixture, input, OWNER, KEY, PHONE } from './agents-fixture.mjs';
import { fakeFirestore } from './helpers/whatsapp-inbox-firestore.mjs';

const stage = new URL('../.integration-staging/agents-conversations-20261127/backend/', import.meta.url);
const { createFirestoreInboxStore, conversationIdFor } = await import(new URL('lib/whatsapp-inbox/store.mjs', stage));
const { createInboxEndpoint } = await import(new URL('lib/whatsapp-inbox/endpoint.mjs', stage));
const serviceSource = (await fs.readFile(new URL('lib/whatsapp-inbox/service.mjs', stage), 'utf8'))
  .replace("from './store.mjs'", `from ${JSON.stringify(new URL('lib/whatsapp-inbox/store.mjs', stage).href)}`)
  .replace("import {normalizeWhatsAppPayload,whatsAppPayloadMetadata} from '../whatsapp-simple/reservation-outbound.mjs';", "const normalizeWhatsAppPayload=()=>{throw new Error('No multimedia transport in this scoped conversation fixture');};const whatsAppPayloadMetadata=()=>({});");
const { createInboxService } = await import('data:text/javascript;base64,' + Buffer.from(serviceSource).toString('base64'));
const PHONE_B = '987654321098765', INTERNAL_TOKEN = 'fixture-private-internal-token-more-than-thirty-two';
const auth = { verifyIdToken: async token => ({ uid: token, firebase: { sign_in_provider: 'password' } }) };
async function call(handler, body, { method = 'POST', token = OWNER, url = '/' } = {}) {
  const response = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { return { status: this.code, body }; } };
  return handler({ method, url, body, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } }, response);
}
const query = values => '/?' + new URLSearchParams({ action: 'list', ...values });
function api(app, overrides = {}) {
  return createConversationsHandler({ services: async () => ({ auth, uids: new Set([OWNER, 'other']), agents: app.store,
    agentRuntimes: createAgentRuntimeStore(app.database, KEY), backendToken: INTERNAL_TOKEN, ...overrides }), fetchImpl: overrides.fetchImpl || (async () => { throw new Error('Unexpected network transport'); }) });
}
function seed(database, phone, count, { offset = 0, newest = 10000 } = {}) {
  return Array.from({ length: count }, (_, index) => {
    const from = String(12025550000 + offset + index), id = conversationIdFor(phone, from);
    database.documents.set(`whatsapp_conversations/${id}`, { id, phone: from, phoneNumberId: phone, contactName: `${phone}:${index}`, updatedAt: newest - index, lastInboundAt: Date.now(), botPaused: false });
    return id;
  });
}

test('scope de agente valida owner antes de leer simulaciones o reenviar cualquier acción WA', async () => {
  const app = fixture(), created = await app.store.create(input(), OWNER); let calls = 0;
  const handler = api(app, { fetchImpl: async () => { calls++; return Response.json({}); }, agentRuntimes: { list: async () => { calls++; return []; } } });
  for (const source of ['whatsapp', 'simulations']) {
    const result = await call(handler, null, { method: 'GET', token: 'other', url: query({ agentId: created.id, source }) });
    assert.equal(result.status, 404);
  }
  for (const action of ['pause', 'resume', 'reply', 'handoff_resolve']) {
    const result = await call(handler, { action, agentId: created.id, conversationId: 'a'.repeat(64), owner: OWNER }, { token: 'other' });
    assert.equal(result.status, 404);
  }
  assert.equal(calls, 0);
});

test('número WA viene sólo de producción guardada; otro conversationId no permite leer ni mutar chats de B', async () => {
  const app = fixture(), a = await app.store.create(input('A'), OWNER), b = await app.store.create(input('B', { phoneNumberId: PHONE_B, displayPhoneNumber: '' }), OWNER);
  await app.store.implement(a.id, { expectedRevision: 1 }, OWNER); await app.store.implement(b.id, { expectedRevision: 1 }, OWNER);
  const database = fakeFirestore(), [own] = seed(database, PHONE, 1), [foreign] = seed(database, PHONE_B, 1), payloads = []; let sends = 0;
  const store = createFirestoreInboxStore({ firestore: database });
  const internal = createInboxEndpoint({ token: () => INTERNAL_TOKEN, createService: async ({ phoneNumberId }) => createInboxService({ store, phoneNumberId, send: async () => { sends++; return 'fixture-message'; } }) });
  const handler = api(app, { fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body); payloads.push(body);
    const response = await call(internal, body, { token: INTERNAL_TOKEN }); return Response.json(response.body, { status: response.status });
  } });
  const list = await call(handler, null, { method: 'GET', url: query({ agentId: a.id, phoneNumberId: PHONE_B, source: 'whatsapp' }) });
  assert.equal(list.status, 200); assert.deepEqual(list.body.conversations.map(row => row.id), [own]);
  assert.equal(payloads[0].phoneNumberId, PHONE);
  const messages = await call(handler, null, { method: 'GET', url: query({ action: 'messages', agentId: a.id, conversationId: foreign }) });
  assert.equal(messages.status, 404);
  for (const action of ['pause', 'resume', 'reply', 'handoff_resolve']) {
    const result = await call(handler, { action, agentId: a.id, phoneNumberId: PHONE_B, conversationId: foreign, text: 'No debe enviarse', requestId: randomUUID(), handoffId: 'b'.repeat(64) });
    assert.equal(result.status, 404);
  }
  assert.equal(sends, 0); assert.equal(database.documents.get(`whatsapp_conversations/${foreign}`).botPaused, false);
});

test('scan por número llena páginas tras muchos chats ajenos y no salta chats al cortar un lote', async () => {
  const database = fakeFirestore(); seed(database, PHONE_B, 130, { newest: 20000 });
  const expected = seed(database, PHONE, 75, { offset: 500, newest: 10000 });
  const store = createFirestoreInboxStore({ firestore: database }), service = createInboxService({ store, phoneNumberId: PHONE, send: async () => 'unused' });
  const first = await service.list(); assert.equal(first.conversations.length, 40); assert.ok(first.nextCursor);
  const second = await service.list({ cursor: first.nextCursor }); assert.equal(second.conversations.length, 35); assert.equal(second.nextCursor, null);
  assert.deepEqual([...first.conversations, ...second.conversations].map(row => row.id), expected);
  const bounded = fakeFirestore(); seed(bounded, PHONE_B, 410, { newest: 20000 }); const last = seed(bounded, PHONE, 2, { newest: 1000 });
  const scoped = createInboxService({ store: createFirestoreInboxStore({ firestore: bounded }), phoneNumberId: PHONE, send: async () => 'unused' });
  const empty = await scoped.list(); assert.deepEqual(empty.conversations, []); assert.ok(empty.nextCursor);
  assert.deepEqual((await scoped.list({ cursor: empty.nextCursor })).conversations.map(row => row.id), last);
});

test('simulaciones usan runtime propio con mensajes visibles estables y nunca acceden a fixtures/globales/WhatsApp', async () => {
  const app = fixture(), a = await app.store.create(input('A'), OWNER), b = await app.store.create(input('B'), OWNER), runtimes = createAgentRuntimeStore(app.database, KEY);
  const create = (agent, simulation = true) => runtimes.create({ owner: OWNER, agentId: agent.id, snapshotId: randomUUID(), version: 1, revision: 1, workspace: agent.workspace, simulation, phoneNumberId: simulation ? '' : PHONE, from: simulation ? 'Prueba' : '5491112345678' });
  const one = await create(a), two = await create(b); await create(a, false);
  const { lease } = await runtimes.claim(one.runtimeId, 'message-one');
  await runtimes.complete(one.runtimeId, lease, { eventId: lease.eventId, state: { fixtures: { hidden: 'PRIVATE-HTTP-BODY' } }, messages: [{ text: 'Respuesta visible' }], status: 'awaiting_input', userMessage: 'Mensaje visible' });
  const handler = api(app, { agentRuntimes: runtimes, simulations: { list: () => { throw new Error('No global legacy history'); } } });
  const listed = await call(handler, null, { method: 'GET', url: query({ agentId: a.id, source: 'simulations' }) });
  assert.equal(listed.status, 200); assert.deepEqual(listed.body.conversations.map(row => row.id), [one.runtimeId]); assert.equal(listed.body.conversations[0].readOnly, true);
  const messagesUrl = query({ action: 'messages', agentId: a.id, source: 'simulations', conversationId: one.runtimeId });
  const visible = await call(handler, null, { method: 'GET', url: messagesUrl });
  assert.equal(visible.status, 200); assert.deepEqual(visible.body.messages.map(row => row.text), ['Mensaje visible', 'Respuesta visible']);
  assert.deepEqual(visible.body.messages.map(row => row.sequence), [0, 1]); assert.ok(visible.body.messages.every(row => /^[a-f0-9-]{36}$/u.test(row.id)));
  assert.doesNotMatch(JSON.stringify(visible.body), /PRIVATE-HTTP|fixtures|workspace|owner/u);
  assert.deepEqual((await call(handler, null, { method: 'GET', url: messagesUrl })).body, visible.body);
  assert.equal((await call(handler, null, { method: 'GET', url: query({ action: 'messages', agentId: a.id, source: 'simulations', conversationId: two.runtimeId }) })).status, 404);
  assert.equal((await call(handler, { action: 'reply', source: 'simulations', agentId: a.id, conversationId: one.runtimeId })).status, 403);
});

test('agente sin número implementado no consulta backend y no acepta teléfono elegido por browser', async () => {
  const app = fixture(), created = await app.store.create(input(), OWNER), handler = api(app);
  const result = await call(handler, null, { method: 'GET', url: query({ agentId: created.id, phoneNumberId: PHONE }) });
  assert.equal(result.status, 200); assert.deepEqual(result.body, { conversations: [], nextCursor: null });
  assert.equal((await call(handler, { action: 'pause', agentId: created.id, phoneNumberId: PHONE, conversationId: 'a'.repeat(64) })).status, 404);
});

test('override interno sólo se entrega a createService después de autenticar token y validar número', async () => {
  const seen = [], handler = createInboxEndpoint({ token: () => INTERNAL_TOKEN, createService: async values => { seen.push(values); return { list: async () => ({ conversations: [], nextCursor: null }) }; } });
  assert.equal((await call(handler, { action: 'list', operatorId: OWNER, phoneNumberId: PHONE })).status, 401);
  assert.equal((await call(handler, { action: 'list', operatorId: OWNER, phoneNumberId: 'not-a-number' }, { token: INTERNAL_TOKEN })).status, 400);
  assert.deepEqual(seen, []);
  assert.equal((await call(handler, { action: 'list', operatorId: OWNER, phoneNumberId: PHONE }, { token: INTERNAL_TOKEN })).status, 200);
  assert.deepEqual(seen, [{ phoneNumberId: PHONE }]);
});

test('API backend real aplica override autorizado sin alterar el default global', async () => {
  const seen = [], fixture = { token: INTERNAL_TOKEN, createInboxEndpoint, createRuntimeInbox: ({ env }) => { seen.push(env.WHATSAPP_PHONE_NUMBER_ID); return { list: async () => ({ conversations: [], nextCursor: null }) }; } };
  const symbol = 'agent-inbox-entry-fixture'; globalThis[Symbol.for(symbol)] = fixture;
  let source = await fs.readFile(new URL('api/whatsappConversations.mjs', stage), 'utf8');
  source = source.replace("import { createInboxEndpoint } from '../lib/whatsapp-inbox/endpoint.mjs';", 'const createInboxEndpoint=options=>__fixture.createInboxEndpoint({...options,token:()=>__fixture.token});')
    .replace("import { createRuntimeInbox } from '../lib/whatsapp-inbox/runtime.mjs';", 'const createRuntimeInbox=__fixture.createRuntimeInbox;')
    .replace("import { withHandoffFollowup } from '../lib/whatsapp-inbox/followup.mjs';", 'const withHandoffFollowup=({inbox})=>inbox;')
    .replace("import { createRuntimeGuestHandoff } from '../lib/knowledge/guest-handoff.mjs';", 'const createRuntimeGuestHandoff=()=>{throw new Error("No handoff in fixture");};')
    .replace("await import('../lib/firebaseAdmin.js')", '({firestore:{}})');
  const prefix = `const __fixture=globalThis[Symbol.for(${JSON.stringify(symbol)})];const process={env:{WHATSAPP_PHONE_NUMBER_ID:${JSON.stringify(PHONE_B)}}};\n`;
  try {
    const { default: handler } = await import('data:text/javascript;base64,' + Buffer.from(prefix + source).toString('base64'));
    assert.equal((await call(handler, { action: 'list', operatorId: OWNER, phoneNumberId: PHONE })).status, 401); assert.deepEqual(seen, []);
    assert.equal((await call(handler, { action: 'list', operatorId: OWNER, phoneNumberId: PHONE }, { token: INTERNAL_TOKEN })).status, 200);
    assert.equal((await call(handler, { action: 'list', operatorId: OWNER }, { token: INTERNAL_TOKEN })).status, 200);
    assert.deepEqual(seen, [PHONE, PHONE_B]);
  } finally { delete globalThis[Symbol.for(symbol)]; }
});

test('UI se remonta por agente y todos sus transportes comparten inyección obligatoria de agentId', async () => {
  const source = await fs.readFile(new URL('../src/studio/ConversationsPage.jsx', import.meta.url), 'utf8');
  assert.match(source, /useAgentWorkspace\(\)/u); assert.match(source, /key=\{agentScope\?\.agentId \|\| "legacy"\}/u);
  const expression = source.match(/const api = useCallback\(([^\n]+), \[agentId\]\);/u)?.[1]; assert.ok(expression);
  const calls = [], wrapped = new Function('useCallback', 'conversationApi', 'agentId', `return useCallback(${expression});`)(callback => callback, (...values) => calls.push(values), 'agent-current');
  for (const action of ['list', 'messages', 'pause', 'resume', 'reply', 'handoff_resolve']) wrapped(OWNER, action, { agentId: 'spoofed-agent', conversationId: 'chat' });
  assert.ok(calls.every(([, , payload]) => payload.agentId === 'agent-current'));
});
