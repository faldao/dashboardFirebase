// Public Airbnb catalog only. Preparation is read-only; application and rollback
// each use one masked, atomic Firestore commit with document CAS preconditions.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { encodeValue, decodeValue } from './import-airbnb-property-knowledge.mjs';

export const PROJECT = 'gestion-reservas-viproomer';
export const PROJECTS = Object.freeze([PROJECT, 'chatbot-viproomer']);
export const POLICY = 'airbnb-public-catalog-v1';
export const GALLERY_POLICY = 'replace-four-with-full-public-backup';
export const PUBLIC_FIELDS = Object.freeze(['descripcion_breve', 'descripcion_corta', 'descripcion', 'caracteristicas', 'galeria']);
export const READ_FIELDS = Object.freeze(['nombre', ...PUBLIC_FIELDS]);
export const PREFIX = `projects/${PROJECT}/databases/(default)/documents/`;
export function projectPrefix(project = PROJECT) {
  if (!PROJECTS.includes(project)) fail('Proyecto de catálogo no autorizado.');
  return `projects/${project}/databases/(default)/documents/`;
}
const MAX_TARGETS = 100;
const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const own = (value, key) => Object.hasOwn(value, key);
const stable = value => JSON.stringify(value, (_key, item) => record(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const same = (a, b) => stable(a) === stable(b);
export const planHash = value => createHash('sha256').update(stable(value)).digest('hex');
const fail = message => { throw new Error(message); };
const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u.test(value) && Number.isFinite(Date.parse(value));
const normal = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const PRIVATE_KEY = /api.?key|token|secret|password|passwd|contrase|clave|\bpin\b|cerradura|access.?code|ssid|phone|telefono|teléfono|email|correo|guest|huesped|huésped|booker|pasaporte|private|intern[oa]/iu;
const PRIVATE_TEXT = /api[_ -]?key|access[_ -]?token|bearer\s|\bpassword\b|\bpasswd\b|contrase[nñ]a|\bclave\b|\bpin\b|cerradura|c[oó]digo\s+(?:de\s+)?(?:acceso|entrada|puerta)|\bsk-[a-z0-9]{12,}|\S+@\S+|\+\d[\d ()-]{6,}\d/iu;
const protectedCapacity = value => {
  const key = normal(String(value)).replace(/ /gu, '');
  return /capacidad|capacity|occupancy|ocupacion|aforo/u.test(key) || /^(?:max(?:imo|ima|imum)?(?:de)?)?(?:huespedes|guests|personas|pax)$/u.test(key) ||
    /^(?:guestcount|cantidad(?:de)?(?:huespedes|personas))$/u.test(key);
};
function capacityFingerprint(value, prefix = '') {
  if (Array.isArray(value)) return value.flatMap((item, index) => capacityFingerprint(item, `${prefix}[${index}]`));
  if (!record(value)) return [];
  const label = ['nombre', 'label', 'name', 'titulo', 'caracteristica', 'amenity'].find(key => typeof value[key] === 'string' && protectedCapacity(value[key]));
  if (label) return [[prefix, value]];
  return Object.entries(value).flatMap(([key, item]) => protectedCapacity(key) ? [[`${prefix}.${key}`, item]] : capacityFingerprint(item, `${prefix}.${key}`)).sort(([a], [b]) => a.localeCompare(b));
}

export function validatePath(value) {
  // The existing Hosts 803 document uses this audited legacy ID. Keep the
  // exception literal; inventory, exact identity and CAS remain mandatory.
  const match = /^propiedades\/(\d{1,30})(?:\/departamentos\/(\d{1,30}|airbnb-803))?$/u.exec(value || '');
  if (!match) fail('Documento fuera del catálogo de propiedades y departamentos existentes.');
  return { path: value, kind: match[2] ? 'unit' : 'property', propertyId: match[1], ...(match[2] ? { unitId: match[2] } : {}) };
}
function publicText(value, maximum, { empty = false, audit = false } = {}) {
  if (typeof value !== 'string' || value.length > maximum || !empty && !value.trim() || PRIVATE_TEXT.test(value) || /<script\b|<iframe\b/iu.test(value) ||
      !audit && /\b\d[\d ()-]{7,}\d\b/u.test(value)) fail('Texto fuera del contenido público revisado.');
  return audit ? value.trim() : value;
}
function characteristics(value, depth = 0) {
  if (depth > 6) fail('Características demasiado anidadas.');
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') return publicText(value, 1000, { empty: true });
  if (Array.isArray(value)) {
    if (value.length > 100) fail('Demasiadas características.');
    return value.map(item => characteristics(item, depth + 1));
  }
  if (!record(value) || Object.keys(value).length > 100) fail('Características fuera del esquema público.');
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (!key || key.length > 120 || ['__proto__', 'constructor', 'prototype'].includes(key) || PRIVATE_KEY.test(key) && !protectedCapacity(key)) fail('Una característica contiene una clave privada o reservada.');
    publicText(key, 120);
    Object.defineProperty(result, key, { value: characteristics(item, depth + 1), enumerable: true });
  }
  return result;
}
function https(value) {
  let url;
  try { url = new URL(value); } catch { fail('URL pública no válida.'); }
  if (typeof value !== 'string' || value.length > 2500 || url.protocol !== 'https:' || url.username || url.password || url.hash || url.port) fail('La URL debe ser HTTPS y no contener credenciales ni fragmentos.');
  return url;
}
export function validateListingUrl(value, listingId) {
  const url = https(value);
  if (!/^(?:www\.)?airbnb\.(?:com|com\.ar|es)$/u.test(url.hostname) || url.search) fail('La procedencia debe ser una página Airbnb observada, sin parámetros privados.');
  const id = /^\/rooms\/(\d+)\/?$/u.exec(url.pathname)?.[1] ||
    /^\/hosting\/listings\/editor\/(\d+)\/(?:details\/(?:description|photo-tour)|arrival\/(?:check-in-out|directions|house-manual))\/?$/u.exec(url.pathname)?.[1];
  if (!id || id !== listingId) fail('La URL observada no corresponde al identificador Airbnb confirmado.');
  return url.href;
}
export function validateGallery(value, { incoming = true } = {}) {
  if (!Array.isArray(value) || incoming && value.length !== 4 || value.length > 1000) fail('Cada galería importada debe contener exactamente cuatro fotos seleccionadas.');
  const seen = new Set();
  return value.map(item => {
    const originalString = typeof item === 'string';
    if (originalString && !incoming) { https(item); return item; }
    if (originalString) item = { tag: null, url: item };
    if (!record(item) || Object.keys(item).some(key => !['tag', 'url', ...(incoming ? [] : ['storagePath'])].includes(key))) fail('Una imagen tiene campos fuera de la galería pública.');
    const url = https(item.url);
    if (incoming) {
      if (!/^a[0-9]+\.muscache\.com$/u.test(url.hostname) || !/^\/(?:im\/)?pictures\//u.test(url.pathname) || [...url.searchParams.keys()].some(key => !['im_w', 'im_h', 'im_q', 'im_format', 'im_policy', 'aki_policy', 'quality', 'width', 'height', 'fit', 'auto', 'crop', 'format'].includes(key))) fail('Las fotos nuevas deben proceder del CDN público de Airbnb observado.');
      const identity = url.hostname + url.pathname;
      if (seen.has(identity)) fail('Las cuatro fotos deben ser diferentes, no variantes de tamaño de una misma imagen.');
      seen.add(identity);
    }
    if (item.tag != null) publicText(item.tag, 120, { empty: true });
    if (own(item, 'storagePath') && (typeof item.storagePath !== 'string' || item.storagePath.length > 1000 || item.storagePath.includes('..') || /[?=#\u0000-\u001f]/u.test(item.storagePath))) fail('Ruta de almacenamiento previa no válida.');
    return incoming ? { tag: item.tag ?? null, url: url.href } : structuredClone(item);
  });
}
export function validateFields(fields, { incoming = true } = {}) {
  if (!record(fields) || incoming && !Object.keys(fields).length || Object.keys(fields).some(key => !PUBLIC_FIELDS.includes(key))) fail('Sólo se pueden importar descripciones, características y galería.');
  const result = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!incoming && value === null) { result[key] = null; continue; }
    result[key] = key === 'galeria' ? validateGallery(value, { incoming }) : key === 'caracteristicas' ? characteristics(value)
      : publicText(value, key === 'descripcion' ? 12000 : 1500, { empty: !incoming });
    if (incoming && key === 'caracteristicas' && !record(value) && !Array.isArray(value)) fail('Características debe ser un objeto o lista públicos.');
    if (incoming && key === 'caracteristicas' && capacityFingerprint(value).length) fail('La capacidad actual se conserva: no se importan características de capacidad o máximo de huéspedes.');
  }
  return result;
}
function normalizedTarget(target, observedAt) {
  if (!record(target)) fail('Correspondencia de catálogo no válida.');
  const confirmed = target.confirmedMapping === true || target.mappingStatus === 'confirmed';
  if (target.confirmedMapping === false && target.mappingStatus === 'confirmed') fail('La correspondencia tiene confirmaciones contradictorias.');
  const relative = target.path ?? target.documentPath ?? null;
  const selected = relative == null && !confirmed ? null : validatePath(relative);
  const nombre = target.nombre ?? target.unitName ?? target.propertyName ?? '';
  const listingId = String(target.idAirbnb ?? target.listingId ?? '');
  const rawUrl = target.url ?? target.listingUrl ?? '';
  const evidence = target.matchingEvidence ?? target.mappingEvidence ?? '';
  const result = { path: selected?.path ?? null, nombre: publicText(nombre, 250, { empty: !confirmed, audit: true }), idAirbnb: listingId,
    url: rawUrl ? validateListingUrl(rawUrl, listingId) : '', confirmedMapping: confirmed,
    matchingEvidence: publicText(evidence, 4000, { empty: !confirmed, audit: true }), observedAt: target.observedAt ?? observedAt ?? null };
  if (result.observedAt !== null && !timestamp(result.observedAt)) fail('La fecha de observación debe ser ISO UTC.');
  if (!confirmed) return result;
  if (!/^\d{1,30}$/u.test(listingId) || !result.url || result.matchingEvidence.length < 12) fail('Falta anuncio, URL observada o evidencia suficiente para la correspondencia confirmada.');
  result.fields = validateFields(target.fields);
  if (own(target, 'expectedUpdateTime')) {
    if (!timestamp(target.expectedUpdateTime)) fail('Versión esperada de Firestore no válida.');
    result.expectedUpdateTime = target.expectedUpdateTime;
  }
  return result;
}
export function validateInput(input) {
  if (!record(input) || !PROJECTS.includes(input.project) || !Array.isArray(input.targets) || !input.targets.length || input.targets.length > MAX_TARGETS) fail('Entrada fuera del proyecto o tamaño permitido.');
  const project = input.project;
  const inventory = input.targetInventory;
  if (!record(inventory) || inventory.project !== project || typeof inventory.sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(inventory.sha256) || !Array.isArray(inventory.paths) ||
      !inventory.paths.length || inventory.paths.length > 1000 || new Set(inventory.paths).size !== inventory.paths.length) fail('Falta el manifiesto técnico del inventario del proyecto de destino verificado.');
  inventory.paths.forEach(validatePath);
  const targets = input.targets.map(target => normalizedTarget(target, input.observedAt));
  const paths = targets.map(target => target.path).filter(Boolean);
  if (new Set(paths).size !== paths.length) fail('Un documento tiene más de una correspondencia en el lote.');
  const units = targets.filter(target => target.confirmedMapping && validatePath(target.path).kind === 'unit');
  if (new Set(units.map(target => target.idAirbnb)).size !== units.length) fail('Un mismo anuncio no puede importarse en dos unidades diferentes.');
  if (targets.some(target => target.confirmedMapping && !inventory.paths.includes(target.path))) fail('Un destino confirmado no figura en el inventario verificado de este proyecto.');
  return { project, targetInventory: { project, sha256: inventory.sha256.toLowerCase(), paths: [...inventory.paths] }, targets };
}
function beforeDocument(target, before, project) {
  if (!record(before) || before.name !== projectPrefix(project) + target.path || !timestamp(before.updateTime) || !record(before.fields) || Object.keys(before.fields).some(key => !READ_FIELDS.includes(key))) fail('La lectura previa no corresponde al documento, proyecto y máscara públicos revisados.');
  if (typeof before.fields.nombre !== 'string' || normal(before.fields.nombre) !== normal(target.nombre)) fail('El nombre existente no coincide con el destino confirmado.');
  publicText(before.fields.nombre, 250, { audit: true });
  validateFields(Object.fromEntries(Object.entries(before.fields).filter(([key]) => key !== 'nombre')), { incoming: false });
  if (target.expectedUpdateTime && target.expectedUpdateTime !== before.updateTime) fail('El inventario cambió antes de preparar el plan.');
  return structuredClone(before);
}
function mergeFeatures(before, incoming) {
  if (!record(before) || !record(incoming)) return structuredClone(incoming);
  const result = structuredClone(before);
  for (const [key, value] of Object.entries(incoming)) Object.defineProperty(result, key, { value: record(value) && record(before[key]) ? mergeFeatures(before[key], value) : structuredClone(value), enumerable: true, configurable: true, writable: true });
  return result;
}
export function buildEntry(target, before, { project = PROJECT } = {}) {
  if (target.confirmedMapping !== true) fail('No se escribe una correspondencia ambigua o sin confirmar.');
  const original = beforeDocument(target, before, project), after = {}, changes = [], warnings = [];
  for (const [key, value] of Object.entries(target.fields)) {
    const next = key === 'caracteristicas' ? mergeFeatures(original.fields[key], value) : structuredClone(value);
    if (key === 'caracteristicas' && !same(capacityFingerprint(original.fields[key]), capacityFingerprint(next))) fail('La importación no puede alterar ni eliminar la capacidad actual.');
    if (same(original.fields[key], next)) continue;
    after[key] = next; changes.push(key);
    if (key === 'galeria') warnings.push({ code: 'gallery_replacement', previousCount: Array.isArray(original.fields.galeria) ? original.fields.galeria.length : 0,
      selectedCount: 4, policy: GALLERY_POLICY, originalsBackedUp: true });
    else if (original.fields[key] != null && original.fields[key] !== '') warnings.push({ code: 'reviewed_public_field_update', field: key });
  }
  return { project, path: target.path, expectedUpdateTime: original.updateTime, before: original, after, changes, warnings };
}
function mapping(target) {
  return { path: target.path, nombre: target.nombre, idAirbnb: target.idAirbnb, url: target.url,
    confirmedMapping: target.confirmedMapping, matchingEvidence: target.matchingEvidence, observedAt: target.observedAt };
}
export async function preparePlan(input, transport, { now = () => new Date().toISOString() } = {}) {
  const content = validateInput(input), confirmed = content.targets.filter(target => target.confirmedMapping);
  if (transport.project !== content.project) fail('El transporte no corresponde al proyecto explícito del inventario.');
  const entries = await Promise.all(confirmed.map(async target => buildEntry(target, await transport.read(target.path), { project: content.project })));
  return { policy: POLICY, project: content.project, preparedAt: now(), galleryPolicy: GALLERY_POLICY, input: content, entries,
    mapping: content.targets.map(mapping), skipped: content.targets.filter(target => !target.confirmedMapping).map(target => ({ ...mapping(target), reason: 'mapping_not_confirmed' })) };
}
export function assertPlan(plan) {
  if (!record(plan) || plan.policy !== POLICY || !PROJECTS.includes(plan.project) || plan.input?.project !== plan.project || plan.galleryPolicy !== GALLERY_POLICY || !timestamp(plan.preparedAt)) fail('Plan de catálogo no válido.');
  const content = validateInput(plan.input), confirmed = content.targets.filter(target => target.confirmedMapping);
  if (!same(content, plan.input) || !Array.isArray(plan.entries) || confirmed.length !== plan.entries.length || !same(plan.mapping, content.targets.map(mapping)) ||
      !same(plan.skipped, content.targets.filter(target => !target.confirmedMapping).map(target => ({ ...mapping(target), reason: 'mapping_not_confirmed' })))) fail('El registro de correspondencias fue alterado.');
  for (let index = 0; index < confirmed.length; index++) if (!same(buildEntry(confirmed[index], plan.entries[index].before, { project: plan.project }), plan.entries[index])) fail('El plan o respaldo público cambió después de prepararlo.');
  return plan;
}
const expectedFields = entry => ({ ...entry.before.fields, ...entry.after });
export function commitWrites(entries, { rollback = false, versions = new Map(), project = PROJECT } = {}) {
  const prefix = projectPrefix(project);
  return entries.filter(entry => entry.changes.length).map(entry => {
    if (entry.project !== project || entry.before.name !== prefix + entry.path) fail('El lote mezcla destinos de proyectos diferentes.');
    const values = rollback ? Object.fromEntries(entry.changes.filter(key => own(entry.before.fields, key)).map(key => [key, entry.before.fields[key]])) : entry.after;
    return { update: { name: prefix + entry.path, fields: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, encodeValue(value)])) },
      updateMask: { fieldPaths: entry.changes }, currentDocument: { updateTime: rollback ? versions.get(entry.path) : entry.expectedUpdateTime } };
  });
}
export function createCatalogTransport(accessToken, fetchImpl = fetch, { project = PROJECT } = {}) {
  const prefix = projectPrefix(project);
  if (typeof accessToken !== 'string' || !accessToken) fail('Se requiere una sesión Firebase existente.');
  async function request(url, options = {}) {
    const response = await fetchImpl(url, { ...options, headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(25000) });
    if (!response.ok) fail(`Firestore rechazó la operación acotada (HTTP ${response.status}); no se muestran detalles privados.`);
    return response.json();
  }
  return {
    project,
    async read(relative) {
      validatePath(relative);
      const url = new URL('https://firestore.googleapis.com/v1/' + prefix + relative);
      READ_FIELDS.forEach(field => url.searchParams.append('mask.fieldPaths', field));
      const doc = await request(url.href);
      if (doc.name !== prefix + relative) fail('Firestore devolvió un documento o proyecto diferente del solicitado.');
      const result = { name: doc.name, updateTime: doc.updateTime, fields: Object.fromEntries(Object.entries(doc.fields || {}).map(([key, value]) => [key, decodeValue(value)])) };
      if (Object.keys(result.fields).some(key => !READ_FIELDS.includes(key))) fail('Firestore devolvió campos fuera de la máscara pública.');
      return result;
    },
    async commit(writes) {
      if (!Array.isArray(writes) || !writes.length || writes.length > MAX_TARGETS || new Set(writes.map(write => write.update?.name)).size !== writes.length) fail('Commit vacío, duplicado o demasiado grande.');
      for (const write of writes) {
        const name = write.update?.name;
        if (!name?.startsWith(prefix) || Object.keys(write).some(key => !['update', 'updateMask', 'currentDocument'].includes(key)) || !record(write.currentDocument) || Object.keys(write.currentDocument).length !== 1 || !timestamp(write.currentDocument.updateTime)) fail('Escritura fuera de alcance, proyecto o sin CAS.');
        validatePath(name.slice(prefix.length));
        const mask = write.updateMask?.fieldPaths, fields = write.update.fields;
        if (!Array.isArray(mask) || !mask.length || new Set(mask).size !== mask.length || mask.some(key => !PUBLIC_FIELDS.includes(key)) || !record(fields) || Object.keys(fields).some(key => !mask.includes(key))) fail('Escritura fuera de la máscara pública revisada.');
        validateFields(Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)])), { incoming: false });
      }
      return request(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents:commit`, { method: 'POST', body: JSON.stringify({ writes }) });
    },
  };
}
export async function applyPlan(plan, transport) {
  assertPlan(plan);
  if (transport.project !== plan.project) fail('El transporte no corresponde al proyecto explícito del plan.');
  const current = await Promise.all(plan.entries.map(entry => transport.read(entry.path))), pending = [];
  for (let index = 0; index < plan.entries.length; index++) {
    const entry = plan.entries[index], doc = current[index];
    if (doc.name !== entry.before.name || !timestamp(doc.updateTime)) fail('El documento consultado cambió.');
    if (same(doc.fields, expectedFields(entry))) continue;
    if (doc.updateTime !== entry.expectedUpdateTime || !same(doc.fields, entry.before.fields)) fail('Un documento cambió después de preparar el lote. No se escribe nada.');
    pending.push(entry);
  }
  const writes = commitWrites(pending, { project: plan.project });
  if (writes.length) await transport.commit(writes);
  const verified = await verifyPlan(plan, transport);
  return { writtenDocuments: writes.length, alreadyApplied: plan.entries.length - writes.length, documents: verified };
}
export async function verifyPlan(plan, transport, { restored = false } = {}) {
  assertPlan(plan);
  if (transport.project !== plan.project) fail('El transporte no corresponde al proyecto explícito del plan.');
  return Promise.all(plan.entries.map(async entry => {
    const doc = await transport.read(entry.path);
    if (doc.name !== entry.before.name || !timestamp(doc.updateTime) || !same(doc.fields, restored ? entry.before.fields : expectedFields(entry))) fail('La verificación del catálogo público no coincide con el plan.');
    return { path: entry.path, updateTime: doc.updateTime, publicHash: planHash(doc.fields), verified: true };
  }));
}
export async function rollbackPlan(plan, receipt, transport) {
  assertPlan(plan);
  if (transport.project !== plan.project) fail('El transporte no corresponde al proyecto explícito del plan.');
  if (!record(receipt) || receipt.planHash !== planHash(plan) || !Array.isArray(receipt.result?.documents) || receipt.result.documents.length !== plan.entries.length) fail('El recibo no corresponde a este respaldo.');
  const current = await Promise.all(plan.entries.map(entry => transport.read(entry.path))), versions = new Map(), pending = [];
  for (let index = 0; index < plan.entries.length; index++) {
    const entry = plan.entries[index], doc = current[index], version = receipt.result.documents.find(item => item.path === entry.path);
    if (doc.name !== entry.before.name || !timestamp(doc.updateTime)) fail('Documento de restauración diferente del respaldo.');
    if (same(doc.fields, entry.before.fields)) continue;
    if (!version || !timestamp(version.updateTime) || doc.updateTime !== version.updateTime || !same(doc.fields, expectedFields(entry))) fail('El catálogo cambió después de importarlo; no se sobrescribe durante la restauración.');
    versions.set(entry.path, doc.updateTime); pending.push(entry);
  }
  const writes = commitWrites(pending, { rollback: true, versions, project: plan.project });
  if (writes.length) await transport.commit(writes);
  return { restoredDocuments: writes.length, alreadyRestored: plan.entries.length - writes.length, documents: await verifyPlan(plan, transport, { restored: true }) };
}
async function writeOnce(file, value) {
  await fs.writeFile(file, JSON.stringify(value, null, 2), { flag: 'wx' });
}
async function cli() {
  const [action, inputFile, outputFile] = process.argv.slice(2);
  if (!['--prepare', '--apply', '--verify', '--rollback'].includes(action) || !inputFile || action === '--prepare' && !outputFile) fail('Usar --prepare content.json plan.json | --apply plan.json | --verify plan.json | --rollback plan.json receipt.json.');
  const input = JSON.parse(await fs.readFile(path.resolve(inputFile), 'utf8'));
  if (action === '--prepare') validateInput(input); else assertPlan(input);
  const { getExistingFirebaseCliAccessToken } = await import('../.integration-staging/firebase-cli-read-token.mjs');
  const { accessToken } = await getExistingFirebaseCliAccessToken(), transport = createCatalogTransport(accessToken, fetch, { project: input.project });
  if (action === '--prepare') {
    const plan = await preparePlan(input, transport);
    await writeOnce(path.resolve(outputFile), plan);
    console.log(JSON.stringify({ prepared: true, plan: path.resolve(outputFile), planHash: planHash(plan), entries: plan.entries.map(({ path, changes, warnings }) => ({ path, changes, warnings })), skipped: plan.skipped.map(({ path, reason }) => ({ path, reason })) }));
    return;
  }
  const receiptFile = path.resolve(inputFile) + '.receipt.json';
  if (action === '--apply') {
    let receipt;
    try { receipt = JSON.parse(await fs.readFile(receiptFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (receipt && receipt.planHash !== planHash(input)) fail('El recibo local pertenece a otro plan.');
    const result = await applyPlan(input, transport);
    if (!receipt) await writeOnce(receiptFile, { policy: POLICY, appliedAt: new Date().toISOString(), planHash: planHash(input), result, mapping: input.mapping });
    console.log(JSON.stringify({ action, writtenDocuments: result.writtenDocuments, alreadyApplied: result.alreadyApplied, receipt: receiptFile }));
  } else if (action === '--verify') console.log(JSON.stringify({ action, documents: await verifyPlan(input, transport) }));
  else {
    if (!outputFile) fail('La restauración requiere el recibo del lote aplicado.');
    const receipt = JSON.parse(await fs.readFile(path.resolve(outputFile), 'utf8')), result = await rollbackPlan(input, receipt, transport);
    await writeOnce(path.resolve(inputFile) + '.rollback-receipt.json', { rolledBackAt: new Date().toISOString(), planHash: planHash(input), result });
    console.log(JSON.stringify({ action, restoredDocuments: result.restoredDocuments, alreadyRestored: result.alreadyRestored }));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli().catch(error => { console.error(error.message || 'No se pudo completar la importación pública.'); process.exitCode = 1; });
