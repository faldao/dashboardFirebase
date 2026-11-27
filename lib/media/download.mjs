import dns from 'node:dns/promises';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { sourceUrl, MEDIA_MAX_BYTES, MEDIA_MIMES, fail } from './policy.mjs';

const blocked = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(address, prefix, 'ipv4');
const global6 = new BlockList(); global6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) blocked.addSubnet(address, prefix, 'ipv6');
export function isPublicImageAddress(address, family) {
  return family === 4 ? isIP(address) === 4 && !blocked.check(address, 'ipv4') : family === 6 && isIP(address) === 6 && global6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

/** Host allowlist + every DNS answer checked + per-connection address pinning.
 * Redirects are revalidated; no cookies, authorization or public proxy route. */
export async function downloadCatalogPhoto(source, { lookup = dns.lookup, request = https.request, sourceBuckets, maxBytes = MEDIA_MAX_BYTES, timeoutMs = 20000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  async function download(value, redirects) {
    const url = sourceUrl(value, { sourceBuckets });
    const remaining = deadline - Date.now(); if (remaining < 1) fail(504, 'DOWNLOAD_TIMEOUT', 'La descarga de la foto excedió el tiempo disponible.');
    let addresses, timer;
    try {
      addresses = await Promise.race([lookup(url.hostname, { all: true, verbatim: true }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('DNS timeout')), Math.min(5000, remaining)); })]);
    } catch { fail(502, 'SOURCE_UNAVAILABLE', 'No se pudo resolver la fuente pública de la foto.'); }
    finally { clearTimeout(timer); }
    if (!Array.isArray(addresses) || !addresses.length || addresses.some(row => !isPublicImageAddress(row.address, row.family))) fail(400, 'SOURCE_NOT_ALLOWED', 'La fuente debe resolver únicamente a direcciones públicas.');
    const pinned = addresses.find(row => row.family === 4) || addresses[0];
    return new Promise((resolve, reject) => {
      let settled = false, bytes = 0, response;
      const finish = (error, result) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(result); };
      const rejectSafe = (status, code, message) => { try { fail(status, code, message); } catch (error) { response?.destroy(); req.destroy(); finish(error); } };
      const req = request(url, { method: 'GET', agent: false, servername: url.hostname, rejectUnauthorized: true,
        lookup: (_hostname, options, callback) => options?.all ? callback(null, [pinned]) : callback(null, pinned.address, pinned.family),
        headers: { Accept: 'image/jpeg,image/png,image/webp,image/avif', 'User-Agent': 'ViproomerCatalogMedia/1.0', 'Accept-Encoding': 'identity' } }, incoming => {
        response = incoming;
        if ([301, 302, 303, 307, 308].includes(incoming.statusCode)) {
          const location = incoming.headers.location; incoming.destroy();
          if (redirects >= 2 || typeof location !== 'string') return rejectSafe(502, 'REDIRECT_REJECTED', 'La foto excede los redireccionamientos admitidos.');
          let target; try {
            const next = new URL(location, url); sourceUrl(next.href, { sourceBuckets });
            if (next.hostname !== url.hostname) fail(502, 'REDIRECT_REJECTED', 'La foto no puede redirigir a otro dominio.');
            target = next.href;
          } catch (error) { return finish(error); }
          settled = true; clearTimeout(timer); download(target, redirects + 1).then(resolve, reject); return;
        }
        if (incoming.statusCode !== 200) return rejectSafe(502, 'SOURCE_UNAVAILABLE', 'La fuente no pudo entregar la foto.');
        const mime = String(incoming.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (!MEDIA_MIMES.has(mime) || incoming.headers['content-encoding'] && incoming.headers['content-encoding'] !== 'identity') return rejectSafe(415, 'UNSUPPORTED_IMAGE', 'La fuente no entregó una imagen raster admitida.');
        const length = incoming.headers['content-length'];
        if (length !== undefined && (!/^\d+$/u.test(String(length)) || Number(length) > maxBytes || Number(length) < 1)) return rejectSafe(413, 'IMAGE_TOO_LARGE', 'La foto supera el tamaño de descarga admitido.');
        const chunks = [];
        incoming.on('data', chunk => { bytes += chunk.length; if (bytes > maxBytes) rejectSafe(413, 'IMAGE_TOO_LARGE', 'La foto supera el tamaño de descarga admitido.'); else chunks.push(chunk); });
        incoming.on('error', () => rejectSafe(502, 'SOURCE_UNAVAILABLE', 'No se completó la descarga de la foto.'));
        incoming.on('end', () => bytes ? finish(null, { buffer: Buffer.concat(chunks), mime, bytes, finalUrl: url.href }) : rejectSafe(415, 'UNSUPPORTED_IMAGE', 'La foto está vacía.'));
      });
      timer = setTimeout(() => rejectSafe(504, 'DOWNLOAD_TIMEOUT', 'La descarga de la foto excedió el tiempo disponible.'), Math.max(1, deadline - Date.now()));
      req.on('error', () => { if (!settled) rejectSafe(502, 'SOURCE_UNAVAILABLE', 'No se completó la descarga de la foto.'); });
      req.end();
    });
  }
  return download(source, 0);
}
