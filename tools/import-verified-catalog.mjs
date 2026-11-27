// One scoped import: six numbered Acqua Hotels units and canonical Studio 119.
// Public snapshots, existing documents, immutable capacity and atomic CAS only.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECTS, READ_FIELDS, projectPrefix, planHash, validateFields as publicFields,
  buildEntry as publicEntry, commitWrites, createCatalogTransport as publicTransport } from './import-airbnb-catalog.mjs';
export { planHash };
export const POLICY = 'verified-public-catalog-scoped-v1';
export const FIELDS = Object.freeze(['descripcion_corta', 'descripcion', 'caracteristicas', 'galeria']);
export const SCOPE = Object.freeze({
  'propiedades/107/departamentos/161706': { nombre: 'Departamento 101 Frente 0', unit: '101', title: 'Studio (101)', roomInfoId: '316584034' },
  'propiedades/107/departamentos/161707': { nombre: 'Departamento 102 Frente 0', unit: '102', title: 'Studio (102)', roomInfoId: '316584027' },
  'propiedades/107/departamentos/161712': { nombre: 'Departamento 103 Frente 0', unit: '103', title: 'Studio (103)', roomInfoId: '316584056' },
  'propiedades/107/departamentos/161733': { nombre: 'Departamento 204 Lake 0', unit: '204', title: 'Apartment (204)', roomInfoId: '316584016' },
  'propiedades/107/departamentos/161750': { nombre: 'Departamento 302 Frente 0', unit: '302', title: 'Studio (302)', roomInfoId: '316584030' },
  'propiedades/107/departamentos/161765': { nombre: 'Departamento 303 Frente 0', unit: '303', title: 'Studio (303)', roomInfoId: '316584081' },
  'propiedades/100/departamentos/29155': { nombre: 'Studio Senior 119 440', unit: '119' },
});
export const SOURCE_119 = 'propiedades/100/departamentos/29155';
export const SOURCE_PROJECT = 'chatbot-viproomer';
// Frozen after the four original, unedited source photos are visually reviewed.
export const VERIFIED_119_OBJECTS = Object.freeze([
  'galeria/depto_29155_1761776746713_IMG_5289.JPG', 'galeria/depto_29155_1761776750241_IMG_5290.JPG',
  'galeria/depto_29155_1761776754192_IMG_5293.JPG', 'galeria/depto_29155_1761776762942_IMG_5295.JPG',
]);
export const FIXED_119_DESCRIPTIONS = Object.freeze(['Estudio Senior 119 de Urbana Suites y Studios 440.', 'Estudio 119 con cocina equipada, televisión y lavarropas.',
  'Estudio 119 con cocina equipada, televisión y lavarropas. La cocina dispone de heladera, microondas, anafe, cafetera, pava eléctrica y tostadora. Cuenta con cama, sofá y baño.']);
const FEATURES_119 = Object.freeze({ Cocina: 'Equipada', 'Televisión': true, Lavarropas: true, Heladera: true, Microondas: true, Anafe: true, Cafetera: true, 'Pava eléctrica': true, Tostadora: true, Cama: true, 'Sofá': true, 'Baño': true });
const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const same = (a, b) => planHash(a) === planHash(b);
const fail = message => { throw new Error(message); };
const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u.test(value) && Number.isFinite(Date.parse(value));
function scoped(relative) { if (!Object.hasOwn(SCOPE, relative)) fail('Documento fuera de las siete unidades verificadas.'); return SCOPE[relative]; }
function auditText(value, limit = 4000) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /api.?key|access.?token|refresh.?token|bearer\s|password|contrase[nñ]a|<script|<iframe|\S+@\S+/iu.test(value)) fail('Evidencia pública no válida.');
  return value;
}
function https(value) {
  let url; try { url = new URL(value); } catch { fail('URL no válida.'); }
  if (typeof value !== 'string' || value.length > 2500 || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) fail('Sólo URL HTTPS pública sin credenciales.');
  return url;
}
export function validateGallery(gallery, provider) {
  if (!Array.isArray(gallery) || gallery.length !== 4) fail('Se requieren cuatro fotos diferentes observadas.');
  const seen = new Set();
  return gallery.map(item => {
    if (typeof item === 'string') item = { tag: null, url: item };
    if (!record(item) || Object.keys(item).some(key => !['tag', 'url'].includes(key))) fail('Galería fuera del esquema público.');
    const url = https(item.url); let identity = url.pathname;
    if (provider === 'hotels') {
      if (url.hostname !== 'images.trvl-media.com' || !/^\/lodging\/79000000\/78090000\/78085600\/78085544\/[a-z0-9_-]{8,100}\.jpg$/iu.test(url.pathname) ||
        [...url.searchParams.keys()].some(key => !['impolicy', 'w', 'h'].includes(key)) || url.searchParams.get('impolicy') !== 'fcrop' ||
        !['w', 'h'].every(key => /^[1-9]\d{0,3}$/u.test(url.searchParams.get(key) || '') && Number(url.searchParams.get(key)) <= 8192)) fail('Foto fuera del CDN y propiedad Hotels verificados.');
    } else if (provider === 'existing_catalog') {
      const prefix = '/v0/b/chatbot-viproomer.firebasestorage.app/o/';
      if (url.hostname !== 'firebasestorage.googleapis.com' || !url.pathname.startsWith(prefix) || [...url.searchParams.keys()].some(key => !['alt', 'token'].includes(key)) ||
        url.searchParams.get('alt') !== 'media' || !/^[a-f0-9-]{36}$/iu.test(url.searchParams.get('token') || '')) fail('Foto fuera del registro público 119.');
      identity = decodeURIComponent(url.pathname.slice(prefix.length));
      if (!VERIFIED_119_OBJECTS.includes(identity)) fail('La foto no está en la selección visual verificada de 119.');
    } else fail('Proveedor no permitido.');
    if (seen.has(identity)) fail('Una variante de tamaño no es otra foto.'); seen.add(identity);
    if (item.tag != null) auditText(item.tag, 120);
    return { tag: item.tag ?? null, url: url.href };
  });
}
function normalizeSource(source, relative) {
  if (!record(source)) fail('Falta fuente verificable.');
  const scope = scoped(relative), allowed = ['provider', 'url', 'unitTitle', 'unitNumber', 'roomInfoId', 'project', 'path', 'nombre', 'observedAt', 'evidence'];
  if (Object.keys(source).some(key => !allowed.includes(key)) || !timestamp(source.observedAt)) fail('Fuente fuera del formato revisado.');
  const evidence = auditText(source.evidence);
  if (relative === SOURCE_119) {
    if (source.provider !== 'existing_catalog' || source.project !== SOURCE_PROJECT || source.path !== SOURCE_119 || source.nombre !== scope.nombre || source.url || source.unitTitle || source.roomInfoId) fail('119 sólo admite su registro canónico del bot como fuente.');
    return { provider: source.provider, project: SOURCE_PROJECT, path: SOURCE_119, nombre: scope.nombre, observedAt: source.observedAt, evidence };
  }
  if (source.provider !== 'hotels' || source.unitNumber !== scope.unit || source.unitTitle !== scope.title || source.roomInfoId && source.roomInfoId !== scope.roomInfoId || source.project || source.path || source.nombre) fail('La unidad Hotels no coincide con la identidad estática verificada.');
  const url = https(source.url);
  if (url.hostname !== 'in.hotels.com' || !/^\/ho2499737408\/acqua-apartments-bariloche-san-carlos-de-bariloche-argentina\/?$/u.test(url.pathname) ||
    [...url.searchParams.keys()].some(key => !['equalTargetTab', 'propertyUnitRoomInfoDialog'].includes(key)) ||
    url.searchParams.has('equalTargetTab') && url.searchParams.get('equalTargetTab') !== 'tab-0' ||
    url.searchParams.has('propertyUnitRoomInfoDialog') && url.searchParams.get('propertyUnitRoomInfoDialog') !== 'room-info-' + scope.roomInfoId) fail('URL ajena a la propiedad o diálogo de unidad Hotels observado.');
  return { provider: 'hotels', url: url.href, unitTitle: scope.title, unitNumber: scope.unit, roomInfoId: scope.roomInfoId, observedAt: source.observedAt, evidence };
}
function normalizeTarget(target) {
  if (!record(target) || Object.keys(target).some(key => !['path', 'nombre', 'confirmedMapping', 'source', 'fields', 'expectedUpdateTime'].includes(key))) fail('Destino fuera del formato revisado; no se atribuyen anuncios Airbnb.');
  const scope = scoped(target.path);
  if (target.nombre !== scope.nombre || target.confirmedMapping !== true || !record(target.fields) || Object.keys(target.fields).some(key => !FIELDS.includes(key)) || !Object.hasOwn(target.fields, 'galeria')) fail('Falta identidad exacta, confirmación o galería pública.');
  const source = normalizeSource(target.source, target.path), { galeria, ...textFields } = target.fields;
  const fields = Object.keys(textFields).length ? publicFields(textFields) : {};
  if (Object.values(fields).some(value => typeof value === 'string' && /\b(?:\d+\s*(?:personas|hu[eé]spedes|guests)|capacidad\b)/iu.test(value))) fail('Se conserva la capacidad actual, también en las descripciones.');
  if (target.path === SOURCE_119) {
    for (const key of ['descripcion_corta', 'descripcion']) if (Object.hasOwn(fields, key) && !FIXED_119_DESCRIPTIONS.includes(fields[key])) fail('119 sólo admite la descripción factual aprobada.');
    if (fields.caracteristicas && (!record(fields.caracteristicas) || Object.entries(fields.caracteristicas).some(([key, value]) => !Object.hasOwn(FEATURES_119, key) || !same(value, FEATURES_119[key])))) fail('119 sólo admite objetos observados en sus fotos originales.');
  }
  fields.galeria = validateGallery(galeria, source.provider);
  const result = { path: target.path, nombre: scope.nombre, confirmedMapping: true, source, fields };
  if (Object.hasOwn(target, 'expectedUpdateTime')) { if (!timestamp(target.expectedUpdateTime)) fail('Versión no válida.'); result.expectedUpdateTime = target.expectedUpdateTime; }
  return result;
}
export function validateInput(input) {
  if (!record(input) || !PROJECTS.includes(input.project) || !Array.isArray(input.targets) || !input.targets.length || input.targets.length > 7) fail('Proyecto o tamaño fuera del alcance autorizado.');
  const inventory = input.targetInventory;
  if (!record(inventory) || inventory.project !== input.project || !/^[a-f0-9]{64}$/iu.test(inventory.sha256 || '') || !Array.isArray(inventory.paths) || !inventory.paths.length || inventory.paths.length > 7 || new Set(inventory.paths).size !== inventory.paths.length) fail('Falta inventario técnico propio del proyecto.');
  inventory.paths.forEach(scoped);
  const targets = input.targets.map(normalizeTarget);
  if (new Set(targets.map(target => target.path)).size !== targets.length || targets.some(target => !inventory.paths.includes(target.path))) fail('Destinos duplicados o fuera del inventario verificado.');
  return { project: input.project, targetInventory: { project: input.project, sha256: inventory.sha256.toLowerCase(), paths: [...inventory.paths] }, targets };
}
function entry(target, before, project) {
  if (before?.fields?.nombre !== scoped(target.path).nombre) fail('Nombre actual diferente del documento verificado.');
  return publicEntry(target, before, { project });
}
function validateSourceSnapshot(doc, targets) {
  if (!record(doc) || doc.name !== projectPrefix(SOURCE_PROJECT) + SOURCE_119 || !timestamp(doc.updateTime) || !record(doc.fields) || Object.keys(doc.fields).some(key => !READ_FIELDS.includes(key)) || doc.fields.nombre !== SCOPE[SOURCE_119].nombre) fail('La fuente 119 no existe con la identidad y máscara exactas.');
  publicFields(Object.fromEntries(Object.entries(doc.fields).filter(([key]) => key !== 'nombre')), { incoming: false });
  const urls = (doc.fields.galeria || []).map(item => typeof item === 'string' ? item : item?.url);
  for (const target of targets.filter(target => target.path === SOURCE_119)) if (target.fields.galeria.some(photo => !urls.includes(photo.url))) fail('Una foto seleccionada no figura actualmente en la galería fuente 119.');
  return structuredClone(doc);
}
async function source119(targets, transport) {
  if (!targets.some(target => target.path === SOURCE_119)) return [];
  if (transport?.project !== SOURCE_PROJECT) fail('Falta el transporte explícito de lectura de la fuente 119.');
  return [validateSourceSnapshot(await transport.read(SOURCE_119), targets)];
}
const mapping = target => ({ path: target.path, nombre: target.nombre, confirmedMapping: true, source: target.source });
export async function preparePlan(input, transport, { sourceTransport, now = () => new Date().toISOString() } = {}) {
  const content = validateInput(input);
  if (transport.project !== content.project) fail('Transporte e inventario corresponden a proyectos distintos.');
  const [entries, sourceSnapshots] = await Promise.all([Promise.all(content.targets.map(async target => entry(target, await transport.read(target.path), content.project))), source119(content.targets, sourceTransport)]);
  return { policy: POLICY, project: content.project, preparedAt: now(), input: content, entries, mapping: content.targets.map(mapping), sourceSnapshots };
}
export function assertPlan(plan) {
  if (!record(plan) || plan.policy !== POLICY || plan.project !== plan.input?.project || !timestamp(plan.preparedAt)) fail('Plan verificado no válido.');
  const input = validateInput(plan.input);
  if (!same(input, plan.input) || !Array.isArray(plan.entries) || plan.entries.length !== input.targets.length || !same(plan.mapping, input.targets.map(mapping))) fail('Plan o correspondencias alteradas.');
  input.targets.forEach((target, i) => { if (!same(entry(target, plan.entries[i]?.before, input.project), plan.entries[i]) || plan.entries[i].changes.some(key => !FIELDS.includes(key))) fail('Respaldo público o máscara alterados.'); });
  const has119 = input.targets.some(target => target.path === SOURCE_119);
  if (!Array.isArray(plan.sourceSnapshots) || plan.sourceSnapshots.length !== (has119 ? 1 : 0)) fail('Falta respaldo de la fuente pública.');
  if (has119) validateSourceSnapshot(plan.sourceSnapshots[0], input.targets);
  return plan;
}
const expected = item => ({ ...item.before.fields, ...item.after });
export function createCatalogTransport(token, fetchImpl = fetch, { project } = {}) {
  if (!PROJECTS.includes(project)) fail('El proyecto debe ser explícito.');
  const base = publicTransport(token, fetchImpl, { project });
  return { project, read(relative) { scoped(relative); return base.read(relative); }, commit(writes) {
    if (!Array.isArray(writes) || writes.length > 7) fail('Lote fuera del alcance.');
    for (const write of writes) {
      const prefix = projectPrefix(project), relative = write.update?.name?.startsWith(prefix) && write.update.name.slice(prefix.length); scoped(relative);
      if (write.updateMask?.fieldPaths?.some(key => !FIELDS.includes(key))) fail('Escritura fuera de los cuatro campos públicos.');
    }
    return base.commit(writes);
  } };
}
export async function verifyPlan(plan, transport, { restored = false } = {}) {
  assertPlan(plan); if (transport.project !== plan.project) fail('Proyecto de verificación diferente.');
  return Promise.all(plan.entries.map(async item => { const doc = await transport.read(item.path);
    if (doc?.name !== item.before.name || !timestamp(doc.updateTime) || !same(doc.fields, restored ? item.before.fields : expected(item))) fail('El catálogo no coincide con el plan verificado.');
    return { path: item.path, updateTime: doc.updateTime, publicHash: planHash(doc.fields), verified: true };
  }));
}
export async function applyPlan(plan, transport, { sourceTransport } = {}) {
  assertPlan(plan); if (transport.project !== plan.project) fail('Proyecto de aplicación diferente.');
  const current = await Promise.all(plan.entries.map(item => transport.read(item.path))), pending = [];
  plan.entries.forEach((item, i) => { const doc = current[i];
    if (doc?.name !== item.before.name || !timestamp(doc.updateTime)) fail('El destino ya no existe con la identidad esperada.');
    if (same(doc.fields, expected(item))) return;
    if (doc.updateTime !== item.expectedUpdateTime || !same(doc.fields, item.before.fields)) fail('Cambio concurrente; no se escribe ningún documento.'); pending.push(item);
  });
  await source119(plan.input.targets.filter(target => pending.some(item => item.path === target.path)), sourceTransport);
  const writes = commitWrites(pending, { project: plan.project }); if (writes.length) await transport.commit(writes);
  return { writtenDocuments: writes.length, alreadyApplied: plan.entries.length - writes.length, documents: await verifyPlan(plan, transport) };
}
export async function rollbackPlan(plan, receipt, transport) {
  assertPlan(plan); if (transport.project !== plan.project || receipt?.planHash !== planHash(plan) || !Array.isArray(receipt.result?.documents) || receipt.result.documents.length !== plan.entries.length) fail('Recibo de restauración no válido.');
  const current = await Promise.all(plan.entries.map(item => transport.read(item.path))), pending = [], versions = new Map();
  plan.entries.forEach((item, i) => { const doc = current[i], version = receipt.result.documents.find(value => value.path === item.path);
    if (doc?.name !== item.before.name || !timestamp(doc.updateTime)) fail('Destino de restauración diferente.');
    if (same(doc.fields, item.before.fields)) return;
    if (!version || doc.updateTime !== version.updateTime || !same(doc.fields, expected(item))) fail('El documento cambió después de aplicarlo.');
    versions.set(item.path, doc.updateTime); pending.push(item);
  });
  const writes = commitWrites(pending, { project: plan.project, rollback: true, versions }); if (writes.length) await transport.commit(writes);
  return { restoredDocuments: writes.length, alreadyRestored: plan.entries.length - writes.length, documents: await verifyPlan(plan, transport, { restored: true }) };
}
async function writeOnce(file, data) { await fs.writeFile(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' }); }
async function cli() {
  const [action, inputFile, outputFile] = process.argv.slice(2);
  if (!['--prepare', '--apply', '--verify', '--rollback'].includes(action) || !inputFile || action === '--prepare' && !outputFile) fail('Usar --prepare input plan | --apply plan | --verify plan | --rollback plan receipt.');
  const input = JSON.parse(await fs.readFile(path.resolve(inputFile), 'utf8')); if (action === '--prepare') validateInput(input); else assertPlan(input);
  const { getExistingFirebaseCliAccessToken } = await import('../.integration-staging/firebase-cli-read-token.mjs');
  const { accessToken } = await getExistingFirebaseCliAccessToken(), transport = createCatalogTransport(accessToken, fetch, { project: input.project }), sourceTransport = createCatalogTransport(accessToken, fetch, { project: SOURCE_PROJECT });
  if (action === '--prepare') { const plan = await preparePlan(input, transport, { sourceTransport }); await writeOnce(path.resolve(outputFile), plan); console.log(JSON.stringify({ prepared: true, plan: path.resolve(outputFile), documents: plan.entries.length, planHash: planHash(plan) })); return; }
  if (action === '--verify') { console.log(JSON.stringify({ action, documents: await verifyPlan(input, transport) })); return; }
  if (action === '--rollback') {
    if (!outputFile) fail('Falta recibo de aplicación.'); const receipt = JSON.parse(await fs.readFile(path.resolve(outputFile), 'utf8')), result = await rollbackPlan(input, receipt, transport);
    await writeOnce(path.resolve(inputFile) + '.rollback-receipt.json', { rolledBackAt: new Date().toISOString(), planHash: planHash(input), result }); console.log(JSON.stringify({ action, restoredDocuments: result.restoredDocuments })); return;
  }
  const receiptFile = path.resolve(inputFile) + '.receipt.json'; let receipt;
  try { receipt = JSON.parse(await fs.readFile(receiptFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (receipt && receipt.planHash !== planHash(input)) fail('El recibo corresponde a otro plan.');
  const result = await applyPlan(input, transport, { sourceTransport });
  if (!receipt) await writeOnce(receiptFile, { policy: POLICY, appliedAt: new Date().toISOString(), planHash: planHash(input), mapping: input.mapping, result });
  console.log(JSON.stringify({ action, writtenDocuments: result.writtenDocuments, alreadyApplied: result.alreadyApplied, receipt: receiptFile }));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli().catch(() => { console.error('No se completó la operación acotada de catálogo; detalles privados omitidos.'); process.exitCode = 1; });
