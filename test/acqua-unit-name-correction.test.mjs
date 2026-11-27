import test from 'node:test';
import assert from 'node:assert/strict';
import { POLICY, DOCUMENT_PATH, OLD_NAME, NEW_NAME, prepareReview, assertReview, inspectReview, applyReview, verifyReview, createNameTransport } from '../tools/correct-acqua-unit-name.mjs';
import { projectPrefix } from '../tools/import-airbnb-catalog.mjs';
const PROJECT = 'gestion-reservas-viproomer', TIME = '2026-11-26T13:00:00Z';
function memory(project = PROJECT) {
  const doc = { name: projectPrefix(project) + DOCUMENT_PATH, updateTime: TIME, fields: { nombre: OLD_NAME, capacidad: 4, activar_para_venta: false, galeria: ['unchanged'], api_key: 'PRIVATE-NEVER-READ' } }, writes = [];
  return { project, doc, writes, async read() { return { name: doc.name, updateTime: doc.updateTime, fields: { nombre: doc.fields.nombre } }; }, async rename(version) {
    assert.equal(version, doc.updateTime); writes.push({ version, nombre: NEW_NAME }); doc.fields.nombre = NEW_NAME; doc.updateTime = '2026-11-26T13:01:00Z';
  } };
}
test('review backs up the exact original spelling and only the name; application is idempotent and preserves all other fields', async () => {
  const api = memory(); api.doc.fields.nombre = 'Departamento  401 Lake & Terrace 0'; const review = await prepareReview(api, { now: () => TIME });
  assert.equal(review.policy, POLICY); assert.equal(review.before.fields.nombre, api.doc.fields.nombre); assert.deepEqual(Object.keys(review.before.fields), ['nombre']);
  assert.equal(api.writes.length, 0); assert.doesNotMatch(JSON.stringify(review), /PRIVATE|api_key|capacidad|galeria/u);
  const original = structuredClone(review); assert.equal((await applyReview(review, api)).writtenDocuments, 1); assert.equal((await applyReview(review, api)).alreadyApplied, 1);
  assert.equal(api.writes.length, 1); assert.deepEqual(review, original); assert.equal(api.doc.fields.capacidad, 4); assert.equal(api.doc.fields.activar_para_venta, false); assert.deepEqual(api.doc.fields.galeria, ['unchanged']);
  assert.equal((await verifyReview(review, api)).nombre, NEW_NAME);
});
test('concurrent changes, wrong project/path/name and tampered target cannot be overwritten', async () => {
  const api = memory(), review = await prepareReview(api, { now: () => TIME }); api.doc.updateTime = '2026-11-26T13:02:00Z';
  await assert.rejects(applyReview(review, api)); assert.equal(api.writes.length, 0);
  await assert.rejects(applyReview(review, memory('chatbot-viproomer')));
  const bad = structuredClone(review); bad.after.nombre = OLD_NAME; assert.throws(() => assertReview(bad));
  const missing = memory(); missing.doc.name += '/extra'; await assert.rejects(prepareReview(missing));
  const wrong = memory(); wrong.doc.fields.nombre = 'Departamento 403 Lake & Terrace 0'; await assert.rejects(prepareReview(wrong));
});
test('already corrected names produce a no-op review while preserving the original prepared backup on resume', async () => {
  const api = memory(), review = await prepareReview(api, { now: () => TIME }); api.doc.fields.nombre = NEW_NAME; api.doc.updateTime = '2026-11-26T13:03:00Z';
  assert.equal((await inspectReview(review, api)).alreadyApplied, true); assert.equal((await applyReview(review, api)).writtenDocuments, 0); assert.equal(review.before.fields.nombre, OLD_NAME);
  const noop = await prepareReview(api); assert.deepEqual(noop.changes, []); assert.equal(noop.before.fields.nombre, NEW_NAME); assert.equal(api.writes.length, 0);
});
test('REST transport requests only nombre and emits one existing-document name mask with CAS', async () => {
  const calls = [], api = createNameTransport('in-memory-session', async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => options.method === 'POST' ? {} : { name: projectPrefix(PROJECT) + DOCUMENT_PATH, updateTime: TIME, fields: { nombre: { stringValue: OLD_NAME } } } }; }, { project: PROJECT });
  await api.read(); assert.deepEqual(new URL(calls[0].url).searchParams.getAll('mask.fieldPaths'), ['nombre']); await api.rename(TIME);
  const body = JSON.parse(calls[1].options.body); assert.equal(body.writes.length, 1); assert.deepEqual(body.writes[0].updateMask.fieldPaths, ['nombre']); assert.deepEqual(body.writes[0].currentDocument, { updateTime: TIME });
  assert.deepEqual(body.writes[0].update.fields, { nombre: { stringValue: NEW_NAME } }); assert.equal(body.writes[0].update.name, projectPrefix(PROJECT) + DOCUMENT_PATH);
  assert.throws(() => createNameTransport('x', fetch, { project: 'another-project' }));
});
