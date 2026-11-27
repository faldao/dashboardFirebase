import test from 'node:test';
import assert from 'node:assert/strict';
import { POLICY, SCOPE, SOURCE_119, SOURCE_PROJECT, VERIFIED_119_OBJECTS, FIXED_119_DESCRIPTIONS, validateInput, validateGallery,
  preparePlan, applyPlan, verifyPlan, rollbackPlan, assertPlan, createCatalogTransport, planHash } from '../tools/import-verified-catalog.mjs';
import { READ_FIELDS, projectPrefix } from '../tools/import-airbnb-catalog.mjs';
import { decodeValue } from '../tools/import-airbnb-property-knowledge.mjs';

const HOSTS = 'gestion-reservas-viproomer', FIRST = 'propiedades/107/departamentos/161706', NEXT = 'propiedades/107/departamentos/161707', NOW = '2026-11-26T13:00:00Z';
const hotelPhoto = n => ({ tag: null, url: 'https://images.trvl-media.com/lodging/79000000/78090000/78085600/78085544/abcdef0' + n + '.jpg?impolicy=fcrop&w=1200&h=800' });
const firebasePhoto = object => ({ tag: null, url: 'https://firebasestorage.googleapis.com/v0/b/chatbot-viproomer.firebasestorage.app/o/' + encodeURIComponent(object) + '?alt=media&token=00000000-1111-2222-3333-444444444444' });
const verifiedPhotos = VERIFIED_119_OBJECTS.map(firebasePhoto);
function target(relative = FIRST) {
  const s = SCOPE[relative];
  return { path: relative, nombre: s.nombre, confirmedMapping: true,
    source: relative === SOURCE_119 ? { provider: 'existing_catalog', project: SOURCE_PROJECT, path: SOURCE_119, nombre: s.nombre, observedAt: NOW, evidence: 'Canonical property, unit ID and exact name match the visually reviewed source gallery.' }
      : { provider: 'hotels', url: 'https://in.hotels.com/ho2499737408/acqua-apartments-bariloche-san-carlos-de-bariloche-argentina/?equalTargetTab=tab-0&propertyUnitRoomInfoDialog=room-info-' + s.roomInfoId,
        unitTitle: s.title, unitNumber: s.unit, roomInfoId: s.roomInfoId, observedAt: NOW, evidence: 'The numbered card and its own Unit information dialog identify the same apartment.' },
    fields: relative === SOURCE_119 ? { descripcion_corta: FIXED_119_DESCRIPTIONS[1], descripcion: FIXED_119_DESCRIPTIONS[2], caracteristicas: { Cocina: 'Equipada', 'Televisión': true, Lavarropas: true }, galeria: structuredClone(verifiedPhotos) }
      : { descripcion_corta: 'Estudio con cocina y wifi.', descripcion: 'Estudio con cocina equipada, calefacción y baño privado con ducha.', caracteristicas: { Cocina: true, Wifi: true }, galeria: [0, 1, 2, 3].map(hotelPhoto) } };
}
const content = (targets = [target()], project = HOSTS) => ({ project, targetInventory: { project, sha256: 'a'.repeat(64), paths: targets.map(t => t.path) }, targets });
function memory(project = HOSTS) {
  const prefix = projectPrefix(project), documents = new Map(Object.entries(SCOPE).map(([relative, scope]) => [relative, { name: prefix + relative, updateTime: '2026-11-25T10:00:00Z', fields: {
    nombre: scope.nombre, descripcion: null, caracteristicas: { Capacidad: '4', nested: { capacity: 4 } }, galeria: Array.from({ length: 6 }, (_, n) => ({ tag: null, url: 'https://public.example/old-' + n + '.jpg' })),
    capacidad: 4, api_key: 'PRIVATE-NEVER-READ', activar_para_venta: false,
  } }]));
  const reads = [], commits = []; let revision = 0;
  return { project, documents, reads, commits, beforeCommit: null,
    async read(relative) { reads.push(relative); const doc = documents.get(relative); return doc ? { name: doc.name, updateTime: doc.updateTime, fields: structuredClone(Object.fromEntries(Object.entries(doc.fields).filter(([key]) => READ_FIELDS.includes(key)))) } : null; },
    async commit(writes) {
      this.beforeCommit?.();
      for (const write of writes) assert.equal(documents.get(write.update.name.slice(prefix.length)).updateTime, write.currentDocument.updateTime, 'whole batch CAS before mutation');
      commits.push(structuredClone(writes));
      for (const write of writes) { const doc = documents.get(write.update.name.slice(prefix.length));
        for (const key of write.updateMask.fieldPaths) if (Object.hasOwn(write.update.fields, key)) doc.fields[key] = decodeValue(write.update.fields[key]); else delete doc.fields[key];
        doc.updateTime = '2026-11-26T13:00:' + String(++revision).padStart(2, '0') + 'Z';
      }
    },
  };
}
const prepare = (input, transport, options) => preparePlan(input, transport, { now: () => NOW, ...options });

test('Hotels import has its own provenance, public full-gallery backup, immutable capacity, one CAS batch and reversible masks', async () => {
  const api = memory(), original = structuredClone(api.documents.get(FIRST)), plan = await prepare(content(), api);
  assert.equal(plan.policy, POLICY); assert.equal(plan.entries[0].before.fields.galeria.length, 6); assert.equal(api.commits.length, 0);
  assert.doesNotMatch(JSON.stringify(plan), /idAirbnb|listingId|PRIVATE-NEVER-READ|api_key/u);
  const applied = await applyPlan(plan, api);
  assert.equal(applied.writtenDocuments, 1); assert.equal(api.commits.length, 1); assert.equal(api.documents.get(FIRST).fields.galeria.length, 4);
  assert.equal(api.documents.get(FIRST).fields.capacidad, 4); assert.equal(api.documents.get(FIRST).fields.caracteristicas.Capacidad, '4');
  assert.equal(api.documents.get(FIRST).fields.caracteristicas.nested.capacity, 4); assert.equal(api.documents.get(FIRST).fields.activar_para_venta, false);
  assert.equal((await applyPlan(plan, api)).writtenDocuments, 0); assert.equal(api.commits.length, 1);
  await rollbackPlan(plan, { planHash: planHash(plan), result: applied }, api); assert.deepEqual(api.documents.get(FIRST).fields, original.fields);
});

test('Hotels scope rejects other buildings, unit dialogs, providers, three photos and size duplicates', () => {
  for (const mutate of [t => t.source.provider = 'airbnb', t => t.source.unitTitle = 'Studio (102)', t => t.source.unitNumber = '102',
    t => t.source.url = t.source.url.replace('room-info-316584034', 'room-info-316584027'), t => t.source.url = t.source.url.replace('ho2499737408', 'ho123'),
    t => t.fields.galeria[0].url = t.fields.galeria[0].url.replace('/78085544/', '/78085545/'), t => t.fields.galeria.pop(),
    t => t.fields.galeria[3] = { ...t.fields.galeria[0], url: t.fields.galeria[0].url.replace('w=1200', 'w=800') }, t => t.idAirbnb = '123456789']) {
    const t = target(); mutate(t); assert.throws(() => validateInput(content([t])));
  }
  assert.throws(() => validateInput(content([{ ...target(), path: 'propiedades/107/departamentos/../161706' }])));
});

test('explicit inventories, exact names and existing documents are required before writes in either project', async () => {
  const api = memory();
  for (const mutate of [c => c.project = 'other-project', c => c.targetInventory.project = SOURCE_PROJECT, c => c.targetInventory.paths = [NEXT], c => c.targets[0].nombre += ' ']) {
    const c = content(); mutate(c); await assert.rejects(prepare(c, api));
  }
  assert.equal(api.reads.length, 0);
  api.documents.delete(FIRST); await assert.rejects(prepare(content(), api)); assert.equal(api.commits.length, 0);
  const bot = memory(SOURCE_PROJECT), plan = await prepare(content([target()], SOURCE_PROJECT), bot); await applyPlan(plan, bot); assert.equal(bot.commits.length, 1);
});

test('119 photos must be the reviewed original objects and still belong to the exact source document; excluded reflection is rejected', async () => {
  const hosts = memory(), bot = memory(SOURCE_PROJECT); bot.documents.get(SOURCE_119).fields.galeria = [...verifiedPhotos, firebasePhoto('galeria/depto_29155_1761776758891_IMG_5294.JPG')];
  const plan = await prepare(content([target(SOURCE_119)]), hosts, { sourceTransport: bot });
  assert.equal(plan.sourceSnapshots.length, 1); assert.equal(plan.sourceSnapshots[0].fields.galeria.length, 5);
  assert.equal((await applyPlan(plan, hosts, { sourceTransport: bot })).writtenDocuments, 1);
  assert.equal(hosts.documents.get(SOURCE_119).fields.galeria.length, 4); assert.equal(bot.commits.length, 0);
  const reflection = target(SOURCE_119); reflection.fields.galeria[3] = firebasePhoto('galeria/depto_29155_1761776758891_IMG_5294.JPG'); assert.throws(() => validateInput(content([reflection])));
  const unobserved = target(SOURCE_119); unobserved.fields.caracteristicas.Vista = 'Lago'; assert.throws(() => validateInput(content([unobserved])));
  const sourceMissing = memory(SOURCE_PROJECT); sourceMissing.documents.get(SOURCE_119).fields.galeria = verifiedPhotos.slice(0, 3);
  await assert.rejects(prepare(content([target(SOURCE_119)]), memory(), { sourceTransport: sourceMissing }));
});

test('119 source disappearance between preparation and application blocks every pending write', async () => {
  const hosts = memory(), bot = memory(SOURCE_PROJECT); bot.documents.get(SOURCE_119).fields.galeria = verifiedPhotos;
  const plan = await prepare(content([target(), target(SOURCE_119)]), hosts, { sourceTransport: bot }); bot.documents.get(SOURCE_119).fields.galeria = [];
  await assert.rejects(applyPlan(plan, hosts, { sourceTransport: bot })); assert.equal(hosts.commits.length, 0);
});

test('a last-document conflict, commit-time CAS race or altered backup cannot write the first document', async () => {
  const api = memory(), plan = await prepare(content([target(), target(NEXT)]), api);
  api.documents.get(NEXT).updateTime = NOW; await assert.rejects(applyPlan(plan, api)); assert.equal(api.commits.length, 0);
  const second = memory(), fresh = await prepare(content([target(), target(NEXT)]), second), original = structuredClone(second.documents.get(FIRST));
  second.beforeCommit = () => { second.documents.get(NEXT).updateTime = NOW; }; await assert.rejects(applyPlan(fresh, second)); assert.deepEqual(second.documents.get(FIRST), original);
  const tampered = structuredClone(fresh); tampered.entries[0].after.caracteristicas.Capacidad = 9; assert.throws(() => assertPlan(tampered));
});

test('capacity keys and labels, capacity prose and false 119 amenities cannot enter incoming fields', () => {
  for (const features of [{ Capacidad: 8 }, { nested: { maxGuests: 8 } }, [{ nombre: 'Capacidad', valor: 8 }]]) { const t = target(); t.fields.caracteristicas = features; assert.throws(() => validateInput(content([t]))); }
  const t = target(); t.fields.descripcion = 'Estudio para 8 huéspedes.'; assert.throws(() => validateInput(content([t])));
  const extra = target(SOURCE_119); extra.fields.descripcion = 'Estudio con vista al lago.'; assert.throws(() => validateInput(content([extra])));
  const wifi = target(SOURCE_119); wifi.fields.caracteristicas.Wifi = true; assert.throws(() => validateInput(content([wifi])));
});

test('transport reads the public mask only and refuses other paths and fifth writable fields before HTTP', async () => {
  const calls = [], api = createCatalogTransport('in-memory-token', async (url, options) => { calls.push({ url, method: options?.method }); return { ok: true, json: async () => ({ name: projectPrefix(HOSTS) + FIRST, updateTime: NOW, fields: {} }) }; }, { project: HOSTS });
  await api.read(FIRST); const url = new URL(calls[0].url); assert.deepEqual(url.searchParams.getAll('mask.fieldPaths'), [...READ_FIELDS]);
  assert.throws(() => api.read('propiedades/107/departamentos/161714'));
  assert.throws(() => api.commit([{ update: { name: projectPrefix(HOSTS) + FIRST, fields: {} }, updateMask: { fieldPaths: ['descripcion_breve'] }, currentDocument: { updateTime: NOW } }]));
  assert.equal(calls.length, 1); assert.throws(() => createCatalogTransport('x', fetch));
});
