import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { transformCatalogPhoto } from '../lib/media/transform.mjs';
import { mediaFixture } from './media-fixture.mjs';

test('Storage conserva objetos create-only, reusa generación existente verificada y rechaza colisión', async () => {
  const input = await sharp({ create: { width: 20, height: 10, channels: 3, background: 'blue' } }).png().toBuffer(), app = mediaFixture(input);
  const result = await transformCatalogPhoto(input), first = await app.storage.put(result.contentHash, 'original', result.original), again = await app.storage.put(result.contentHash, 'original', result.original);
  assert.deepEqual(first, again); assert.equal(app.uploads.length, 1);
  assert.deepEqual([...app.files.values()][0].buffer, input); assert.equal(first.mime, 'image/png');
  [...app.files.values()][0].metadata.metadata.encodedHash = '0'.repeat(64);
  await assert.rejects(app.storage.put(result.contentHash, 'original', result.original), { code: 'STORAGE_OBJECT_CONFLICT', status: 409 }); assert.equal(app.uploads.length, 1);
});

test('readiness no afirma acceso si bucket/IAM rechaza y los errores no exponen detallesSDK', async () => {
  const app = mediaFixture(Buffer.from('fixture')); app.bucket.getMetadata = async () => { throw Error('PRIVATE-SERVICE-ACCOUNT-DETAIL'); };
  await assert.rejects(app.storage.check(), error => error.code === 'STORAGE_UNAVAILABLE' && !error.message.includes('PRIVATE'));
});
