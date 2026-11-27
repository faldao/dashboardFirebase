import { randomUUID } from 'node:crypto';
import { MEDIA_PIPELINE_VERSION, sha256, fail } from './policy.mjs';

/** Immutable content-addressed objects. A retry verifies existing bytes by the
 * recorded encoded checksum rather than overwriting an original or variant. */
export function createMediaStorage({ bucket, downloadURL }) {
  if (!bucket || typeof downloadURL !== 'function') throw new Error('Invalid media storage adapter');
  return {
    async check() {
      try { const [metadata] = await bucket.getMetadata(); return { bucket: bucket.name, accessible: Boolean(metadata.name) }; }
      catch { fail(503, 'STORAGE_UNAVAILABLE', 'No se pudo acceder al bucket de fotos. Revisá su existencia y los permisos del servicio.'); }
    },
    async put(contentHash, kind, image) {
      const filename = kind === 'original' ? `original.${image.extension}` : kind === 'thumbnail' ? 'thumbnail-800.jpg' : 'gallery-1600.jpg';
      const storagePath = `catalog-media/${MEDIA_PIPELINE_VERSION}/${contentHash}/${filename}`, file = bucket.file(storagePath);
      const encodedHash = sha256(image.buffer);
      try {
        await file.save(image.buffer, { resumable: false, validation: 'crc32c', preconditionOpts: { ifGenerationMatch: 0 }, metadata: {
          contentType: image.mime, cacheControl: 'public,max-age=31536000,immutable', metadata: {
            pipeline: MEDIA_PIPELINE_VERSION, contentHash, encodedHash, kind, firebaseStorageDownloadTokens: randomUUID(),
          },
        } });
      } catch (error) {
        if (Number(error?.code) !== 412) fail(503, 'STORAGE_WRITE_FAILED', 'No se pudo conservar la foto en Storage. Revisá los permisos de creación de objetos.');
      }
      try {
        const [metadata] = await file.getMetadata();
        if (metadata.contentType !== image.mime || Number(metadata.size) !== image.bytes || metadata.metadata?.contentHash !== contentHash || metadata.metadata?.encodedHash !== encodedHash || metadata.metadata?.kind !== kind || metadata.metadata?.pipeline !== MEDIA_PIPELINE_VERSION) fail(409, 'STORAGE_OBJECT_CONFLICT', 'El objeto existente no coincide con la variante verificada.');
        const url = await downloadURL(file);
        return { url, storagePath, generation: String(metadata.generation), mime: image.mime, bytes: image.bytes, width: image.width, height: image.height, sha256: encodedHash };
      } catch (error) {
        if (error?.code === 'STORAGE_OBJECT_CONFLICT') throw error;
        fail(503, 'STORAGE_VERIFY_FAILED', 'No se pudo verificar la foto conservada ni su URL de descarga.');
      }
    },
  };
}
