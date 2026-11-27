import { loadAgentServices } from '../studio/agents-server.mjs';
import { MEDIA_BUCKET, fail } from './policy.mjs';
import { createCatalogMediaStore } from './store.mjs';
import { createCatalogMediaService } from './service.mjs';
import { createMediaStorage } from './storage.mjs';

let pending;
export async function loadMediaServices() {
  if (!pending) {
    pending = (async () => {
      const services = await loadAgentServices();
      const bucketName = process.env.STUDIO_MEDIA_STORAGE_BUCKET || MEDIA_BUCKET;
      if (!/^[a-z0-9][a-z0-9.-]{2,220}$/u.test(bucketName)) fail(503, 'STORAGE_NOT_CONFIGURED', 'El nombre del bucket de fotos no es válido.');
      const { getStorage, getDownloadURL } = await import('firebase-admin/storage');
      const bucket = getStorage(services.auth.app).bucket(bucketName);
      const storage = createMediaStorage({ bucket, downloadURL: getDownloadURL });
      const sourceBuckets = [MEDIA_BUCKET];
      const store = createCatalogMediaStore(services.database);
      return { auth: services.auth, uids: services.uids, storage, media: createCatalogMediaService({ store, storage, sourceBuckets }), bucketName };
    })();
    pending.catch(() => { pending = undefined; });
  }
  return pending;
}
