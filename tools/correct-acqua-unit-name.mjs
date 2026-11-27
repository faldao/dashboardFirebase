// Scope: rename the existing Acqua unit 161792 in either explicit project.
// Only nombre is read/written. Each independent review retains its original CAS backup.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECTS, projectPrefix, planHash } from './import-airbnb-catalog.mjs';

export const POLICY = 'acqua-402-name-correction-v1';
export const DOCUMENT_PATH = 'propiedades/107/departamentos/161792';
export const OLD_NAME = 'Departamento 401 Lake & Terrace 0';
export const NEW_NAME = 'Departamento 402 Lake & Terrace 0';
export const reviewHash = planHash;
const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const same = (a, b) => planHash(a) === planHash(b);
const fail = message => { throw new Error(message); };
const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u.test(value) && Number.isFinite(Date.parse(value));
const oldName = value => typeof value === 'string' && value.trim().replace(/ +/gu, ' ') === OLD_NAME;
const project = value => { if (!PROJECTS.includes(value)) fail('Proyecto fuera del alcance explícito.'); return value; };
function snapshot(doc, selectedProject) {
  if (!record(doc) || doc.name !== projectPrefix(project(selectedProject)) + DOCUMENT_PATH || !timestamp(doc.updateTime) || !record(doc.fields) || Object.keys(doc.fields).length !== 1 || typeof doc.fields.nombre !== 'string' || !oldName(doc.fields.nombre) && doc.fields.nombre !== NEW_NAME) fail('La unidad existente no tiene la identidad 401/402 esperada.');
  return structuredClone(doc);
}
export function createNameTransport(accessToken, fetchImpl = fetch, { project: selectedProject } = {}) {
  project(selectedProject);
  if (typeof accessToken !== 'string' || !accessToken) fail('Falta sesión existente.');
  const prefix = projectPrefix(selectedProject), headers = { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' };
  async function request(url, options = {}) {
    const response = await fetchImpl(url, { ...options, headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!response.ok) fail('Lectura o CAS de nombre rechazado.');
    return response.json();
  }
  return { project: selectedProject,
    async read() {
      const url = new URL('https://firestore.googleapis.com/v1/' + prefix + DOCUMENT_PATH); url.searchParams.append('mask.fieldPaths', 'nombre');
      const doc = await request(url.href);
      if (!record(doc.fields) || Object.keys(doc.fields).length !== 1 || typeof doc.fields.nombre?.stringValue !== 'string') fail('La lectura no corresponde a la máscara nombre.');
      return snapshot({ name: doc.name, updateTime: doc.updateTime, fields: { nombre: doc.fields.nombre.stringValue } }, selectedProject);
    },
    async rename(expectedUpdateTime) {
      if (!timestamp(expectedUpdateTime)) fail('Falta versión CAS del documento existente.');
      return request('https://firestore.googleapis.com/v1/projects/' + selectedProject + '/databases/(default)/documents:commit', { method: 'POST', body: JSON.stringify({ writes: [{
        update: { name: prefix + DOCUMENT_PATH, fields: { nombre: { stringValue: NEW_NAME } } },
        updateMask: { fieldPaths: ['nombre'] }, currentDocument: { updateTime: expectedUpdateTime },
      }] }) });
    },
  };
}
export async function prepareReview(transport, { now = () => new Date().toISOString() } = {}) {
  const selectedProject = project(transport.project), before = snapshot(await transport.read(), selectedProject);
  return { policy: POLICY, project: selectedProject, path: DOCUMENT_PATH, preparedAt: now(), before,
    after: { nombre: NEW_NAME }, changes: before.fields.nombre === NEW_NAME ? [] : ['nombre'] };
}
export function assertReview(review) {
  if (!record(review) || review.policy !== POLICY || review.path !== DOCUMENT_PATH || !timestamp(review.preparedAt)) fail('Review de nombre no válido.');
  snapshot(review.before, review.project);
  if (!same(review.after, { nombre: NEW_NAME }) || !same(review.changes, review.before.fields.nombre === NEW_NAME ? [] : ['nombre'])) fail('El destino o la máscara nombre fueron alterados.');
  return review;
}
export async function inspectReview(review, transport) {
  assertReview(review); if (transport.project !== review.project) fail('Transporte de otro proyecto.');
  const current = snapshot(await transport.read(), review.project);
  if (current.fields.nombre === NEW_NAME) return { current, alreadyApplied: true };
  if (current.updateTime !== review.before.updateTime || !same(current.fields, review.before.fields)) fail('El documento cambió después del respaldo; no se sobrescribe.');
  return { current, alreadyApplied: false };
}
export async function verifyReview(review, transport) {
  assertReview(review); if (transport.project !== review.project) fail('Transporte de verificación de otro proyecto.');
  const doc = snapshot(await transport.read(), review.project);
  if (doc.fields.nombre !== NEW_NAME) fail('El nombre aún no es 402.');
  return { path: DOCUMENT_PATH, nombre: doc.fields.nombre, updateTime: doc.updateTime, publicHash: planHash(doc.fields), verified: true };
}
export async function applyReview(review, transport) {
  const { alreadyApplied } = await inspectReview(review, transport);
  if (!alreadyApplied) await transport.rename(review.before.updateTime);
  return { writtenDocuments: alreadyApplied ? 0 : 1, alreadyApplied: alreadyApplied ? 1 : 0, documents: [await verifyReview(review, transport)] };
}
async function existing(file) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
async function writeOnce(file, value) { await fs.writeFile(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' }); }
async function cli() {
  const [action, first, second] = process.argv.slice(2);
  if (!['--prepare', '--apply', '--verify'].includes(action) || !first || action === '--prepare' && !second) fail('Usar --prepare PROYECTO review.json | --apply review.json | --verify review.json.');
  const file = path.resolve(action === '--prepare' ? second : first), prior = await existing(file);
  if (action !== '--prepare' && !prior) fail('Falta el review preparado con su respaldo.');
  const selectedProject = project(action === '--prepare' ? first : prior.project);
  if (prior) { assertReview(prior); if (prior.project !== selectedProject) fail('El respaldo existente corresponde a otro proyecto.'); }
  const { getExistingFirebaseCliAccessToken } = await import('../.integration-staging/firebase-cli-read-token.mjs');
  const { accessToken } = await getExistingFirebaseCliAccessToken(), transport = createNameTransport(accessToken, fetch, { project: selectedProject });
  if (action === '--prepare') {
    const review = prior || await prepareReview(transport); if (prior) await inspectReview(review, transport); else await writeOnce(file, review);
    console.log(JSON.stringify({ prepared: true, reusedOriginalBackup: Boolean(prior), review: file, project: selectedProject, path: DOCUMENT_PATH, beforeName: review.before.fields.nombre, afterName: NEW_NAME, expectedUpdateTime: review.before.updateTime, reviewHash: reviewHash(review), databaseWrites: 0 })); return;
  }
  if (action === '--verify') { console.log(JSON.stringify({ action, project: selectedProject, documents: [await verifyReview(prior, transport)], databaseWrites: 0 })); return; }
  const receiptFile = file + '.receipt.json', receipt = await existing(receiptFile);
  if (receipt && (receipt.policy !== POLICY || receipt.project !== selectedProject || receipt.reviewHash !== reviewHash(prior))) fail('Recibo ajeno al respaldo original.');
  const result = await applyReview(prior, transport);
  if (!receipt) await writeOnce(receiptFile, { policy: POLICY, project: selectedProject, appliedAt: new Date().toISOString(), reviewHash: reviewHash(prior), result });
  console.log(JSON.stringify({ action, project: selectedProject, receipt: receiptFile, preservedExistingReceipt: Boolean(receipt), ...result }));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli().catch(error => { console.error(error?.message?.includes('token') ? 'No se completó la corrección de nombre.' : error?.message || 'No se completó la corrección de nombre.'); process.exitCode = 1; });
