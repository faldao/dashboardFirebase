import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { StudioHttpError } from './http-api-secrets.mjs';

export const RESGUARDOS_COLLECTION = 'studio_resguardos';
export const MAX_RESGUARDO_BYTES = 8 * 1024 * 1024;
const PART_BYTES = 384 * 1024;
const MAX_PARTS = Math.ceil(MAX_RESGUARDO_BYTES / PART_BYTES);
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const SECRET = /^(?:password|token|access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|private[_-]?key|secret)$/iu;
const SECRET_HEADER = /^(?:authorization|proxy-authorization|x-api-key|api-key)$/iu;
const TEMPLATE = /^\s*(?:Bearer\s+|Basic\s+)?\{\{[^{}]+\}\}\s*$/iu;
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const sha = value => createHash('sha256').update(value).digest('hex');
const invalid = message => { throw new StudioHttpError(400, message); };

function assertReferences(value, depth = 0) {
  if (depth > 48) invalid('El resguardo tiene demasiados niveles de configuración.');
  if (!value || typeof value !== 'object') return;
  for (const [name, item] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(name)) invalid('La configuración contiene un campo reservado.');
    if (SECRET.test(name) && item != null && item !== '' && !(typeof item === 'string' && TEMPLATE.test(item))) {
      invalid('El resguardo admite referencias a credenciales, no secretos incluidos en la configuración.');
    }
    if (name === 'body' && typeof item === 'string') {
      try { assertReferences(JSON.parse(item), depth + 1); } catch (error) { if (error instanceof StudioHttpError) throw error; }
    } else assertReferences(item, depth + 1);
  }
  if (typeof value.key === 'string' && SECRET_HEADER.test(value.key.trim()) && typeof value.value === 'string' && value.value.trim() && !TEMPLATE.test(value.value)) {
    invalid('Los headers de autenticación deben usar referencias a credenciales.');
  }
  if (typeof value.url === 'string') {
    let url;
    try { url = new URL(value.url); } catch { return; }
    if (url.username || url.password || [...url.searchParams].some(([name, item]) => SECRET.test(name) && item && !TEMPLATE.test(item))) {
      invalid('La URL no debe contener secretos; usá una credencial del backend.');
    }
  }
}

function workspace(input) {
  if (!object(input) || !Array.isArray(input.flows) || input.flows.length > 200 || !Array.isArray(input.genericApis) || input.genericApis.length > 500 || input.flows.some(flow => !object(flow) || typeof flow.id !== 'string' || !Array.isArray(flow.steps)) || new Set(input.flows.map(flow => flow.id)).size !== input.flows.length) {
    invalid('Revisá el espacio de trabajo completo que querés resguardar.');
  }
  assertReferences(input);
  return input;
}

function metadata(id, record) {
  if (!ID.test(id || '') || !object(record) || record.version !== 1 || typeof record.owner !== 'string' || !record.owner || typeof record.nombre !== 'string' || !record.nombre.trim() || record.nombre.length > 120 || !Number.isSafeInteger(record.creado_en) || record.creado_en < 0 || !Number.isSafeInteger(record.bytes) || record.bytes < 1 || record.bytes > MAX_RESGUARDO_BYTES || !Number.isSafeInteger(record.partes) || record.partes < 1 || record.partes > MAX_PARTS || record.partes !== Math.ceil(record.bytes / PART_BYTES) || !/^[a-f0-9]{64}$/u.test(record.sha256 || '') || !['flujos', 'versiones', 'prompts'].every(field => Number.isSafeInteger(record[field]) && record[field] >= 0)) return null;
  return { id, nombre: record.nombre, creado_en: record.creado_en, bytes: record.bytes, partes: record.partes, sha256: record.sha256, flujos: record.flujos, versiones: record.versiones, prompts: record.prompts };
}

function aad(meta, owner, index) {
  return Buffer.from(JSON.stringify(['studio-resguardo.v1', meta, owner, index]));
}
function seal(bytes, meta, owner, index, key) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(meta, owner, index));
  return { iv, ciphertext: Buffer.concat([cipher.update(bytes), cipher.final()]), tag: cipher.getAuthTag() };
}
function open(box, meta, owner, index, key) {
  if (!object(box)) throw new Error('Missing part');
  const iv = Buffer.from(box.iv || []), tag = Buffer.from(box.tag || []), ciphertext = Buffer.from(box.ciphertext || []);
  if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length || ciphertext.length > PART_BYTES) throw new Error('Invalid part');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad(meta, owner, index)); decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
const partId = index => String(index).padStart(3, '0');

/** Server/operator-only immutable copies. Never access credential documents. */
export function createResguardoStore(collection, encryptionKey, { loadPrompts, now = Date.now } = {}) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32 || typeof loadPrompts !== 'function') throw new Error('Invalid resguardo store configuration');
  return {
    async create(input, owner) {
      if (!object(input) || typeof input.nombre !== 'string' || !input.nombre.trim() || input.nombre.trim().length > 120 || typeof owner !== 'string' || !owner || owner.length > 128) invalid('Indicá un nombre para el resguardo.');
      const savedWorkspace = workspace(input.workspace);
      if (input.manifiesto != null && !object(input.manifiesto)) invalid('El manifiesto del resguardo debe ser un objeto.');
      assertReferences(input.manifiesto);
      const prompts = await loadPrompts();
      if (!Array.isArray(prompts) || prompts.length > 500 || prompts.some(prompt => !object(prompt) || typeof prompt.id !== 'string')) throw new StudioHttpError(503, 'No se pudo obtener la copia completa de los prompts.');
      assertReferences(prompts);
      const content = { workspace: savedWorkspace, prompts, manifiesto: input.manifiesto || {} };
      const bytes = Buffer.from(JSON.stringify(content), 'utf8');
      if (bytes.length > MAX_RESGUARDO_BYTES) throw new StudioHttpError(413, 'El resguardo completo supera los 8 MiB.');
      const id = randomUUID(), createdAt = now();
      const stored = { version: 1, owner, nombre: input.nombre.trim(), creado_en: createdAt, bytes: bytes.length, partes: Math.ceil(bytes.length / PART_BYTES), sha256: sha(bytes), flujos: savedWorkspace.flows.length, versiones: savedWorkspace.flows.reduce((count, flow) => count + (Array.isArray(flow.versions) ? flow.versions.length : 0), 0), prompts: prompts.length };
      const meta = metadata(id, stored);
      if (!meta) throw new StudioHttpError(503, 'No se pudo preparar el resguardo.');
      const ref = collection.doc(id), batch = collection.firestore.batch();
      batch.create(ref, stored);
      for (let index = 0; index < stored.partes; index++) {
        batch.create(ref.collection('partes').doc(partId(index)), seal(bytes.subarray(index * PART_BYTES, (index + 1) * PART_BYTES), meta, owner, index, encryptionKey));
      }
      await batch.commit();
      return meta;
    },
    async list(owner) {
      const result = await collection.where('owner', '==', owner).limit(100).get();
      return result.docs.flatMap(doc => {
        const record = doc.data();
        const meta = record.owner === owner ? metadata(doc.id, record) : null;
        return meta ? [meta] : [];
      }).sort((left, right) => right.creado_en - left.creado_en);
    },
    async load(id, owner) {
      if (!ID.test(id || '')) throw new StudioHttpError(404, 'No se encontró este resguardo para tu cuenta.');
      const ref = collection.doc(id), snapshot = await ref.get(), stored = snapshot.exists ? snapshot.data() : null;
      if (!stored || stored.owner !== owner) throw new StudioHttpError(404, 'No se encontró este resguardo para tu cuenta.');
      const meta = metadata(id, stored);
      if (!meta) throw new StudioHttpError(409, 'El resguardo está incompleto o fue alterado.');
      try {
        const references = Array.from({ length: stored.partes }, (_, index) => ref.collection('partes').doc(partId(index)));
        const parts = await collection.firestore.getAll(...references);
        if (parts.length !== stored.partes) throw new Error('Missing parts');
        const bytes = Buffer.concat(parts.map((part, index) => {
          if (!part.exists) throw new Error('Missing part');
          return open(part.data(), meta, owner, index, encryptionKey);
        }));
        if (bytes.length !== stored.bytes || sha(bytes) !== stored.sha256) throw new Error('Integrity mismatch');
        const content = JSON.parse(bytes.toString('utf8'));
        return { resguardo: meta, ...content };
      } catch { throw new StudioHttpError(409, 'El resguardo está incompleto o fue alterado.'); }
    },
  };
}
