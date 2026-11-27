import { catalogScope, photoIndex, sourceUrl, sha256, MediaError, fail, publicVariant } from './policy.mjs';
import { downloadCatalogPhoto } from './download.mjs';
import { transformCatalogPhoto } from './transform.mjs';

const photoUrl = entry => typeof entry === 'string' ? entry : entry?.url;
function publicAsset(record) {
  if (!record) return null;
  const variant = value => value ? { url: value.url, mime: value.mime, bytes: value.bytes, width: value.width, height: value.height } : null;
  return { assetId: record.id, status: record.status, propertyId: record.scope.propertyId, unitId: record.scope.unitId, photoIndex: record.photoIndex,
    sourceUrl: record.sourceUrl, ...(record.contentHash ? { contentHash: record.contentHash } : {}),
    ...(record.status === 'ready' ? { variants: { original: variant(record.variants.original), thumbnail: publicVariant(record.variants.thumbnail), gallery: publicVariant(record.variants.gallery) } } : {}),
    ...(record.errorCode ? { errorCode: record.errorCode } : {}), createdAt: record.createdAt, updatedAt: record.updatedAt };
}

export function createCatalogMediaService({ store, storage, sourceBuckets, download = downloadCatalogPhoto, transform = transformCatalogPhoto }) {
  async function selected(input) {
    const scope = catalogScope(input), index = photoIndex(input.photoIndex), fields = await store.readCatalog(scope);
    const url = photoUrl(fields.galeria[index]); sourceUrl(url, { sourceBuckets });
    return { scope, index, url, fields };
  }
  return {
    async list(input, owner) {
      const scope = catalogScope(input), fields = await store.readCatalog(scope);
      const photos = await Promise.all(fields.galeria.map(async (entry, index) => {
        const url = photoUrl(entry); let allowed = true;
        try { sourceUrl(url, { sourceBuckets }); } catch { allowed = false; }
        const saved = allowed ? await store.find(owner, scope, url) : null;
        return { photoIndex: index, url, alt: typeof entry?.tag === 'string' ? entry.tag : '', eligible: allowed, status: saved?.status || 'pending', asset: publicAsset(saved) };
      }));
      return { scope: { propertyId: scope.propertyId, unitId: scope.unitId, name: fields.nombre || '' }, photos };
    },
    async status(input, owner) {
      const { scope, url } = await selected(input), record = await store.find(owner, scope, url);
      return { asset: publicAsset(record?.blobId && record.status !== 'ready' ? await store.attach(record.id, owner) : record) };
    },
    async optimize(input, owner) {
      const { scope, index, url } = await selected(input), prepared = await store.prepare(owner, scope, index, url);
      if (prepared.blobId) {
        const attached = await store.attach(prepared.id, owner);
        if (attached.status === 'ready') return { asset: publicAsset(attached), cached: true };
      }
      const claim = await store.claimAsset(prepared.id, owner);
      if (claim.ready || claim.busy) return { asset: publicAsset(claim.record), cached: Boolean(claim.ready) };
      let blob;
      try {
        await storage.check();
        const original = await download(url, { sourceBuckets });
        const contentHash = sha256(original.buffer);
        await store.linkBlob(prepared.id, owner, claim.lease, contentHash);
        blob = await store.claimBlob(contentHash);
        if (blob.busy) return { asset: publicAsset(await store.load(prepared.id, owner)), cached: false };
        if (!blob.ready) {
          const images = await transform(original.buffer);
          if (images.contentHash !== contentHash) fail(409, 'IMAGE_HASH_CONFLICT', 'La foto procesada no coincide con el original descargado.');
          const variants = {};
          for (const name of ['original', 'thumbnail', 'gallery']) variants[name] = await storage.put(contentHash, name, images[name]);
          blob.record = await store.readyBlob(blob.record.id, blob.lease, variants);
        }
        return { asset: publicAsset(await store.attach(prepared.id, owner)), cached: Boolean(blob.ready) };
      } catch (error) {
        if (blob?.lease) await store.failBlob(blob.record.id, blob.lease).catch(() => {});
        await store.failAsset(prepared.id, owner, claim.lease, error instanceof MediaError ? error.code : 'MEDIA_PROCESSING_FAILED').catch(() => {});
        if (error instanceof MediaError) throw error;
        fail(503, 'MEDIA_PROCESSING_FAILED', 'No se pudo completar el procesamiento de la foto.');
      }
    },
  };
}
