import { MEDIA_MAX_BYTES, MEDIA_MAX_PIXELS, sha256, fail } from './policy.mjs';

/** Preserve original bytes. Derived JPEGs are auto-oriented, inside-fit and
 * stripped of metadata by Sharp's default output behavior. No upscaling. */
export async function transformCatalogPhoto(buffer, { sharp: injected } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MEDIA_MAX_BYTES) fail(413, 'IMAGE_TOO_LARGE', 'La foto supera el tamaño admitido.');
  const raster = buffer.length >= 12 && (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff || buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' || buffer.toString('ascii', 4, 8) === 'ftyp' && /avif/u.test(buffer.toString('ascii', 8, Math.min(80, buffer.length))));
  if (!raster) fail(415, 'UNSUPPORTED_IMAGE', 'El contenido no tiene una firma de foto raster admitida.');
  let sharp = injected;
  if (!sharp) { try { sharp = (await import('sharp')).default; } catch { fail(503, 'SHARP_UNAVAILABLE', 'El servidor necesita el procesador Sharp instalado.'); } }
  const options = { limitInputPixels: MEDIA_MAX_PIXELS, failOn: 'error', sequentialRead: true, unlimited: false };
  let metadata;
  try { metadata = await sharp(buffer, options).metadata(); }
  catch { fail(415, 'UNSUPPORTED_IMAGE', 'La foto no se puede decodificar con los límites admitidos.'); }
  const mimes = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif', heif: 'image/avif' };
  if (!mimes[metadata.format] || metadata.format === 'heif' && metadata.compression !== 'av1' || metadata.pages > 1 || !Number.isSafeInteger(metadata.width) || !Number.isSafeInteger(metadata.height) || metadata.width < 1 || metadata.height < 1 || metadata.width * metadata.height > MEDIA_MAX_PIXELS) fail(415, 'UNSUPPORTED_IMAGE', 'Usá una foto estática JPEG, PNG, WebP o AVIF dentro del límite de píxeles.');
  const result = { contentHash: sha256(buffer), original: { buffer, bytes: buffer.length, mime: mimes[metadata.format], width: metadata.width, height: metadata.height, extension: metadata.format === 'jpeg' ? 'jpg' : mimes[metadata.format].split('/')[1], sha256: sha256(buffer) } };
  try {
    for (const [name, size] of [['thumbnail', 800], ['gallery', 1600]]) {
      const { data, info } = await sharp(buffer, options).timeout({ seconds: 10 }).rotate().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' }).jpeg({ quality: 82, mozjpeg: true }).toBuffer({ resolveWithObject: true });
      result[name] = { buffer: data, bytes: data.length, mime: 'image/jpeg', width: info.width, height: info.height, extension: 'jpg', sha256: sha256(data) };
    }
  } catch { fail(415, 'IMAGE_PROCESSING_FAILED', 'No se pudieron generar las variantes de esta foto.'); }
  return result;
}
