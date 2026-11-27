import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createAgentRuntimeStore, AGENT_RUNTIME_COLLECTION, AGENT_RUNTIME_LEASE_MS } from '../lib/studio/agent-runtime-store.mjs';
import { AGENT_PART_BYTES } from '../lib/studio/agents-model.mjs';
import { fixture, KEY, OWNER, PHONE, WORKSPACE } from './agents-fixture.mjs';

function runtime() {
  const app = fixture(); let clock = 1795740000000;
  const store = createAgentRuntimeStore(app.database, KEY, { now: () => clock });
  const values = (extra = {}) => ({ owner: OWNER, agentId: randomUUID(), snapshotId: randomUUID(), version: 1, revision: 1, workspace: structuredClone(WORKSPACE), simulation: true, phoneNumberId: '', from: 'Prueba local', ...extra });
  return { ...app, store, values, advance: milliseconds => { clock += milliseconds; } };
}
const answer = (lease, state = {}) => ({ state, messages: [{ key: 'welcome:hi:0', text: 'Hola desde producción', attachments: [{ type: 'carousel', text: 'Opciones públicas', items: [] }] }], status: 'awaiting_input', userMessage: 'Hola', eventId: lease.eventId });

test('create fija snapshot/prompts una vez; ID productivo determinístico no reemplaza contenido ni origen', async () => {
  const app = runtime(), values = app.values({ runtimeId: randomUUID(), simulation: false, phoneNumberId: PHONE, from: '5491112345678' });
  const first = await app.store.create(values), count = app.commits.length;
  assert.equal((await app.store.create(values)).runtimeId, first.runtimeId); assert.equal(app.commits.length, count);
  const loaded = await app.store.load(first.runtimeId); assert.deepEqual(loaded.workspace, WORKSPACE); assert.equal(loaded.from, values.from);
  assert.deepEqual(loaded.state, {}); assert.deepEqual(loaded.history, []);
  for (const change of [{ workspace: { ...WORKSPACE, prompts: [] } }, { from: '5491199999999' }, { snapshotId: randomUUID() }, { owner: 'another' }]) {
    await assert.rejects(app.store.create({ ...values, ...change }), { status: 409 });
  }
  assert.doesNotMatch(JSON.stringify([...app.records]), /Texto original|Hola desde el agente|5491112345678|Prueba local/u);
});

test('claim bloquea concurrencia, renueva 90s en checkpoint y rechaza lease vencida o reemplazada', async () => {
  const app = runtime(), created = await app.store.create(app.values()), claimed = await app.store.claim(created.runtimeId, 'event-one');
  assert.equal(claimed.duplicate, false); assert.equal(claimed.lease.expiresAt, 1795740000000 + AGENT_RUNTIME_LEASE_MS);
  await assert.rejects(app.store.claim(created.runtimeId, 'event-one'), { status: 409 });
  await assert.rejects(app.store.claim(created.runtimeId, 'event-two'), { status: 409 });
  app.advance(80000); const renewed = await app.store.checkpoint(created.runtimeId, claimed.lease, { processing: { eventId: 'event-one', calling: 'flow:step:0' } });
  assert.equal(renewed.lease.expiresAt, 1795740000000 + 80000 + AGENT_RUNTIME_LEASE_MS);
  app.advance(AGENT_RUNTIME_LEASE_MS + 1);
  await assert.rejects(app.store.checkpoint(created.runtimeId, claimed.lease, {}), { status: 409 });
  const retry = await app.store.claim(created.runtimeId, 'event-one'); assert.notEqual(retry.lease.token, claimed.lease.token);
  await assert.rejects(app.store.complete(created.runtimeId, claimed.lease, answer(claimed.lease)), { status: 409 });
});

test('release conserva checkpoint processing/calling y evento pendiente; no habilita repetir otro POST', async () => {
  const app = runtime(), created = await app.store.create(app.values()), { lease } = await app.store.claim(created.runtimeId, 'event-one');
  const state = { processing: { eventId: 'event-one', calling: 'flow:api:0' }, fixtures: { confidential: 'BODY-PRIVATE-FIXTURE' } };
  await app.store.checkpoint(created.runtimeId, lease, state); assert.equal(await app.store.release(created.runtimeId, lease), true);
  assert.deepEqual((await app.store.load(created.runtimeId)).state, state);
  assert.deepEqual((await app.store.load(created.runtimeId)).history, []);
  await assert.rejects(app.store.claim(created.runtimeId, 'event-two'), { status: 409 });
  const retried = await app.store.claim(created.runtimeId, 'event-one'); assert.ok(retried.lease);
  assert.equal(await app.store.release(created.runtimeId, lease), false);
});

test('complete agrega visible transcript una vez; duplicate devuelve resultado guardado incluso tras otros eventos', async () => {
  const app = runtime(), created = await app.store.create(app.values()), { lease } = await app.store.claim(created.runtimeId, 'event-one');
  const state = { fixtures: { confidential: 'BODY-PRIVATE-FIXTURE' }, lastTurn: { eventId: 'event-one', messages: [], status: 'awaiting_input' } };
  const result = await app.store.complete(created.runtimeId, lease, answer(lease, state));
  assert.deepEqual(await app.store.complete(created.runtimeId, lease, answer(lease, {})), result);
  const duplicate = await app.store.claim(created.runtimeId, 'event-one'); assert.equal(duplicate.duplicate, true); assert.deepEqual(duplicate.result, result);
  let visible = await app.store.messages(created.runtimeId, created.agentId, OWNER);
  assert.deepEqual(visible.map(row => row.role), ['user', 'assistant']); assert.equal(visible[1].attachments[0].type, 'carousel');
  assert.doesNotMatch(JSON.stringify(visible), /fixtures|BODY-PRIVATE|workspace|processing/u);
  const second = await app.store.claim(created.runtimeId, 'event-two'); await app.store.complete(created.runtimeId, second.lease, { ...answer(second.lease, state), userMessage: 'Otra consulta', messages: [{ text: 'Segunda respuesta' }] });
  assert.deepEqual((await app.store.claim(created.runtimeId, 'event-one')).result, result);
  visible = await app.store.messages(created.runtimeId, created.agentId, OWNER); assert.equal(visible.length, 4);
});

test('list y messages aíslan dos agentes/owners sin leer fixtures ni workspace en la lista', async () => {
  const app = runtime(), first = await app.store.create(app.values()), second = await app.store.create(app.values()), foreign = await app.store.create(app.values({ owner: 'foreign' }));
  const count = app.reads.length, list = await app.store.list(first.agentId, OWNER);
  assert.deepEqual(list.map(row => row.runtimeId), [first.runtimeId]); assert.ok(app.reads.slice(count).every(value => !value.includes('/payloads/')));
  assert.doesNotMatch(JSON.stringify(list), /workspace|state|history|fixtures|owner|Prueba local/u);
  assert.deepEqual(await app.store.list(foreign.agentId, OWNER), []);
  await assert.rejects(app.store.messages(first.runtimeId, second.agentId, OWNER), { status: 404 });
  await assert.rejects(app.store.messages(first.runtimeId, first.agentId, 'foreign'), { status: 404 });
});

test('loadContext sólo descifra prompts del snapshot fijo, aunque el estado posterior cambie', async () => {
  const app = runtime(), created = await app.store.create(app.values()), { lease } = await app.store.claim(created.runtimeId, 'event-one');
  await app.store.checkpoint(created.runtimeId, lease, { fixtures: { confidential: 'BODY-PRIVATE-FIXTURE' } });
  const count = app.reads.length, context = await app.store.loadContext(created.runtimeId);
  assert.deepEqual(context.prompts, WORKSPACE.prompts); assert.equal(context.snapshotId, created.snapshotId);
  assert.doesNotMatch(JSON.stringify(context), /BODY-PRIVATE|fixtures|state|history/u);
  assert.equal(app.reads.slice(count).filter(value => /\/payloads\/[^/]+$/u.test(value)).length, 1);
});

test('workspace y estado grande se cifran en chunks <1MiB y datos corruptos fallan cerrados', async () => {
  const app = runtime(), created = await app.store.create(app.values({ workspace: { ...WORKSPACE, filler: 'x'.repeat(950000) } })), { lease } = await app.store.claim(created.runtimeId, 'event-one');
  await app.store.checkpoint(created.runtimeId, lease, { filler: 'y'.repeat(950000) });
  assert.ok([...app.records].filter(([path]) => path.includes('/parts/')).every(([, part]) => part.ciphertext.length <= AGENT_PART_BYTES));
  assert.equal((await app.store.load(created.runtimeId)).state.filler.length, 950000);
  const base = app.records.get(`${AGENT_RUNTIME_COLLECTION}/${created.runtimeId}`), partPath = `${AGENT_RUNTIME_COLLECTION}/${created.runtimeId}/payloads/${base.statePointer.id}/parts/001`;
  app.records.get(partPath).ciphertext[0] ^= 1;
  await assert.rejects(app.store.load(created.runtimeId), { status: 409 });
});

test('Firestore puede reordenar mapas sin invalidar hash/AAD; intercambiar chunks entre sesiones sí falla', async () => {
  const app = runtime(), created = await app.store.create(app.values()), other = await app.store.create(app.values());
  function sorted(value) {
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return value;
    if (Array.isArray(value)) return value.map(sorted);
    return Object.fromEntries(Object.keys(value).sort().map(name => [name, sorted(value[name])]));
  }
  for (const [path, value] of app.records) app.records.set(path, sorted(value));
  assert.deepEqual((await app.store.load(created.runtimeId)).workspace, WORKSPACE);
  const base = app.records.get(`${AGENT_RUNTIME_COLLECTION}/${created.runtimeId}`), alternate = app.records.get(`${AGENT_RUNTIME_COLLECTION}/${other.runtimeId}`);
  const from = `${AGENT_RUNTIME_COLLECTION}/${other.runtimeId}/payloads/${alternate.statePointer.id}/parts/000`;
  const to = `${AGENT_RUNTIME_COLLECTION}/${created.runtimeId}/payloads/${base.statePointer.id}/parts/000`;
  app.records.set(to, structuredClone(app.records.get(from)));
  await assert.rejects(app.store.load(created.runtimeId), { status: 409 });
});

test('ninguna credencial de configuración se guarda en estado, y un resultado de otro evento no libera la lease', async () => {
  const app = runtime(), created = await app.store.create(app.values()), { lease } = await app.store.claim(created.runtimeId, 'event-one'), count = app.commits.length;
  await assert.rejects(app.store.checkpoint(created.runtimeId, lease, { request: { headers: { authorization: 'Bearer private-secret' } } }), { status: 400 });
  await assert.rejects(app.store.complete(created.runtimeId, lease, { ...answer(lease), eventId: 'event-two' }), { status: 400 });
  assert.equal(app.commits.length, count); assert.deepEqual((await app.store.load(created.runtimeId)).state, {});
});

test('complete cifra y conserva handoff NR limitado en ledger y replay; extras privados no se guardan', async()=>{
  const app=runtime(),created=await app.store.create(app.values()),{lease}=await app.store.claim(created.runtimeId,'commercial');
  const handoff={reason:'pending_management',newReservation:{stage:'commercial',data:{nombre:'Prueba Comercial',checkin:'12/12/2026',checkout:'14/12/2026',zona:'Centro',personas:2},propertyId:'100',unitId:'12511',properties:[{id:'100',nombre:'Urbana 440'}],units:[{id:'12511',nombre:'Studio 103',totalRate:'87.00'}]}};
  const state={lastTurn:{eventId:'commercial',messages:[],status:'awaiting_input',handoff}};
  const result=await app.store.complete(created.runtimeId,lease,{...answer(lease,state),handoff});
  assert.deepEqual(result.handoff,handoff);assert.deepEqual((await app.store.claim(created.runtimeId,'commercial')).result.handoff,handoff);
  assert.deepEqual((await app.store.load(created.runtimeId)).state.lastTurn.handoff,handoff);
  assert.doesNotMatch(JSON.stringify([...app.records]),/Prueba Comercial|Studio 103|pending_management/u);
  const next=await app.store.claim(created.runtimeId,'invalid-handoff'),count=app.commits.length,invalid=structuredClone(handoff);invalid.newReservation.units[0].api_key='private-key';
  await assert.rejects(app.store.complete(created.runtimeId,next.lease,{...answer(next.lease),handoff:invalid}),error=>error.code==='INVALID_AGENT_HANDOFF');assert.equal(app.commits.length,count);
});
