import test from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT, PROJECTS, PREFIX, POLICY, PUBLIC_FIELDS, READ_FIELDS, GALLERY_POLICY, preparePlan, applyPlan, verifyPlan, rollbackPlan, projectPrefix,
  planHash, validateInput, validatePath, validateFields, validateGallery, createCatalogTransport, commitWrites } from '../tools/import-airbnb-catalog.mjs';
import { encodeValue, decodeValue } from '../tools/import-airbnb-property-knowledge.mjs';

const PATH = 'propiedades/100/departamentos/12511';
const OTHER = 'propiedades/100/departamentos/12514';
const now = '2026-11-26T10:00:00.000Z';
const listingId = '123456789012345678';
const photo = index => ({ tag: ['Living', 'Dormitorio', 'Cocina', 'Baño'][index], url: `https://a0.muscache.com/im/pictures/unit103/photo-${index}.jpg?im_w=1200` });
const existingGallery = Array.from({ length: 6 }, (_, index) => ({ tag: index ? null : 'principal', url: `https://firebasestorage.googleapis.com/v0/b/public-images/o/photo-${index}.jpg?alt=media&token=public-image-${index}` }));
const target = (relative = PATH, id = listingId, nombre = 'Studio Senior 103 440') => ({ path: relative, nombre, idAirbnb: id,
  url: `https://www.airbnb.com.ar/hosting/listings/editor/${id}/details/photo-tour`, confirmedMapping: true,
  matchingEvidence: 'Coinciden el edificio, el código de la unidad y el título observados en la pantalla del anuncio.', observedAt: now,
  fields: { descripcion_breve: 'Studio amplio con balcón.', descripcion_corta: 'Studio con cocina equipada y vista a la ciudad.',
    descripcion: 'Alojamiento con cocina equipada, balcón y espacio para descansar.', caracteristicas: { Ambientes: 1, Vista: 'Ciudad' },
    galeria: [0, 1, 2, 3].map(photo) } });
const input = (targets, project = PROJECT) => ({ project, targetInventory: { project, sha256: 'a'.repeat(64), paths: [PATH, OTHER] }, observedAt: now, targets: targets || [target()] });
function memoryTransport(project = PROJECT) {
  const prefix = projectPrefix(project);
  const documents = new Map([[PATH, { name: prefix + PATH, updateTime: '2026-11-25T12:00:00.000Z', fields: {
    nombre: 'Studio Senior 103 440', descripcion: null, caracteristicas: { Capacidad: '4', WiFi: true }, galeria: structuredClone(existingGallery),
    api_key: 'PRIVATE-CREDENTIAL-NEVER-READ', chatbot_rate: 'private-rate', reservas: { untouched: true },
  } }], [OTHER, { name: prefix + OTHER, updateTime: '2026-11-25T12:01:00.000Z', fields: {
    nombre: 'Studio 104 440', descripcion: 'Descripción previa.', galeria: [], private_key: 'PRIVATE-CREDENTIAL-NEVER-READ',
  } }]]);
  const commits = [], reads = [];
  let revision = 0;
  return { project, documents, commits, reads,
    async read(relative) {
      reads.push(relative); const doc = documents.get(relative);
      return doc ? { name: doc.name, updateTime: doc.updateTime, fields: Object.fromEntries(Object.entries(doc.fields).filter(([key]) => READ_FIELDS.includes(key)).map(([key, value]) => [key, structuredClone(value)])) } : null;
    },
    async commit(writes) {
      for (const write of writes) assert.equal(documents.get(write.update.name.slice(prefix.length)).updateTime, write.currentDocument.updateTime, 'atomic CAS');
      commits.push(structuredClone(writes));
      for (const write of writes) {
        const doc = documents.get(write.update.name.slice(prefix.length));
        for (const key of write.updateMask.fieldPaths) {
          if (Object.hasOwn(write.update.fields, key)) doc.fields[key] = decodeValue(write.update.fields[key]); else delete doc.fields[key];
        }
        doc.updateTime = `2026-11-26T11:00:${String(++revision).padStart(2, '0')}.000Z`;
      }
      return { writeResults: writes.map(write => ({ updateTime: documents.get(write.update.name.slice(prefix.length)).updateTime })) };
    },
  };
}
const plan = (content, transport) => preparePlan(content, transport, { now: () => now });

test('the audited existing airbnb-803 ID retains inventory, identity and CAS guards and rejects traversal', async () => {
  const relative = 'propiedades/100/departamentos/airbnb-803', api = memoryTransport();
  assert.deepEqual(validatePath(relative), { path: relative, kind: 'unit', propertyId: '100', unitId: 'airbnb-803' });
  for (const bad of ['propiedades/100/departamentos/../airbnb-803', 'propiedades/100/departamentos/airbnb-803/extra', 'propiedades/100/departamentos/%2e%2e', 'propiedades/100/departamentos/airbnb-804', 'propiedades/../departamentos/airbnb-803']) assert.throws(() => validatePath(bad));
  const doc = structuredClone(api.documents.get(PATH)); doc.name = PREFIX + relative; doc.fields.nombre = 'Departamento 803 440'; api.documents.set(relative, doc);
  const content = input([target(relative, listingId, doc.fields.nombre)]);
  await assert.rejects(plan(content, api), /inventario/u);
  assert.equal(api.reads.length, 0);
  content.targetInventory.paths.push(relative);
  const prepared = await plan(content, api), size = api.documents.size;
  const result = await applyPlan(prepared, api);
  assert.equal(result.writtenDocuments, 1); assert.equal(api.documents.size, size);
  assert.equal(api.commits[0][0].update.name, PREFIX + relative);
  assert.equal(api.commits[0][0].currentDocument.updateTime, prepared.entries[0].expectedUpdateTime);
  assert.equal(api.documents.get(relative).fields.nombre, 'Departamento 803 440');
});

test('preparation backs up only public fields, preserves six previous photos and records the exact observed mapping', async () => {
  const api = memoryTransport(), before = structuredClone(api.documents), prepared = await plan(input(), api);
  assert.equal(prepared.policy, POLICY); assert.equal(prepared.galleryPolicy, GALLERY_POLICY);
  assert.deepEqual(api.documents, before); assert.equal(api.commits.length, 0);
  assert.equal(prepared.mapping[0].path, PATH); assert.equal(prepared.mapping[0].idAirbnb, listingId);
  assert.ok(prepared.mapping[0].url.endsWith('/details/photo-tour')); assert.equal(prepared.mapping[0].confirmedMapping, true);
  assert.deepEqual(prepared.entries[0].before.fields.galeria, existingGallery);
  assert.deepEqual(prepared.entries[0].after.galeria, [0, 1, 2, 3].map(photo));
  assert.ok(prepared.entries[0].warnings.some(warning => warning.previousCount === 6 && warning.selectedCount === 4 && warning.originalsBackedUp));
  assert.equal(JSON.stringify(prepared).includes('PRIVATE-CREDENTIAL'), false);
  assert.equal(JSON.stringify(prepared).includes('chatbot_rate'), false);
  assert.deepEqual(prepared.entries[0].after.caracteristicas, { Capacidad: '4', WiFi: true, Ambientes: 1, Vista: 'Ciudad' });
});

test('only confirmed mappings are read or written, and an entirely ambiguous input remains an auditable no-op', async () => {
  const api = memoryTransport(), ambiguous = { ...target(OTHER, '987654321012345678', 'Studio 104 440'), confirmedMapping: false, fields: { api_key: 'not-imported' } };
  const prepared = await plan(input([target(), ambiguous]), api);
  assert.deepEqual(api.reads, [PATH]); assert.equal(prepared.entries.length, 1); assert.equal(prepared.skipped.length, 1);
  assert.equal(prepared.skipped[0].path, OTHER); assert.equal(prepared.skipped[0].reason, 'mapping_not_confirmed');
  assert.equal(JSON.stringify(prepared).includes('not-imported'), false);
  const emptyApi = memoryTransport(), empty = await plan(input([ambiguous]), emptyApi);
  assert.equal(empty.entries.length, 0); assert.deepEqual(emptyApi.reads, []);
  const result = await applyPlan(empty, emptyApi); assert.equal(result.writtenDocuments, 0); assert.equal(emptyApi.commits.length, 0);
});

test('the batch commits once with exact masks and CAS, preserves private fields, and reapplying is idempotent', async () => {
  const api = memoryTransport(), prepared = await plan(input([target(), target(OTHER, '987654321012345678', 'Studio 104 440')]), api);
  const result = await applyPlan(prepared, api);
  assert.equal(result.writtenDocuments, 2); assert.equal(api.commits.length, 1); assert.equal(api.commits[0].length, 2);
  for (const write of api.commits[0]) {
    assert.ok(write.updateMask.fieldPaths.every(field => PUBLIC_FIELDS.includes(field)));
    assert.deepEqual(Object.keys(write.update.fields).sort(), [...write.updateMask.fieldPaths].sort());
    assert.ok(write.currentDocument.updateTime);
    assert.equal(Object.hasOwn(write.update.fields, 'nombre'), false);
    assert.equal(Object.hasOwn(write.update.fields, 'idAirbnb'), false);
  }
  assert.equal(api.documents.get(PATH).fields.api_key, 'PRIVATE-CREDENTIAL-NEVER-READ');
  assert.deepEqual(api.documents.get(PATH).fields.reservas, { untouched: true });
  assert.equal((await verifyPlan(prepared, api)).length, 2);
  assert.equal((await applyPlan(prepared, api)).writtenDocuments, 0); assert.equal(api.commits.length, 1);
});

test('a concurrency conflict in the last document blocks the complete batch before any write', async () => {
  const api = memoryTransport(), prepared = await plan(input([target(), target(OTHER, '987654321012345678', 'Studio 104 440')]), api);
  api.documents.get(OTHER).updateTime = '2026-11-26T10:01:00Z';
  const first = structuredClone(api.documents.get(PATH));
  await assert.rejects(applyPlan(prepared, api), /cambió/u);
  assert.equal(api.commits.length, 0); assert.deepEqual(api.documents.get(PATH), first);
});

test('a race after preflight still rejects the atomic CAS commit without modifying the first document', async () => {
  const api = memoryTransport(), prepared = await plan(input([target(), target(OTHER, '987654321012345678', 'Studio 104 440')]), api);
  const commit = api.commit.bind(api), first = structuredClone(api.documents.get(PATH));
  api.commit = writes => { api.documents.get(OTHER).updateTime = '2026-11-26T10:02:00Z'; return commit(writes); };
  await assert.rejects(applyPlan(prepared, api), /atomic CAS/u);
  assert.equal(api.commits.length, 0); assert.deepEqual(api.documents.get(PATH), first);
});

test('rollback restores every previous image and removes previously absent managed fields with its own CAS', async () => {
  const api = memoryTransport(), original = structuredClone(api.documents.get(PATH)), prepared = await plan(input(), api);
  const result = await applyPlan(prepared, api), receipt = { planHash: planHash(prepared), result };
  assert.equal(api.documents.get(PATH).fields.galeria.length, 4);
  const restored = await rollbackPlan(prepared, receipt, api);
  assert.equal(restored.restoredDocuments, 1); assert.deepEqual(api.documents.get(PATH).fields, original.fields);
  assert.equal(api.commits.length, 2); assert.equal(Object.hasOwn(api.commits[1][0].update.fields, 'descripcion_breve'), false);
  assert.ok(api.commits[1][0].updateMask.fieldPaths.includes('descripcion_breve'));
  assert.equal((await rollbackPlan(prepared, receipt, api)).alreadyRestored, 1); assert.equal(api.commits.length, 2);
});

test('rollback refuses concurrent public or private changes rather than overwriting a newer document', async () => {
  const api = memoryTransport(), prepared = await plan(input(), api), result = await applyPlan(prepared, api);
  api.documents.get(PATH).updateTime = '2026-11-26T12:00:00Z'; api.documents.get(PATH).fields.api_key = 'new-private-value';
  await assert.rejects(rollbackPlan(prepared, { planHash: planHash(prepared), result }, api), /cambió/u);
  assert.equal(api.commits.length, 1); assert.equal(api.documents.get(PATH).fields.api_key, 'new-private-value');
});

test('tampered plans, mappings, backups, or unrelated collection paths are rejected', async () => {
  const api = memoryTransport(), prepared = await plan(input(), api);
  for (const change of [value => { value.entries[0].after.descripcion = 'Manipulada'; }, value => { value.mapping[0].idAirbnb = '999'; },
    value => { value.entries[0].before.fields.api_key = 'secret'; }, value => { value.input.targets[0].path = 'usuarios/123'; }]) {
    const altered = structuredClone(prepared); change(altered);
    await assert.rejects(applyPlan(altered, api)); assert.equal(api.commits.length, 0);
  }
  for (const relative of ['usuarios/123', 'Reservas/123', 'configuracion_prompts_IA/HANDLER1', 'propiedades/100/../101', 'propiedades/100/departamentos/1/extra']) assert.throws(() => validatePath(relative));
});

test('new photos require four distinct observed Airbnb CDN images and never invent storage paths', () => {
  assert.equal(validateGallery([0, 1, 2, 3].map(index => photo(index).url)).length, 4);
  for (const gallery of [[photo(0)], [photo(0), photo(1), photo(2), { ...photo(0), url: photo(0).url.replace('1200', '640') }],
    [photo(0), photo(1), photo(2), { ...photo(3), url: 'https://example.com/fake.jpg' }],
    [photo(0), photo(1), photo(2), { ...photo(3), storagePath: 'invented/path' }],
    [photo(0), photo(1), photo(2), { ...photo(3), url: photo(3).url + '&token=private' }]]) assert.throws(() => validateGallery(gallery));
});

test('public scope validation rejects credentials, mismatched listing identities and unverified targets before reads', async () => {
  for (const fields of [{ nombre: 'Renamed' }, { api_key: 'private' }, { descripcion: 'La contraseña es privada.' }, { caracteristicas: { WiFi: { password: 'private' } } }, { reservas: [] }]) assert.throws(() => validateFields(fields));
  for (const altered of [{ ...target(), url: 'https://www.airbnb.com/rooms/987654321012345678' }, { ...target(), mappingStatus: 'confirmed', confirmedMapping: false }]) assert.throws(() => validateInput(input([altered])));
  assert.throws(() => validateInput({ ...input(), project: 'chatbot-viproomer' }));
  assert.throws(() => validateInput(input([target(), target(OTHER, listingId, 'Studio 104 440')])));
  const api = memoryTransport(); api.documents.get(PATH).fields.caracteristicas.WiFi = { password: 'PRIVATE' };
  await assert.rejects(plan(input(), api), /privada/u); assert.equal(api.commits.length, 0);
});

test('Firestore transport requests a strict public mask and validates each commit independently', async () => {
  const calls = [], before = { name: PREFIX + PATH, updateTime: '2026-11-25T12:00:00Z', fields: { nombre: { stringValue: 'Studio Senior 103 440' } } };
  const transport = createCatalogTransport('fixture-auth-token', async (url, options) => { calls.push({ url, options }); return Response.json(before); });
  await transport.read(PATH);
  assert.deepEqual(new URL(calls[0].url).searchParams.getAll('mask.fieldPaths'), READ_FIELDS);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer fixture-auth-token');
  assert.equal(calls[0].options.redirect, 'error');
  const prepared = await plan(input(), memoryTransport()), writes = commitWrites(prepared.entries);
  await transport.commit(writes);
  assert.ok(calls[1].url.endsWith('/documents:commit'));
  assert.deepEqual(JSON.parse(calls[1].options.body).writes, writes);
  const invalid = structuredClone(writes); invalid[0].updateMask.fieldPaths.push('api_key'); invalid[0].update.fields.api_key = encodeValue('private');
  await assert.rejects(transport.commit(invalid), /máscara/u);
  await assert.rejects(transport.read('usuarios/123'), /fuera/u);
  assert.equal(JSON.stringify(prepared).includes('fixture-auth-token'), false);
});

test('the explicit target inventory binds project, artifact hash and document scope before any catalog read', async () => {
  for (const change of [value => { delete value.targetInventory; }, value => { value.targetInventory.project = 'chatbot-viproomer'; },
    value => { value.targetInventory.sha256 = 'not-a-hash'; }, value => { value.targetInventory.paths = [OTHER]; }]) {
    const content = input(); change(content); const api = memoryTransport();
    await assert.rejects(plan(content, api), /inventario|manifiesto/u);
    assert.deepEqual(api.reads, []); assert.equal(api.commits.length, 0);
  }
  const prepared = await plan(input(), memoryTransport());
  assert.deepEqual(prepared.input.targetInventory, input().targetInventory);
});

test('Hosts and chatbot mirrors use separate explicit project plans, inventories, CAS versions and receipts', async () => {
  assert.deepEqual(PROJECTS, ['gestion-reservas-viproomer', 'chatbot-viproomer']);
  const hosts = memoryTransport(), bot = memoryTransport('chatbot-viproomer');
  const hostPlan = await plan(input(), hosts), botPlan = await plan(input(undefined, bot.project), bot);
  assert.equal(hostPlan.project, hosts.project); assert.equal(botPlan.project, bot.project);
  assert.equal(botPlan.entries[0].before.name, projectPrefix(bot.project) + PATH);
  assert.notEqual(planHash(hostPlan), planHash(botPlan));
  await applyPlan(hostPlan, hosts); const result = await applyPlan(botPlan, bot);
  assert.ok(hosts.commits[0][0].update.name.startsWith(projectPrefix(hosts.project)));
  assert.ok(bot.commits[0][0].update.name.startsWith(projectPrefix(bot.project)));
  await assert.rejects(applyPlan(botPlan, hosts), /proyecto/u);
  assert.throws(() => commitWrites(botPlan.entries), /proyectos/u);
  assert.deepEqual(commitWrites(botPlan.entries, { project: bot.project }), bot.commits[0]);
  await assert.rejects(rollbackPlan(botPlan, { planHash: planHash(hostPlan), result }, bot), /recibo/u);
});

test('third projects, mismatched inventories and foreign-project read responses are rejected before writes', async () => {
  const invalid = input(); invalid.project = 'unrelated-project'; invalid.targetInventory.project = 'unrelated-project';
  assert.throws(() => validateInput(invalid), /proyecto/u);
  assert.throws(() => createCatalogTransport('fixture-token', async () => { throw new Error('must not fetch'); }, { project: 'unrelated-project' }), /Proyecto/u);
  const mismatch = input(undefined, 'chatbot-viproomer'); mismatch.targetInventory.project = PROJECT;
  const bot = memoryTransport('chatbot-viproomer'); await assert.rejects(plan(mismatch, bot), /inventario/u); assert.deepEqual(bot.reads, []);
  const foreign = createCatalogTransport('fixture-token', async () => Response.json({ name: PREFIX + PATH, fields: {}, updateTime: now }), { project: 'chatbot-viproomer' });
  await assert.rejects(foreign.read(PATH), /proyecto/u);
});

test('mirrors never create missing units and reject incompatible existing identities such as the 12513 collision', async () => {
  const bot = memoryTransport('chatbot-viproomer');
  bot.documents.get(PATH).fields.nombre = 'Studio Senior 107 440';
  const incompatible = target(); incompatible.nombre = 'Studio Lake 415 440';
  await assert.rejects(plan(input([incompatible], bot.project), bot), /nombre/u); assert.equal(bot.commits.length, 0);
  bot.documents.delete(PATH);
  await assert.rejects(plan(input(undefined, bot.project), bot), /documento/u); assert.equal(bot.commits.length, 0);
});

test('existing guest capacity stays immutable, including nested keys and label shortcuts', async () => {
  for (const caracteristicas of [{ Capacidad: 8 }, { capacidad: '8' }, { 'Máximo de huéspedes': 8 }, { 'Capacidad máxima de huéspedes': 8 }, { max_guests: 8 }, { max_personas: 8 }, { pax: 8 },
    { General: { 'Capacidad máxima': { valor: 8 } } }, [{ nombre: 'Capacidad', valor: 8 }], [{ label: 'Maximum occupancy', value: 8 }]]) {
    assert.throws(() => validateFields({ caracteristicas }), /capacidad/u);
  }
  const api = memoryTransport(); api.documents.get(PATH).fields.caracteristicas['Máximo de huéspedes'] = 4;
  const prepared = await plan(input(), api); await applyPlan(prepared, api);
  assert.equal(api.documents.get(PATH).fields.caracteristicas.Capacidad, '4');
  assert.equal(api.documents.get(PATH).fields.caracteristicas['Máximo de huéspedes'], 4);
  const replacing = input(); replacing.targets[0].fields.caracteristicas = ['Cocina'];
  await assert.rejects(plan(replacing, memoryTransport()), /capacidad/u);
  for (const field of ['capacidad', 'capacidad_num', 'max_huespedes']) assert.throws(() => validateFields({ [field]: 8 }), /Sólo/u);
});
