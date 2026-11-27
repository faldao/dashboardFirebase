import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { transformCatalogPhoto } from '../lib/media/transform.mjs';
import { MEDIA_MAX_BYTES } from '../lib/media/policy.mjs';

test('Sharp real preserva original exacto, autoorienta y genera JPEG82 de800/1600 sin recorte ni metadatos', async () => {
  const original = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#5a9976' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const result = await transformCatalogPhoto(original);
  assert.deepEqual(result.original.buffer, original); assert.equal(result.original.mime, 'image/jpeg');
  for (const [name, width, height] of [['thumbnail', 400, 800], ['gallery', 800, 1600]]) {
    const metadata = await sharp(result[name].buffer).metadata();
    assert.equal(metadata.format, 'jpeg'); assert.equal(metadata.width, width); assert.equal(metadata.height, height);
    assert.equal(metadata.exif, undefined); assert.equal(metadata.xmp, undefined); assert.equal(metadata.icc, undefined); assert.equal(metadata.orientation, undefined);
    assert.equal(result[name].bytes, result[name].buffer.length);
  }
});

test('fotos pequeñas no se agrandan, transparencia se aplana y relación de aspecto queda intacta', async () => {
  const original = await sharp({ create: { width: 300, height: 120, channels: 4, background: { r: 10, g: 20, b: 30, alpha: .5 } } }).png().toBuffer();
  const result = await transformCatalogPhoto(original);
  for (const name of ['thumbnail', 'gallery']) { const metadata = await sharp(result[name].buffer).metadata(); assert.equal(metadata.width, 300); assert.equal(metadata.height, 120); assert.equal(metadata.hasAlpha, false); }
  assert.equal(result.original.mime, 'image/png'); assert.deepEqual(result.original.buffer, original);
});

test('SVG/HTML, imagen corrupta, exceso de bytes y bombas de píxeles se rechazan antes de producir variantes', async () => {
  for (const buffer of [Buffer.from('<svg><image href="http://127.0.0.1/private"/></svg>'), Buffer.from('<html>not an image</html>'), Buffer.from([255,216,255,0,0,0,0,0,0,0,0,0])]) await assert.rejects(transformCatalogPhoto(buffer), { status: 415 });
  await assert.rejects(transformCatalogPhoto(Buffer.alloc(MEDIA_MAX_BYTES + 1)), { status: 413 });
  const valid = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
  let sawOptions;
  await assert.rejects(transformCatalogPhoto(valid, { sharp: (_buffer, opts) => { sawOptions = opts; return { metadata: async () => ({ format: 'png', width: 100000, height: 100000 }) }; } }), { status: 415 });
  assert.equal(sawOptions.limitInputPixels, 40000000); assert.equal(sawOptions.unlimited, false);
});
