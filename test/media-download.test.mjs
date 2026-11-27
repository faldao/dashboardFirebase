import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { downloadCatalogPhoto, isPublicImageAddress } from '../lib/media/download.mjs';
import { sourceUrl } from '../lib/media/policy.mjs';
import { SOURCE } from './media-fixture.mjs';

const lookup = async () => [{ address: '8.8.8.8', family: 4 }];
function requests(responses, calls = []) {
  let index = 0;
  return (url, options, callback) => {
    calls.push({ url: url.href, options });
    const req = new EventEmitter(); req.destroy = () => {}; req.end = () => queueMicrotask(() => {
      const config = responses[Math.min(index++, responses.length - 1)];
      if (config.hang) return;
      const response = Readable.from(config.chunks || [Buffer.from('fixture-raster-content')]);
      response.statusCode = config.status || 200; response.headers = { 'content-type': 'image/jpeg', ...config.headers };
      callback(response);
    });
    return req;
  };
}

test('fuentes sólo catálogoCDN/Firebase autorizadas; URLs con credenciales, otros buckets o dominios fallan', () => {
  assert.equal(sourceUrl(SOURCE).hostname, 'a0.muscache.com');
  for (const url of ['https://example.test/photo.jpg', 'http://a0.muscache.com/im/pictures/photo.jpg', 'https://user:secret@a0.muscache.com/im/pictures/photo.jpg', 'https://a0.muscache.com.evil.test/im/pictures/photo.jpg', 'https://a0.muscache.com/im/pictures/photo.jpg?api_key=secret', 'https://firebasestorage.googleapis.com/v0/b/another-project/o/photo.jpg?alt=media']) assert.throws(() => sourceUrl(url), { status: 400 });
});

test('DNS rechaza IP privada, mixta, loopback y IPv6 mapeada antes de conectar', async () => {
  assert.equal(isPublicImageAddress('127.0.0.1', 4), false); assert.equal(isPublicImageAddress('10.0.0.1', 4), false); assert.equal(isPublicImageAddress('::ffff:127.0.0.1', 6), false);
  for (const answers of [[{ address: '127.0.0.1', family: 4 }], [{ address: '8.8.8.8', family: 4 }, { address: '169.254.169.254', family: 4 }]]) {
    let connected = false;
    await assert.rejects(downloadCatalogPhoto(SOURCE, { lookup: async () => answers, request: () => { connected = true; } }), { code: 'SOURCE_NOT_ALLOWED' }); assert.equal(connected, false);
  }
});

test('conexión fija DNS validado, mantiene TLS hostname y no agrega cookies/autorización', async () => {
  const calls = [], request = requests([{}], calls); let lookups = 0;
  const result = await downloadCatalogPhoto(SOURCE, { lookup: async () => { lookups++; return [{ address: lookups > 1 ? '127.0.0.1' : '8.8.8.8', family: 4 }]; }, request });
  assert.equal(result.buffer.toString(), 'fixture-raster-content'); assert.equal(lookups, 1);
  const options = calls[0].options; assert.equal(options.servername, 'a0.muscache.com'); assert.equal(options.rejectUnauthorized, true); assert.equal(options.agent, false);
  assert.equal(options.headers.Authorization, undefined); assert.equal(options.headers.Cookie, undefined);
  await new Promise(resolve => options.lookup('a0.muscache.com', { all: true }, (error, addresses) => { assert.equal(error, null); assert.deepEqual(addresses, [{ address: '8.8.8.8', family: 4 }]); resolve(); }));
});

test('cada redirect se revalida y el límite corta ciclos sin seguir metadata/privateURL', async () => {
  const calls = [];
  await assert.rejects(downloadCatalogPhoto(SOURCE, { lookup, request: requests([{ status: 302, headers: { location: 'http://169.254.169.254/secret' } }], calls) }), { code: 'SOURCE_NOT_ALLOWED' }); assert.equal(calls.length, 1);
  const loop = [];
  await assert.rejects(downloadCatalogPhoto(SOURCE, { lookup, request: requests([{ status: 302, headers: { location: SOURCE } }], loop) }), { code: 'REDIRECT_REJECTED' }); assert.equal(loop.length, 3);
});

test('MIME, bytes declarados y chunked, body vacío y timeout acotado no pasan al decodificador', async () => {
  for (const [response, status] of [[{ headers: { 'content-type': 'text/html' } }, 415], [{ headers: { 'content-length': '100000000' } }, 413], [{ chunks: [Buffer.alloc(8), Buffer.alloc(8)] }, 413], [{ chunks: [] }, 415]]) await assert.rejects(downloadCatalogPhoto(SOURCE, { lookup, request: requests([response]), maxBytes: 10 }), { status });
  await assert.rejects(downloadCatalogPhoto(SOURCE, { lookup, request: requests([{ hang: true }]), timeoutMs: 15 }), { code: 'DOWNLOAD_TIMEOUT' });
});

test('fuentes actuales Hotels estáticas y padding Airbnb codificado admiten sólo el patrón revisado', () => {
  const hotels = 'https://images.trvl-media.com/lodging/79000000/78090000/78085600/78085544/ff070457.jpg?impolicy=resizecrop&ra=fill&rh=575&rw=575';
  // The catalog uses impolicy/w/h. Arbitrary transformation/proxy parameters
  // outside that exact observed set do not gain access through this expansion.
  assert.throws(() => sourceUrl(hotels), { code: 'SOURCE_NOT_ALLOWED' });
  assert.equal(sourceUrl('https://images.trvl-media.com/lodging/79000000/78090000/78085600/78085544/ff070457.jpg?impolicy=resizecrop&w=1600&h=900').hostname, 'images.trvl-media.com');
  assert.equal(sourceUrl('https://a0.muscache.com/im/pictures/hosting/Hosting-abc%3D%3D/original/photo.jpeg?im_w=1440').hostname, 'a0.muscache.com');
  for (const value of [
    'https://images.trvl-media.com/other/ff070457.jpg',
    'https://images.trvl-media.com/lodging/1/2/3/4/ff070457.svg',
    'https://images.trvl-media.com/lodging/1/2/3/4/ff070457.jpg?url=http://127.0.0.1',
    'https://images.trvl-media.com.evil.test/lodging/1/2/3/4/ff070457.jpg',
    'https://a0.muscache.com/im/pictures/hosting/id%2Fprivate/photo.jpg',
    'https://a0.muscache.com/im/pictures/photo%00.jpg',
  ]) assert.throws(() => sourceUrl(value), { code: 'SOURCE_NOT_ALLOWED' });
});

test('nuevos hosts conservan DNS público, MIME, tamaño, TLS y bloqueo de redirect a otro host', async () => {
  const url = 'https://images.trvl-media.com/lodging/1/2/3/4/ff070457.jpg?w=1600&h=900';
  let connected = false;
  await assert.rejects(downloadCatalogPhoto(url, { lookup: async () => [{ address: '169.254.169.254', family: 4 }], request: () => { connected = true; } }), { code: 'SOURCE_NOT_ALLOWED' });
  assert.equal(connected, false);
  const calls = [];
  await downloadCatalogPhoto(url, { lookup, request: requests([{}], calls) });
  assert.equal(calls[0].options.servername, 'images.trvl-media.com'); assert.equal(calls[0].options.rejectUnauthorized, true);
  await assert.rejects(downloadCatalogPhoto(url, { lookup, request: requests([{ headers: { 'content-type': 'text/html' } }]) }), { code: 'UNSUPPORTED_IMAGE' });
  await assert.rejects(downloadCatalogPhoto(url, { lookup, request: requests([{ headers: { 'content-length': '2000001' } }]), maxBytes: 2_000_000 }), { code: 'IMAGE_TOO_LARGE' });
  await assert.rejects(downloadCatalogPhoto(url, { lookup, request: requests([{ status: 302, headers: { location: SOURCE } }]) }), { code: 'REDIRECT_REJECTED' });
});
