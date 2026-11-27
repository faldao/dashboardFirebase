import test from 'node:test';
import assert from 'node:assert/strict';
import { signAgentContext, verifyAgentContext, AGENT_CONTEXT_HEADER, AGENT_BACKEND_ORIGIN } from '../lib/studio/agent-context-ticket.mjs';
import { verifyAgentContext as backendVerify } from '../.integration-staging/agent-workspaces-20261127/backend/lib/studio/agent-context-ticket.mjs';
import { withAgentPromptContext, createAgentScopedFirestore } from '../.integration-staging/agent-workspaces-20261127/backend/lib/studio/agent-prompt-context.mjs';
import { createAgentExecute } from '../.integration-staging/agent-workspaces-20261127/backend/api/agentExecute.mjs';
import { createAgentApiExecutor } from '../lib/studio/agent-api-execution.mjs';
import { createAgentRuntimeHandler } from '../api/agent-runtime.mjs';
import { createHttpApiConfig, prepareHttpRequest } from '../lib/studio/http-api.mjs';

const secret = 'synthetic-agent-ticket-secret-only-for-tests-20261127';
const runtimeA = '00000000-0000-0000-0000-000000000001', runtimeB = '00000000-0000-0000-0000-000000000002';
const endpoint = '/api/inicioConversacion', now = 1000000;
const catalog = value => ({ agentId: `agent-${value}`, snapshotId: `snapshot-${value}`, prompts: [{ id: 'P', rol_principal: { activo: true, contenido: value } }] });
const body = { id_sesion: 'synthetic-session', mensaje: 'Hola {{literal}}' };
function response() {
  return { statusCode: 200, headers: {}, headersSent: false, setHeader(name, value) { this.headers[name] = value; }, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; this.headersSent = true; return this; } };
}
function firestoreFixture() {
  const counts = { promptReads: 0, promptWrites: 0, otherReads: 0, otherWrites: 0 };
  const isPrompt = path => path === 'configuracion_prompts_IA' || path.startsWith('configuracion_prompts_IA/');
  const snapshot = path => { counts[isPrompt(path) ? 'promptReads' : 'otherReads']++; return { id: path.split('/').at(-1), exists: true, data: () => ({ id: 'P', rol_principal: { contenido: isPrompt(path) ? 'GLOBAL-PROMPT-SENTINEL' : 'SESSION' } }) }; };
  const write = path => { counts[isPrompt(path) ? 'promptWrites' : 'otherWrites']++; };
  const collection = path => ({ path, doc: id => doc(`${path}/${id}`), get: async () => ({ docs: [snapshot(`${path}/P`)], size: 1, empty: false }), add: async () => write(path), where: () => collection(path), orderBy: () => collection(path), limit: () => collection(path), select: () => collection(path), withConverter: () => collection(path) });
  const doc = path => ({ path, id: path.split('/').at(-1), get: async () => snapshot(path), set: async () => write(path), create: async () => write(path), update: async () => write(path), delete: async () => write(path), collection: name => collection(`${path}/${name}`), get parent() { return collection(path.split('/').slice(0, -1).join('/')); }, withConverter: () => doc(path) });
  const raw = { collection, doc, collectionGroup: name => collection(name), getAll: async (...refs) => refs.filter(ref => ref.path).map(ref => snapshot(ref.path)),
    runTransaction: async work => work({ get: async ref => snapshot(ref.path), getAll: async (...refs) => refs.map(ref => snapshot(ref.path)), set: (ref) => write(ref.path), create: (ref) => write(ref.path), update: (ref) => write(ref.path), delete: (ref) => write(ref.path) }),
    batch: () => { const pending = []; return { set(ref) { pending.push(ref); return this; }, create(ref) { pending.push(ref); return this; }, update(ref) { pending.push(ref); return this; }, delete(ref) { pending.push(ref); return this; }, async commit() { pending.forEach(ref => write(ref.path)); } }; },
  };
  return { counts, db: createAgentScopedFirestore(raw), raw };
}
async function denyOrScoped(work, fixture) {
  let result;
  try { result = await withAgentPromptContext(catalog('A'), work); } catch { /* fail-closed is supported for otherwise unsupported SDK paths */ }
  assert.equal(fixture.counts.promptReads, 0, 'never read a shared live prompt');
  assert.equal(fixture.counts.promptWrites, 0, 'never mutate a shared live prompt');
  if (result !== undefined) assert.equal(JSON.stringify(result).includes('GLOBAL-PROMPT-SENTINEL'), false);
}

test('ticket binds runtime, body and whitelisted path and matches backend implementation', () => {
  const ticket = signAgentContext({ runtimeId: runtimeA, path: endpoint, body, now }, secret);
  assert.equal(verifyAgentContext(ticket, body, secret, { now }).runtimeId, runtimeA);
  assert.equal(backendVerify(ticket, body, secret, { now }).path, endpoint);
  assert.throws(() => verifyAgentContext(ticket, { ...body, mensaje: 'alterado' }, secret, { now }));
  assert.throws(() => verifyAgentContext(ticket, body, secret + 'wrong', { now }));
  assert.throws(() => verifyAgentContext(ticket, body, secret, { now: now + 120001 }));
  assert.throws(() => signAgentContext({ runtimeId: runtimeA, path: '/api/exportToFirestore', body, now }, secret));
});

test('parallel gateway requests read cloned isolated prompt snapshots without leaking ALS', async () => {
  const fixture = firestoreFixture(), sharedRef = fixture.db.collection('configuracion_prompts_IA').doc('P');
  let entered = 0, release; const barrier = new Promise(resolve => { release = resolve; });
  const gateway = createAgentExecute({ secret: () => secret, now: () => now, context: async id => catalog(id === runtimeA ? 'A' : 'B'), handlers: { inicioConversacion: async () => ({ default: async (_req, res) => {
    if (++entered === 2) release(); await barrier;
    const first = (await sharedRef.get()).data(); const value = first.rol_principal.contenido; first.rol_principal.contenido = 'MUTATED';
    await Promise.resolve(); const second = (await sharedRef.get()).data(); res.status(200).json({ value, again: second.rol_principal.contenido });
  } }) } });
  const invoke = async runtimeId => { const res = response(); await gateway({ method: 'POST', headers: { [AGENT_CONTEXT_HEADER]: signAgentContext({ runtimeId, path: endpoint, body, now }, secret) }, body }, res); return res; };
  const [a, b] = await Promise.all([invoke(runtimeA), invoke(runtimeB)]);
  assert.deepEqual(a.body, { value: 'A', again: 'A' }); assert.deepEqual(b.body, { value: 'B', again: 'B' }); assert.equal(fixture.counts.promptReads, 0);
  assert.equal((await sharedRef.get()).data().rol_principal.contenido, 'GLOBAL-PROMPT-SENTINEL'); assert.equal(fixture.counts.promptReads, 1);
});

test('missing prompt and collection reads never fall back; scoped queries and direct mutations fail closed', async () => {
  const f = firestoreFixture();
  await withAgentPromptContext(catalog('A'), async () => {
    const prompts = f.db.collection('configuracion_prompts_IA');
    const missing = await prompts.doc('MISSING').get(); assert.equal(missing.exists, false);
    const all = await prompts.get(); assert.deepEqual(all.docs.map(doc => doc.data().rol_principal.contenido), ['A']);
    for (const method of ['where', 'orderBy', 'limit', 'select']) assert.throws(() => prompts[method]('id', '==', 'P'));
    for (const method of ['set', 'create', 'update', 'delete']) await assert.rejects(async () => prompts.doc('P')[method]({ changed: true }));
  });
  assert.equal(f.counts.promptReads, 0); assert.equal(f.counts.promptWrites, 0);
});

for (const [name, access] of [
  ['db.doc', db => db.doc('configuracion_prompts_IA/P').get()],
  ['getAll', db => db.getAll(db.collection('configuracion_prompts_IA').doc('P'))],
  ['transaction get', db => db.runTransaction(tx => tx.get(db.collection('configuracion_prompts_IA').doc('P')))],
  ['transaction write', db => db.runTransaction(tx => tx.set(db.collection('configuracion_prompts_IA').doc('P'), { changed: true }))],
  ['batch write', db => db.batch().set(db.collection('configuracion_prompts_IA').doc('P'), { changed: true }).commit()],
  ['doc converter', db => db.collection('configuracion_prompts_IA').doc('P').withConverter({}).get()],
  ['collection converter', db => db.collection('configuracion_prompts_IA').withConverter({}).get()],
  ['parent reference', db => db.collection('configuracion_prompts_IA').doc('P').parent.get()],
  ['nested prompt collection', db => db.collection('configuracion_prompts_IA').doc('P').collection('history').get()],
  ['collection group', db => db.collectionGroup('configuracion_prompts_IA').get()],
]) test(`SDK ${name} cannot bypass the frozen prompt catalog`, async () => { const f = firestoreFixture(); await denyOrScoped(() => access(f.db), f); });

for (const group of [false, true]) for (const converter of [false, true]) test(`cached ${group ? 'collection-group' : 'filtered'} Query${converter ? ' withConverter' : ''} without a path stays scoped`, async () => {
  // Firestore Query (unlike CollectionReference) does not expose a public path.
  // A query built before the request must retain its originating scope marker.
  const counts = { promptReads: 0, promptWrites: 0 };
  const makeQuery = () => ({ get: async () => { counts.promptReads++; return { docs: [{ data: () => ({ text: 'GLOBAL-PROMPT-SENTINEL' }) }] }; }, withConverter: () => makeQuery() });
  const query = makeQuery();
  const db = createAgentScopedFirestore({ collection: () => ({ path: 'configuracion_prompts_IA', where: () => query }), collectionGroup: () => query });
  const cached = group ? db.collectionGroup('configuracion_prompts_IA') : db.collection('configuracion_prompts_IA').where('id', '==', 'P');
  await denyOrScoped(() => (converter ? cached.withConverter({}) : cached).get(), { counts });
});

test('unrelated session reads and transactions keep their legacy behavior in scope', async () => {
  const f = firestoreFixture();
  await withAgentPromptContext(catalog('A'), async () => {
    assert.equal((await f.db.collection('sesiones_temp').doc('synthetic').get()).data().rol_principal.contenido, 'SESSION');
    await f.db.runTransaction(tx => tx.set(f.db.collection('sesiones_temp').doc('synthetic'), { ok: true }));
  });
  assert.equal(f.counts.otherReads, 1); assert.equal(f.counts.otherWrites, 1); assert.equal(f.counts.promptReads + f.counts.promptWrites, 0);
});

test('gateway rejects altered/unsigned bodies before context and redacts context failures', async () => {
  let loads = 0, calls = 0;
  const gateway = createAgentExecute({ secret: () => secret, now: () => now, context: async () => { loads++; throw new Error('SYNTHETIC_PRIVATE_CONTEXT_DETAILS'); }, handlers: { inicioConversacion: async () => ({ default: async () => { calls++; } }) } });
  const unsigned = response(); await gateway({ method: 'POST', headers: {}, body }, unsigned); assert.equal(unsigned.statusCode, 401); assert.equal(loads, 0);
  const altered = response(); await gateway({ method: 'POST', headers: { [AGENT_CONTEXT_HEADER]: signAgentContext({ runtimeId: runtimeA, path: endpoint, body, now }, secret) }, body: { ...body, injected: true } }, altered); assert.equal(altered.statusCode, 401); assert.equal(loads, 0);
  const failed = response(); await gateway({ method: 'POST', headers: { [AGENT_CONTEXT_HEADER]: signAgentContext({ runtimeId: runtimeA, path: endpoint, body, now }, secret) }, body }, failed);
  assert.equal(failed.statusCode, 503); assert.equal(JSON.stringify(failed.body).includes('SYNTHETIC_PRIVATE'), false); assert.equal(calls, 0);
});

test('server executor binds literal JSON and strips signed transport previews', async () => {
  const config = { ...createHttpApiConfig(), url: AGENT_BACKEND_ORIGIN + endpoint, method: 'POST', bodyFormat: 'json', body: JSON.stringify({ id_sesion: '{{session_id}}', user_message: '{{user_message}}' }) }, before = structuredClone(config);
  let observed;
  const execute = createAgentApiExecutor({ credentials: { get: async () => assert.fail('auth none needs no credential') }, runtimeId: runtimeA, simulation: true, backendToken: secret, now: () => now, allowedOrigins: new Set([AGENT_BACKEND_ORIGIN]), execute: async (next, options) => {
    const request = prepareHttpRequest(next, options.variables), sent = JSON.parse(request.body), ticket = request.headers[AGENT_CONTEXT_HEADER];
    assert.equal(request.url.pathname, '/api/agentExecute.mjs'); assert.equal(sent.user_message, 'Texto {{sin sustituir}}');
    assert.equal(verifyAgentContext(ticket, sent, secret, { now }).runtimeId, runtimeA); observed = ticket;
    return { ok: true, status: 200, body: { respuesta: 'Hola' }, durationMs: 1, request: { headers: { [AGENT_CONTEXT_HEADER]: ticket } }, preview: ticket };
  } });
  const result = await execute(config, { session_id: body.id_sesion, user_message: 'Texto {{sin sustituir}}' }, { sessionId: body.id_sesion });
  assert.deepEqual(config, before); assert.equal(JSON.stringify(result).includes(observed), false); assert.deepEqual(result.body, { respuesta: 'Hola' });
  await assert.rejects(execute(config, { session_id: 'wrong', user_message: 'Hola' }, { sessionId: body.id_sesion }), /conservar el identificador/u);
});

test('private runtime context is inaccessible to an operator token', async () => {
  let contextReads = 0;
  const handler = createAgentRuntimeHandler({ env: { RESERVATION_IDENTIFICATION_TOKEN: secret }, services: async () => ({ auth: { verifyIdToken: async () => ({ uid: 'operator', firebase: { sign_in_provider: 'password' } }) }, uids: new Set(['operator']), runtime: { load: async () => { contextReads++; return { agentId: 'a', snapshotId: 'fixed', version: 1, revision: 2, workspace: { prompts: catalog('A').prompts } }; } } }) });
  const req = token => ({ method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: { action: 'context', runtimeId: runtimeA } });
  const denied = response(); await handler(req('synthetic-operator-token'), denied); assert.equal(denied.statusCode, 403); assert.equal(contextReads, 0);
  const allowed = response(); await handler(req(secret), allowed); assert.equal(allowed.statusCode, 200); assert.equal(contextReads, 1); assert.equal(allowed.body.prompts[0].rol_principal.contenido, 'A');
});
