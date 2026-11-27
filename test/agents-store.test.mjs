import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AGENTS_COLLECTION, AGENT_SNAPSHOTS_COLLECTION, AGENT_CHANNELS_COLLECTION, legacyAgentId } from '../lib/studio/agents-store.mjs';
import { MAX_AGENT_BYTES, AGENT_PART_BYTES } from '../lib/studio/agents-model.mjs';
import { fixture, OWNER, PHONE, WORKSPACE, input } from './agents-fixture.mjs';

test('create v1/r1 y dos agentes con mismos IDs internos mantienen recursos y propietarios aislados', async () => {
  const app = fixture(), first = await app.store.create(input(), OWNER), second = await app.store.create(input('Agente B'), OWNER), other = await app.store.create(input('Ajeno'), 'other');
  assert.equal(first.draftVersion, 1); assert.equal(first.draftRevision, 1); assert.equal(first.production, null);
  assert.notEqual(first.id, second.id); assert.deepEqual(first.workspace, WORKSPACE);
  assert.deepEqual((await app.store.list(OWNER)).map(row => row.id).sort(), [first.id, second.id].sort());
  for (const method of ['load', 'history']) await assert.rejects(app.store[method](other.id, OWNER), { status: 404 });
  await assert.rejects(app.store.load(first.id, 'other'), { status: 404 });
  assert.doesNotMatch(JSON.stringify(await app.store.list(OWNER)), /workspace|owner|ciphertext|Ajeno/u);
  const rows = [...app.records].filter(([path]) => path.includes('/parts/'));
  assert.ok(rows.length); assert.doesNotMatch(JSON.stringify(rows), /Texto original|Espacios intactos|Hola desde/u);
});

test('save hace CAS: dos sesiones no se pisan, y el contenido original queda inmutable', async () => {
  const app = fixture(), agent = await app.store.create(input(), OWNER), original = await app.store.history(agent.id, OWNER), initial = await app.store.loadSnapshot(agent.id, original[0].id, OWNER);
  const results = await Promise.allSettled(['Uno', 'Dos'].map(name => app.store.save(agent.id, { expectedRevision: 1, name }, OWNER)));
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
  assert.equal(results.find(row => row.status === 'rejected').reason.status, 409);
  const saved = await app.store.load(agent.id, OWNER); assert.equal(saved.draftRevision, 2); assert.equal(saved.draftVersion, 1);
  assert.deepEqual((await app.store.loadSnapshot(agent.id, original[0].id, OWNER)).workspace, initial.workspace);
  await assert.rejects(app.store.save(agent.id, { expectedRevision: 1, workspace: WORKSPACE }, OWNER), { status: 409 });
  await assert.rejects(app.store.save(agent.id, { workspace: WORKSPACE }, OWNER), { status: 400 });
});

test('new_version archiva todo lo guardado y copia a la siguiente versión sin riesgo CAS ABA', async () => {
  const app = fixture(), created = await app.store.create(input(), OWNER);
  const first = await app.store.save(created.id, { expectedRevision: 1, workspace: { ...WORKSPACE, extra: { unchanged: 'preservar' } } }, OWNER);
  const next = await app.store.newVersion(first.id, { expectedRevision: 2, workspace: { flows: [] } }, OWNER);
  assert.equal(next.draftVersion, 2); assert.equal(next.draftRevision, 3); assert.deepEqual(next.workspace, first.workspace);
  const history = await app.store.history(first.id, OWNER), archive = history.find(row => row.kind === 'version');
  assert.equal(archive.version, 1); assert.equal(archive.revision, 2);
  assert.deepEqual((await app.store.loadSnapshot(first.id, archive.id, OWNER)).workspace, first.workspace);
  await assert.rejects(app.store.save(first.id, { expectedRevision: 1, name: 'Obsoleto' }, OWNER), { status: 409 });
});

test('implement publica exactamente el guardado y save/new_version no alteran producción ni su canal', async () => {
  const app = fixture(), first = await app.store.create(input(), OWNER);
  const deployed = await app.store.implement(first.id, { expectedRevision: 1, workspace: { injected: true } }, OWNER);
  assert.equal(deployed.draftRevision, 1); assert.equal(deployed.production.version, 1);
  const published = await app.store.loadPublishedAgent(PHONE);
  assert.equal(published.agentId, first.id); assert.equal(published.owner, OWNER); assert.deepEqual(published.workspace, WORKSPACE);
  const snapshotBefore = structuredClone(app.records.get(`${AGENT_SNAPSHOTS_COLLECTION}/${deployed.production.snapshotId}`));
  const changed = await app.store.save(first.id, { expectedRevision: 1, name: 'Nuevo borrador', workspace: { ...WORKSPACE, customMetadata: { changed: true } } }, OWNER);
  await app.store.newVersion(first.id, { expectedRevision: changed.draftRevision }, OWNER);
  assert.deepEqual((await app.store.loadPublishedAgent(PHONE)).workspace, WORKSPACE);
  assert.equal((await app.store.loadPublishedAgent(PHONE)).name, first.name);
  assert.deepEqual(app.records.get(`${AGENT_SNAPSHOTS_COLLECTION}/${deployed.production.snapshotId}`), snapshotBefore);
  await assert.rejects(app.store.loadSnapshot(first.id, deployed.production.snapshotId, 'another'), { status: 404 });
});

test('exclusividad de número se decide atómicamente entre agentes; canal anterior se libera al publicar el cambio', async () => {
  const app = fixture(), a = await app.store.create(input('A'), OWNER), b = await app.store.create(input('B'), OWNER);
  const outcomes = await Promise.allSettled([a, b].map(agent => app.store.implement(agent.id, { expectedRevision: 1 }, OWNER)));
  assert.equal(outcomes.filter(row => row.status === 'fulfilled').length, 1); assert.equal(outcomes.find(row => row.status === 'rejected').reason.status, 409);
  const winner = outcomes.find(row => row.status === 'fulfilled').value, loser = winner.id === a.id ? b : a;
  const newPhone = '987654321098765';
  const draft = await app.store.save(winner.id, { expectedRevision: 1, whatsapp: { phoneNumberId: newPhone, displayPhoneNumber: '' } }, OWNER);
  assert.equal((await app.store.loadPublishedAgent(PHONE)).agentId, winner.id); assert.equal(await app.store.loadPublishedAgent(newPhone), null);
  await app.store.implement(winner.id, { expectedRevision: draft.draftRevision }, OWNER);
  assert.equal(await app.store.loadPublishedAgent(PHONE), null); assert.equal((await app.store.loadPublishedAgent(newPhone)).agentId, winner.id);
  await app.store.implement(loser.id, { expectedRevision: 1 }, OWNER);
  assert.equal((await app.store.loadPublishedAgent(PHONE)).agentId, loser.id);
});

test('sin teléfono válido no implementa ni inventa conexión Meta; el borrador sigue permitido', async () => {
  const app = fixture(), created = await app.store.create(input('Sin canal', { phoneNumberId: '', displayPhoneNumber: '' }), OWNER);
  const count = app.commits.length;
  await assert.rejects(app.store.implement(created.id, { expectedRevision: 1 }, OWNER), { status: 400 });
  assert.equal((await app.store.load(created.id, OWNER)).production, null); assert.equal(app.commits.length, count);
  assert.equal([...app.records.keys()].filter(key => key.startsWith(AGENT_CHANNELS_COLLECTION + '/')).length, 0);
  await assert.rejects(app.store.loadPublishedAgent('not-a-phone'), { status: 400 });
});

test('importación legacy es explícita, idempotente por owner y preserva contenido/IDs globales sin escribirlos', async () => {
  const app = fixture(), normal = await app.store.create({ name: 'Vacío' }, OWNER);
  assert.deepEqual(normal.workspace, { flows: [], genericApis: [], prompts: [] }); assert.equal(app.legacyReads, 0);
  const values = { ...input('Osvaldo'), importLegacyPrompts: true, workspace: { ...WORKSPACE, prompts: [{ id: 'CLIENT_OVERRIDE' }] } };
  const [a, b] = await Promise.all([app.store.create(values, OWNER), app.store.create({ ...values, name: 'No pisar' }, OWNER)]);
  assert.equal(a.id, b.id); assert.equal(a.id, legacyAgentId(OWNER)); assert.deepEqual(a.workspace.prompts, WORKSPACE.prompts);
  assert.deepEqual(b, a); assert.notEqual(legacyAgentId('another'), a.id);
  const changed = await app.store.save(a.id, { expectedRevision: 1, name: 'Mi Osvaldo editado' }, OWNER);
  assert.equal((await app.store.create(values, OWNER)).name, changed.name);
  assert.ok([...app.records.keys()].every(name => name.startsWith('studio_agent')));
  await assert.rejects(app.store.save(a.id, { expectedRevision: 2, importLegacyPrompts: true }, OWNER), { status: 400 });
});

test('snapshots grandes usan chunks menores a1MiB y detectan alteración, ausencia e intercambio entre agentes', async () => {
  const app = fixture(), first = await app.store.create({ ...input(), workspace: { ...WORKSPACE, padding: 'x'.repeat(950000) } }, OWNER), other = await app.store.create(input('Otro'), OWNER);
  const history = await app.store.history(first.id, OWNER), snapshot = history[0], ref = `${AGENT_SNAPSHOTS_COLLECTION}/${snapshot.id}`;
  assert.ok(snapshot.parts >= 3); assert.ok([...app.records].filter(([path]) => path.startsWith(ref + '/parts/')).every(([, row]) => row.ciphertext.length <= AGENT_PART_BYTES));
  assert.equal((await app.store.load(first.id, OWNER)).workspace.padding.length, 950000);
  await assert.rejects(app.store.loadSnapshot(other.id, snapshot.id, OWNER), { status: 404 });
  const original = structuredClone(app.records.get(`${ref}/parts/000`));
  app.records.get(`${ref}/parts/000`).ciphertext[0] ^= 1;
  await assert.rejects(app.store.load(first.id, OWNER), { status: 409 });
  app.records.set(`${ref}/parts/000`, original); app.records.delete(`${ref}/parts/001`);
  await assert.rejects(app.store.load(first.id, OWNER), { status: 409 });
});

test('sólo importación legacy vacía usa plantilla actual; alta normal sigue vacía y jamás se publica sola', async () => {
  let defaults = 0;
  const app = fixture({ createLegacyWorkspace: () => { defaults++; return structuredClone(WORKSPACE); } });
  const ordinary = await app.store.create({ name: 'Nuevo' }, OWNER);
  assert.equal(defaults, 0); assert.deepEqual(ordinary.workspace.flows, []); assert.equal(ordinary.production, null);
  const imported = await app.store.create({ name: 'Osvaldo', importLegacyPrompts: true }, OWNER);
  assert.equal(defaults, 1); assert.deepEqual(imported.workspace, WORKSPACE); assert.equal(imported.production, null);
  assert.equal(imported.whatsapp.phoneNumberId, '');
});

test('nueva versión grande archiva referencia autenticada sin duplicar payload ni superar commit10MiB', async () => {
  const app = fixture(), workspace = { ...WORKSPACE, padding: 'x'.repeat(5500000) };
  const created = await app.store.create({ ...input(), workspace }, OWNER), original = (await app.store.history(created.id, OWNER))[0];
  const next = await app.store.newVersion(created.id, { expectedRevision: 1 }, OWNER), commit = app.commits.at(-1);
  const bytesWritten = commit.reduce((total, write) => total + (write.value?.ciphertext?.length || Buffer.byteLength(JSON.stringify(write.value))), 0);
  assert.ok(bytesWritten < 6 * 1024 * 1024); assert.equal(next.draftVersion, 2);
  const archive = (await app.store.history(created.id, OWNER)).find(row => row.kind === 'version');
  assert.equal((await app.store.loadSnapshot(created.id, archive.id, OWNER)).workspace.padding.length, 5500000);
  const path = `${AGENT_SNAPSHOTS_COLLECTION}/${archive.id}`, stored = app.records.get(path);
  assert.equal(stored.sourceSnapshotId, original.id); assert.ok(stored.archiveProof);
  assert.equal([...app.records.keys()].filter(name => name.startsWith(path + '/parts/')).length, 0);
  stored.archiveProof = '0'.repeat(64);
  await assert.rejects(app.store.loadSnapshot(created.id, archive.id, OWNER), { status: 409 });
});

test('no publica flujos vacíos, entrada inexistente, transiciones rotas ni operaciones locales no soportadas', async () => {
  for (const workspace of [
    { flows: [], genericApis: [], prompts: [] }, { ...WORKSPACE, entryFlowId: 'missing' },
    { ...WORKSPACE, flows: [{ ...WORKSPACE.flows[0], steps: [{ ...WORKSPACE.flows[0].steps[0], defaultNextStepId: 'missing' }] }] },
    { ...WORKSPACE, flows: [{ ...WORKSPACE.flows[0], steps: [{ ...WORKSPACE.flows[0].steps[0], type: 'api', operation: 'arbitrary-command' }] }] },
  ]) {
    const app = fixture(), created = await app.store.create({ ...input(), workspace }, OWNER), commits = app.commits.length;
    await assert.rejects(app.store.implement(created.id, { expectedRevision: 1 }, OWNER), { status: 400 });
    assert.equal(app.commits.length, commits); assert.equal((await app.store.load(created.id, OWNER)).production, null);
  }
});

test('URL, credenciales y JSON inválidos se rechazan antes de escribir; referencias válidas se conservan', async () => {
  const unsafe = [{ token: 'literal-secret' }, { body: '{"password":"literal-secret"}' }, { request: { url: 'https://user:secret@api.example.com' } },
    { imageUrl: 'http://localhost/private' }, { key: 'Authorization', value: 'Bearer literal-secret' }, { credentialId: 'not-a-uuid' }, { url: 'https://api.example.com?api_key=literal-secret' }];
  for (const value of unsafe) {
    const app = fixture(); await assert.rejects(app.store.create({ ...input(), workspace: { ...WORKSPACE, unsafe: value } }, OWNER), { status: 400 }); assert.equal(app.records.size, 0);
  }
  const app = fixture(), values = { credentialId: randomUUID(), token: '{{api_token}}', headers: [{ key: 'Authorization', value: 'Bearer {{api_token}}' }] };
  const created = await app.store.create({ ...input(), workspace: { ...WORKSPACE, references: values } }, OWNER);
  assert.deepEqual(created.workspace.references, values);
  await assert.rejects(app.store.create({ ...input(), workspace: { ...WORKSPACE, padding: 'x'.repeat(MAX_AGENT_BYTES) } }, OWNER), { status: 413 });
});

test('lectura publicada falla cerrada si canal/puntero o snapshot no coinciden', async () => {
  const app = fixture(), created = await app.store.create(input(), OWNER), deployed = await app.store.implement(created.id, { expectedRevision: 1 }, OWNER);
  app.records.get(`${AGENT_CHANNELS_COLLECTION}/${PHONE}`).revision++;
  await assert.rejects(app.store.loadPublishedAgent(PHONE), { status: 409 });
  app.records.get(`${AGENT_CHANNELS_COLLECTION}/${PHONE}`).revision--;
  app.records.get(`${AGENTS_COLLECTION}/${created.id}`).production.snapshotId = randomUUID();
  await assert.rejects(app.store.loadPublishedAgent(PHONE), { status: 409 });
  assert.ok(deployed.production.snapshotId);
});
