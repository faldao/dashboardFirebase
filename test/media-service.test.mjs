import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { transformCatalogPhoto } from '../lib/media/transform.mjs';
import { mediaFixture, SOURCE, SCOPE } from './media-fixture.mjs';
import { MEDIA_BLOBS_COLLECTION, MEDIA_ASSETS_COLLECTION } from '../lib/media/policy.mjs';
import { publicReservationGallery, reservationPhotoUrl } from '../lib/studio/reservation-media-data.mjs';

const original = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#395c75' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();

test('pipeline realSharp→Storage→Firestore conserva original y asocia sólo variantes completas al alojamiento', async () => {
  const app = mediaFixture(original, { transform: transformCatalogPhoto }), before = structuredClone(app.documents.get('propiedades/100/departamentos/12511'));
  const result = await app.service.optimize(SCOPE, 'operator-a');
  assert.equal(result.asset.status, 'ready'); assert.equal(app.uploads.length, 3); assert.equal(app.counts.transform, 1);
  const catalog = app.documents.get('propiedades/100/departamentos/12511');
  assert.deepEqual({ ...catalog, galeria: before.galeria }, before); assert.equal(catalog.galeria[0].url, SOURCE); assert.equal(catalog.galeria[0].tag, 'Cocina'); assert.equal(catalog.galeria[0].keep, 'original-metadata');
  const preserved = [...app.files].find(([path]) => path.endsWith('/original.jpg'))[1].buffer; assert.deepEqual(preserved, original);
  const gallery = publicReservationGallery(catalog.galeria); assert.equal(gallery[0].url, result.asset.variants.gallery.url); assert.equal(gallery[0].originalUrl, SOURCE);
  assert.equal(reservationPhotoUrl(gallery[0], 'thumbnail'), result.asset.variants.thumbnail.url);
  assert.doesNotMatch(JSON.stringify(result), /INTERNAL-NEVER-READ|storagePath|firebaseStorageDownloadTokens|"owner"|lease/u);
  assert.ok(app.masks.every(mask => mask.join() === 'nombre,galeria'));
});

test('hash cache procesa una sola vez, reutiliza bytes entreowners sin dar acceso a metadata ajena y cache hit no escribe', async () => {
  const app = mediaFixture(original, { transform: transformCatalogPhoto });
  const first = await app.service.optimize(SCOPE, 'operator-a'), commits = app.commits.length;
  const again = await app.service.optimize(SCOPE, 'operator-a'); assert.equal(again.cached, true); assert.equal(app.commits.length, commits);
  assert.equal(app.counts.download, 1); assert.equal(app.counts.transform, 1); assert.equal(app.uploads.length, 3);
  assert.equal((await app.service.status(SCOPE, 'operator-b')).asset, null);
  await assert.rejects(app.store.load(first.asset.assetId, 'operator-b'), { status: 404 });
  const second = await app.service.optimize(SCOPE, 'operator-b'); assert.equal(second.asset.status, 'ready'); assert.equal(second.cached, true);
  assert.notEqual(second.asset.assetId, first.asset.assetId); assert.equal(app.counts.transform, 1); assert.equal(app.counts.download, 2); assert.equal(app.uploads.length, 3);
  assert.equal([...app.documents.keys()].filter(key => key.startsWith(MEDIA_BLOBS_COLLECTION + '/')).length, 1);
  assert.equal([...app.documents.keys()].filter(key => key.startsWith(MEDIA_ASSETS_COLLECTION + '/')).length, 2);
});

test('otra tarea concurrente veprocessing sin descargar dos veces ni presentar variantes inexistentes', async () => {
  let enter, finish; const started = new Promise(resolve => { enter = resolve; }), blocked = new Promise(resolve => { finish = resolve; });
  const app = mediaFixture(original, { transform: transformCatalogPhoto, onDownload: async () => { enter(); await blocked; } });
  const first = app.service.optimize(SCOPE, 'operator-a'); await started;
  const pending = await app.service.optimize(SCOPE, 'operator-a'); assert.equal(pending.asset.status, 'processing'); assert.equal(pending.asset.variants, undefined); assert.equal(app.counts.download, 1);
  assert.equal(publicReservationGallery(app.documents.get('propiedades/100/departamentos/12511').galeria)[0].url, SOURCE);
  finish(); assert.equal((await first).asset.status, 'ready');
});

test('fallo Storage no crea ready/fake optimization y conserva URL, capacidad y venta existentes', async () => {
  const app = mediaFixture(original, { transform: transformCatalogPhoto }); app.storage.put = async () => { throw Error('DO-NOT-EXPOSE-CREDENTIAL'); };
  await assert.rejects(app.service.optimize(SCOPE, 'operator-a'), error => error.status === 503 && !error.message.includes('DO-NOT-EXPOSE'));
  const catalog = app.documents.get('propiedades/100/departamentos/12511'); assert.equal(catalog.galeria[0].url, SOURCE); assert.equal(catalog.galeria[0].media, undefined); assert.equal(catalog.capacidad_num, 4); assert.equal(catalog.activar_para_venta, true);
  const status = await app.service.status(SCOPE, 'operator-a'); assert.equal(status.asset.status, 'failed'); assert.equal(status.asset.variants, undefined);
});

test('CAS rechaza asociar a otra foto si galería cambia durante descarga', async () => {
  const app = mediaFixture(original, { transform: transformCatalogPhoto, onDownload: async () => { app.documents.get('propiedades/100/departamentos/12511').galeria[0] = { url: SOURCE.replace('photo.jpg', 'changed.jpg'), tag: 'Nueva' }; } });
  await assert.rejects(app.service.optimize(SCOPE, 'operator-a'), { status: 409, code: 'CATALOG_CHANGED' });
  const row = app.documents.get('propiedades/100/departamentos/12511').galeria[0]; assert.equal(row.tag, 'Nueva'); assert.equal(row.media, undefined);
});

test('API del servicio nunca acepta url/bucket/path/owner arbitrarios y no descarga fuentes no registradas', async () => {
  const app = mediaFixture(original, { transform: transformCatalogPhoto });
  for (const extra of [{ url: SOURCE }, { sourceUrl: SOURCE }, { bucket: 'another-bucket' }, { storagePath: 'private' }, { owner: 'another' }]) await assert.rejects(app.service.optimize({ ...SCOPE, ...extra }, 'operator-a'), { status: 400 });
  await assert.rejects(app.service.optimize({ ...SCOPE, photoIndex: 99 }, 'operator-a'), { status: 400 });
  app.documents.get('propiedades/100/departamentos/12511').galeria[0].url = 'https://untrusted.example/photo.jpg';
  await assert.rejects(app.service.optimize(SCOPE, 'operator-a'), { status: 400 }); assert.equal(app.counts.download, 0); assert.equal(app.commits.length, 0);
});
