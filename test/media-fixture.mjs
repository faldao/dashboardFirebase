import assert from 'node:assert/strict';
import { createCatalogMediaStore } from '../lib/media/store.mjs';
import { createMediaStorage } from '../lib/media/storage.mjs';
import { createCatalogMediaService } from '../lib/media/service.mjs';
import { MEDIA_BUCKET } from '../lib/media/policy.mjs';

export const SOURCE = 'https://a0.muscache.com/im/pictures/hosting/Hosting-fixture/original/photo.jpg?im_w=1440';
export const SCOPE = { propertyId: '100', unitId: '12511', photoIndex: 0 };
export function mediaFixture(buffer, options = {}) {
  const documents = new Map([['propiedades/100/departamentos/12511', { nombre: 'Studio QA', galeria: [{ url: SOURCE, tag: 'Cocina', keep: 'original-metadata' }], capacidad_num: 4, activar_para_venta: true, precio: '100 USD', api_key: 'INTERNAL-NEVER-READ' }]]);
  const masks = [], commits = [], files = new Map(), uploads = [], requests = [], counts = { download: 0, transform: 0 };
  const clone = value => value === undefined ? undefined : structuredClone(value);
  function snapshot(relative, mask) { const raw = documents.get(relative); return { exists: documents.has(relative), data: () => clone(mask ? Object.fromEntries(mask.filter(name => Object.hasOwn(raw || {}, name)).map(name => [name, raw[name]])) : raw) }; }
  const reference = relative => ({ path: relative, id: relative.split('/').at(-1), get: async () => snapshot(relative) });
  async function getAll(args, writing = false) {
    assert.equal(writing, false, 'All Firestore reads must precede writes');
    const readOptions = args.pop(); assert.deepEqual(readOptions, { fieldMask: ['nombre', 'galeria'] });
    masks.push(readOptions.fieldMask); return args.map(ref => snapshot(ref.path, readOptions.fieldMask));
  }
  let queue = Promise.resolve();
  const database = { doc: reference, collection: name => ({ doc: id => reference(`${name}/${id}`) }), getAll: (...args) => getAll(args),
    async runTransaction(callback) {
      const prior = queue; let finish; queue = new Promise(resolve => { finish = resolve; }); await prior;
      try {
        const writes = [], tx = {
          async get(ref) { assert.equal(writes.length, 0); return snapshot(ref.path); },
          getAll: (...args) => getAll(args, writes.length > 0),
          create(ref, value) { writes.push({ path: ref.path, method: 'create', value: clone(value) }); },
          set(ref, value, opts) { writes.push({ path: ref.path, method: 'set', value: clone(value), merge: opts?.merge }); },
        };
        const result = await callback(tx);
        for (const write of writes) if (write.method === 'create') assert.equal(documents.has(write.path), false);
        for (const write of writes) documents.set(write.path, write.merge ? { ...documents.get(write.path), ...write.value } : write.value);
        if (writes.length) commits.push(writes); return result;
      } finally { finish(); }
    },
  };
  const bucket = { name: MEDIA_BUCKET, getMetadata: async () => [{ name: MEDIA_BUCKET }], file(storagePath) {
    return { name: storagePath, async save(bytes, opts) {
      assert.deepEqual(opts.preconditionOpts, { ifGenerationMatch: 0 }); assert.equal(opts.resumable, false);
      if (files.has(storagePath)) throw Object.assign(new Error('Object exists'), { code: 412 });
      files.set(storagePath, { buffer: Buffer.from(bytes), metadata: { ...opts.metadata, size: String(bytes.length), generation: '1' } }); uploads.push(storagePath);
    }, async getMetadata() { return [clone(files.get(storagePath)?.metadata)]; } };
  } };
  const storage = createMediaStorage({ bucket, downloadURL: async file => `https://firebasestorage.googleapis.com/v0/b/${MEDIA_BUCKET}/o/${encodeURIComponent(file.name)}?alt=media&token=fixture-public-token` });
  const store = createCatalogMediaStore(database);
  const service = createCatalogMediaService({ store, storage, download: async url => { counts.download++; requests.push(url); await options.onDownload?.(); return { buffer, mime: 'image/jpeg', bytes: buffer.length, finalUrl: url }; }, transform: options.transform && (async value => { counts.transform++; return options.transform(value); }) });
  return { database, store, storage, service, documents, masks, commits, files, uploads, counts, requests, bucket };
}
