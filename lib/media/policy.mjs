import { createHash } from 'node:crypto';

export const MEDIA_ASSETS_COLLECTION = 'studio_media_assets';
export const MEDIA_BLOBS_COLLECTION = 'studio_media_blobs';
export const MEDIA_PIPELINE_VERSION = 'jpeg82-inside-800-1600-v1';
export const MEDIA_MAX_BYTES = 15 * 1024 * 1024;
export const MEDIA_MAX_PIXELS = 40_000_000;
export const MEDIA_BUCKET = 'chatbot-viproomer.firebasestorage.app';
export const MEDIA_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
const ID = /^(?:\d{1,30}|airbnb-803)$/u;
export const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export class MediaError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export const fail = (status, code, message) => { throw new MediaError(status, code, message); };

export function catalogScope(input) {
  if (!object(input) || typeof input.propertyId !== 'string' || !/^\d{1,30}$/u.test(input.propertyId) || input.unitId != null && (typeof input.unitId !== 'string' || !ID.test(input.unitId))) fail(400, 'INVALID_SCOPE', 'Indicá una propiedad y un departamento válidos del catálogo.');
  if (input.sourceUrl !== undefined || input.url !== undefined || input.storagePath !== undefined || input.bucket !== undefined || input.owner !== undefined) fail(400, 'INVALID_SCOPE', 'La imagen se elige desde el catálogo, no mediante una URL o ruta libre.');
  return { propertyId: input.propertyId, unitId: input.unitId || null, path: `propiedades/${input.propertyId}${input.unitId ? `/departamentos/${input.unitId}` : ''}` };
}
export function photoIndex(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 499) fail(400, 'INVALID_PHOTO', 'Elegí una foto registrada en el catálogo.');
  return value;
}
export function sourceUrl(value, { sourceBuckets = [MEDIA_BUCKET] } = {}) {
  if (typeof value !== 'string' || value.length > 4096) fail(400, 'SOURCE_NOT_ALLOWED', 'La foto no tiene una fuente pública admitida.');
  let url; try { url = new URL(value); } catch { fail(400, 'SOURCE_NOT_ALLOWED', 'La fuente de la foto no es válida.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port && url.port !== '443' || /[\x00-\x20\\]/u.test(value)) fail(400, 'SOURCE_NOT_ALLOWED', 'La fuente debe usar HTTPS sin credenciales.');
  // Some registered Airbnb hosting IDs encode base64 padding as %3D. Only that
  // escape is allowed; encoded slashes/controls/dot traversal remain rejected.
  const airbnbPath = url.pathname.replace(/%3d/giu, '=');
  const airbnb = url.hostname === 'a0.muscache.com' && /^\/im\/pictures\/[A-Za-z0-9_./=+-]+$/u.test(airbnbPath);
  const hotels = url.hostname === 'images.trvl-media.com' && /^\/lodging\/\d+\/\d+\/\d+\/\d+\/[a-f0-9]+\.(?:jpe?g|png|webp|avif)$/iu.test(url.pathname)
    && [...url.searchParams.keys()].every(key => ['impolicy', 'w', 'h'].includes(key));
  let firebase = false;
  if (url.hostname === 'firebasestorage.googleapis.com') {
    const match = /^\/v0\/b\/([^/]+)\/o\/[^/]+$/u.exec(url.pathname);
    firebase = Boolean(match && sourceBuckets.includes(decodeURIComponent(match[1])) && url.searchParams.get('alt') === 'media');
  }
  if (!airbnb && !firebase && !hotels) fail(400, 'SOURCE_NOT_ALLOWED', 'Sólo se procesan fotos del catálogo con fuentes Airbnb, Hotels o Firebase autorizadas.');
  if ([...url.searchParams.keys()].some(key => /^(?:authorization|password|api[_-]?key|access[_-]?token|client[_-]?secret)$/iu.test(key))) fail(400, 'SOURCE_NOT_ALLOWED', 'La fuente no puede incluir credenciales privadas.');
  return url;
}
export function assetId(owner, scope, url) {
  if (typeof owner !== 'string' || !owner || owner.length > 128) fail(403, 'NOT_AUTHORIZED', 'La cuenta no está habilitada para procesar fotos.');
  return sha256(JSON.stringify(['catalog-media-asset.v1', owner, scope.path, url, MEDIA_PIPELINE_VERSION]));
}
export const blobId = hash => sha256(JSON.stringify([MEDIA_PIPELINE_VERSION, hash]));
export function publicVariant(value) {
  if (!object(value) || typeof value.url !== 'string' || value.mime !== 'image/jpeg' || !Number.isSafeInteger(value.bytes) || value.bytes < 1 || !Number.isSafeInteger(value.width) || value.width < 1 || !Number.isSafeInteger(value.height) || value.height < 1) fail(409, 'MEDIA_INCOMPLETE', 'La variante procesada está incompleta.');
  let url; try { url = new URL(value.url); } catch { fail(409, 'MEDIA_INCOMPLETE', 'La variante procesada no tiene una URL válida.'); }
  if (url.protocol !== 'https:' || url.username || url.password) fail(409, 'MEDIA_INCOMPLETE', 'La variante debe tener una URL HTTPS pública.');
  return { url: url.href, mime: value.mime, bytes: value.bytes, width: value.width, height: value.height };
}
export function publicMedia(record) {
  if (record?.status !== 'ready' || !/^[a-f0-9]{64}$/u.test(record.contentHash || '')) fail(409, 'MEDIA_INCOMPLETE', 'La foto todavía no tiene variantes verificadas.');
  return { schemaVersion: 1, status: 'ready', contentHash: record.contentHash, thumbnail: publicVariant(record.variants.thumbnail), gallery: publicVariant(record.variants.gallery) };
}
