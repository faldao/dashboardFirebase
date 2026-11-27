import { randomUUID } from 'node:crypto';
import { MEDIA_ASSETS_COLLECTION, MEDIA_BLOBS_COLLECTION, MEDIA_PIPELINE_VERSION, MEDIA_MIMES, assetId, blobId, publicMedia, fail } from './policy.mjs';

const LEASE_MS = 120000;
const imageUrl = entry => typeof entry === 'string' ? entry : entry?.url;
export function createCatalogMediaStore(database, { now = Date.now } = {}) {
  const assets = database.collection(MEDIA_ASSETS_COLLECTION), blobs = database.collection(MEDIA_BLOBS_COLLECTION);
  const catalog = scope => database.doc(scope.path);
  const stamp = () => new Date(now()).toISOString();
  async function catalogRead(scope, transaction) {
    const [document] = await (transaction || database).getAll(catalog(scope), { fieldMask: ['nombre', 'galeria'] });
    if (!document.exists) fail(404, 'CATALOG_NOT_FOUND', 'No se encontró ese alojamiento en el catálogo.');
    const fields = document.data();
    if (!Array.isArray(fields.galeria) || fields.galeria.length > 500) fail(400, 'INVALID_GALLERY', 'El alojamiento no tiene una galería registrada dentro del límite admitido.');
    return fields;
  }
  async function owned(id, owner, transaction) {
    const ref = assets.doc(id), document = transaction ? await transaction.get(ref) : await ref.get();
    if (!document.exists || document.data().owner !== owner) fail(404, 'MEDIA_NOT_FOUND', 'No se encontró esta foto para tu cuenta.');
    return document.data();
  }
  return {
    readCatalog: catalogRead,
    async prepare(owner, scope, index, url) {
      const id = assetId(owner, scope, url), ref = assets.doc(id);
      return database.runTransaction(async transaction => {
        const document = await transaction.get(ref);
        if (document.exists) {
          const record = document.data();
          if (record.owner !== owner || record.scope.path !== scope.path || record.sourceUrl !== url || record.pipeline !== MEDIA_PIPELINE_VERSION) fail(409, 'MEDIA_SCOPE_CONFLICT', 'La referencia de la foto no coincide con este alojamiento.');
          return record;
        }
        const record = { id, schemaVersion: 1, owner, scope, photoIndex: index, sourceUrl: url, pipeline: MEDIA_PIPELINE_VERSION, status: 'pending', createdAt: stamp(), updatedAt: stamp() };
        transaction.create(ref, record); return record;
      });
    },
    load: owned,
    async find(owner, scope, url) {
      const id = assetId(owner, scope, url), doc = await assets.doc(id).get();
      return doc.exists && doc.data().owner === owner ? doc.data() : null;
    },
    async claimAsset(id, owner) {
      return database.runTransaction(async transaction => {
        const record = await owned(id, owner, transaction);
        if (record.status === 'ready') return { record, ready: true };
        if (record.status === 'processing' && record.lease?.until > now()) return { record, busy: true };
        const lease = { token: randomUUID(), until: now() + LEASE_MS };
        const next = { ...record, status: 'processing', lease, updatedAt: stamp(), errorCode: null };
        transaction.set(assets.doc(id), next); return { record: next, lease };
      });
    },
    async linkBlob(id, owner, lease, contentHash) {
      return database.runTransaction(async transaction => {
        const record = await owned(id, owner, transaction);
        if (record.lease?.token !== lease.token) fail(409, 'MEDIA_LEASE_LOST', 'Otra tarea tomó el procesamiento de la foto.');
        transaction.set(assets.doc(id), { ...record, blobId: blobId(contentHash), contentHash, updatedAt: stamp() });
      });
    },
    async claimBlob(contentHash) {
      const id = blobId(contentHash), ref = blobs.doc(id);
      return database.runTransaction(async transaction => {
        const document = await transaction.get(ref), current = document.exists ? document.data() : null;
        if (current?.status === 'ready') return { ready: true, record: current };
        if (current?.status === 'processing' && current.lease?.until > now()) return { busy: true, record: current };
        const lease = { token: randomUUID(), until: now() + LEASE_MS }, record = { id, contentHash, pipeline: MEDIA_PIPELINE_VERSION, status: 'processing', lease, createdAt: current?.createdAt || stamp(), updatedAt: stamp() };
        transaction.set(ref, record); return { lease, record };
      });
    },
    async readyBlob(id, lease, variants) {
      return database.runTransaction(async transaction => {
        const ref = blobs.doc(id), document = await transaction.get(ref), record = document.exists ? document.data() : null;
        if (!record || record.lease?.token !== lease.token || record.lease.until <= now()) fail(409, 'MEDIA_LEASE_LOST', 'La tarea de procesamiento perdió su turno.');
        if (!variants.original || variants.original.sha256 !== record.contentHash || !MEDIA_MIMES.has(variants.original.mime) || !Number.isSafeInteger(variants.original.bytes) || variants.original.bytes < 1 || !/^https:\/\//u.test(variants.original.url || '')) fail(409, 'MEDIA_INCOMPLETE', 'El original conservado no está verificado.');
        const next = { ...record, status: 'ready', variants, lease: null, updatedAt: stamp() }; publicMedia(next);
        transaction.set(ref, next); return next;
      });
    },
    async getBlob(id) { const doc = await blobs.doc(id).get(); return doc.exists ? doc.data() : null; },
    async attach(id, owner) {
      return database.runTransaction(async transaction => {
        const record = await owned(id, owner, transaction);
        if (!record.blobId) return record;
        const document = await transaction.get(blobs.doc(record.blobId)), blob = document.exists ? document.data() : null;
        if (blob?.status !== 'ready') return record;
        if (blob.contentHash !== record.contentHash || blob.pipeline !== MEDIA_PIPELINE_VERSION) fail(409, 'MEDIA_SCOPE_CONFLICT', 'La foto conservada no coincide con la asociación del catálogo.');
        const fields = await catalogRead(record.scope, transaction);
        if (imageUrl(fields.galeria[record.photoIndex]) !== record.sourceUrl) fail(409, 'CATALOG_CHANGED', 'La galería cambió. Volvé a elegir la foto vigente antes de asociar las variantes.');
        const media = publicMedia(blob);
        const alreadyAttached = entry => {
          if (imageUrl(entry) !== record.sourceUrl || entry?.media?.schemaVersion !== 1) return false;
          try { return JSON.stringify(publicMedia({ ...entry.media, variants: { thumbnail: entry.media.thumbnail, gallery: entry.media.gallery } })) === JSON.stringify(media); }
          catch { return false; }
        };
        if (record.status === 'ready' && fields.galeria.filter(entry => imageUrl(entry) === record.sourceUrl).every(alreadyAttached)) return record;
        const galeria = fields.galeria.map(entry => imageUrl(entry) === record.sourceUrl ? { ...(typeof entry === 'string' ? { url: entry } : entry), media } : entry);
        const next = { ...record, status: 'ready', variants: blob.variants, lease: null, updatedAt: stamp(), errorCode: null };
        transaction.set(catalog(record.scope), { galeria }, { merge: true }); transaction.set(assets.doc(id), next);
        return next;
      });
    },
    async failAsset(id, owner, lease, code) {
      return database.runTransaction(async transaction => {
        const record = await owned(id, owner, transaction); if (record.lease?.token !== lease?.token) return false;
        transaction.set(assets.doc(id), { ...record, status: 'failed', errorCode: /^[A-Z_]{1,60}$/u.test(code || '') ? code : 'MEDIA_PROCESSING_FAILED', lease: null, updatedAt: stamp() }); return true;
      });
    },
    async failBlob(id, lease) {
      return database.runTransaction(async transaction => {
        const ref = blobs.doc(id), doc = await transaction.get(ref); if (!doc.exists || doc.data().lease?.token !== lease?.token) return false;
        transaction.set(ref, { ...doc.data(), status: 'failed', lease: null, updatedAt: stamp() }); return true;
      });
    },
  };
}
