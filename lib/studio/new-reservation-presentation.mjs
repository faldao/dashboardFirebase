import { publicReservationGallery, publicReservationLocation } from './reservation-media-data.mjs';
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const featureLabels = new Map([
  ['ambientes', 'Ambientes'], ['ambiente', 'Ambientes'], ['cantidaddeambientes', 'Ambientes'],
  ['piso', 'Piso'], ['floor', 'Piso'], ['vista', 'Vista'], ['view', 'Vista'],
  ['capacidad', 'Capacidad'], ['capacidadmaxima', 'Capacidad'], ['capacity', 'Capacidad'], ['capacidadnum', 'Capacidad'],
  ['dormitorios', 'Dormitorios'], ['bedrooms', 'Dormitorios'], ['habitaciones', 'Dormitorios'],
  ['banos', 'Baños'], ['bathrooms', 'Baños'], ['camas', 'Camas'], ['beds', 'Camas'],
  ['superficie', 'Superficie'], ['m2', 'Superficie'], ['metroscuadrados', 'Superficie'],
  ['balcon', 'Balcón'], ['terraza', 'Terraza'], ['estacionamiento', 'Estacionamiento'],
  ['wifi', 'WiFi'], ['pileta', 'Pileta'], ['aireacondicionado', 'Aire acondicionado'], ['calefaccion', 'Calefacción'],
]);
const normalizedKey = value => String(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/gu, '');
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/u.test(value) ? value
  : Number.isSafeInteger(value) && value >= 0 ? String(value) : '';

function decodeEntities(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/giu, (entity, key) => {
    if (!key.startsWith('#')) return named[key.toLowerCase()] || entity;
    const code = key[1].toLowerCase() === 'x' ? Number.parseInt(key.slice(2), 16) : Number.parseInt(key.slice(1), 10);
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}
function plainText(value, maximum = 1200) {
  if (typeof value !== 'string') return '';
  return decodeEntities(value.slice(0, 12000))
    .replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu, ' ')
    .replace(/<!--[\s\S]*?-->/gu, ' ').replace(/<\/?[a-z][^>]*>/giu, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/\s+/gu, ' ').trim().slice(0, maximum).trim();
}
function featureValue(value) {
  if (object(value)) {
    if (value.activo === false || value.active === false || value.visible === false) return null;
    value = Object.hasOwn(value, 'valor') ? value.valor : value.value;
  }
  if (typeof value === 'string') return plainText(value, 160) || null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return typeof value === 'boolean' ? value : null;
}
function publicFeatures(value) {
  const entries = Array.isArray(value) ? value.slice(0, 40).filter(object).map(item => [item.label || item.nombre || item.name, item])
    : object(value) ? Object.entries(value).slice(0, 60) : [];
  const result = {};
  for (const [key, raw] of entries) {
    const label = featureLabels.get(normalizedKey(key));
    if (!label || Object.hasOwn(result, label)) continue;
    const safe = featureValue(raw);
    if (safe !== null) result[label] = safe;
  }
  return Object.keys(result).length ? result : null;
}
function positiveInteger(value) {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/u.test(value.trim()) ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number > 0 && number <= 10000 ? number : null;
}

/** Whitelists public presentation data; credentials and arbitrary nested
 * backend metadata never become part of the visible option or saved choice. */
export function publicReservationOption(value, unit = false) {
  if (!object(value)) return null;
  const id = identifier(value.id), nombre = plainText(value.nombre, 200);
  if (!id || !nombre) return null;
  const result = { id, nombre };
  let gallery = publicReservationGallery(value.galeria, Array.isArray(value.galeria) ? undefined : value.imagen_principal || value.room_image_url);
  let gallerySource = !unit && value.gallerySource?.entityType === 'unit' && value.gallerySource.parentId === id && identifier(value.gallerySource.id) && plainText(value.gallerySource.title,200)
    ? {entityType:'unit',parentId:id,id:identifier(value.gallerySource.id),title:plainText(value.gallerySource.title,200)} : null;
  if(!unit&&!gallery.length&&Array.isArray(value.departamentos_disponibles)){
    // H1's nested availability belongs to this property. Use a representative
    // unit only when its identity and gallery are explicit, and label its origin.
    for(const available of value.departamentos_disponibles){
      if(!object(available)||!identifier(available.id)||!plainText(available.nombre,200)||['propiedad_id','property_id','parentId'].some(key=>available[key]!=null&&String(available[key])!==id))continue;
      const photos=publicReservationGallery(available.galeria);
      if(!photos.length)continue;
      gallerySource={entityType:'unit',parentId:id,id:identifier(available.id),title:plainText(available.nombre,200)};
      gallery=photos.map(photo=>({...photo,alt:plainText(`${photo.alt?photo.alt+' · ':''}${gallerySource.title}`,160)}));break;
    }
  }
  if (gallery.length) result.galeria = gallery;
  if (gallery.length && gallerySource) result.gallerySource = gallerySource;
  const location = publicReservationLocation(value.ubicacion);
  if (location) result.ubicacion = location;
  for (const key of ['descripcion_corta', 'descripcion_breve', 'descripcion']) {
    const description = plainText(value[key], key === 'descripcion' ? 1200 : 360);
    if (description) result[key] = description;
  }
  const features = publicFeatures(value.caracteristicas);
  if (features) result.caracteristicas = features;
  const capacity = positiveInteger(value.capacidad);
  if (capacity) result.capacidad = capacity;
  if (unit) {
    for (const key of ['product_id', 'roomTypeId']) if (identifier(value[key])) result[key] = identifier(value[key]);
    if (typeof value.totalRate === 'string') {
      const rate = plainText(value.totalRate, 100);
      if (rate) result.totalRate = rate;
    } else if (typeof value.totalRate === 'number' && Number.isFinite(value.totalRate) && value.totalRate > 0) result.totalRate = value.totalRate;
  }
  return result;
}

function brief(value, maximum = 220) {
  const text = plainText(value, 1200);
  if (text.length <= maximum) return text;
  const firstSentence = /^(.{35,}?)[.!?](?:\s|$)/u.exec(text)?.[0]?.trim();
  if (firstSentence && firstSentence.length <= maximum) return firstSentence;
  const head = text.slice(0, maximum - 1), split = head.lastIndexOf(' ');
  return `${head.slice(0, split > maximum * 0.6 ? split : head.length).trimEnd()}…`;
}
function featureSummary(item) {
  const features = item.caracteristicas || {}, parts = [];
  const rooms = positiveInteger(features.Ambientes);
  if (rooms) parts.push(`${rooms} ${rooms === 1 ? 'ambiente' : 'ambientes'}`);
  else if (typeof features.Ambientes === 'string') parts.push(`Ambientes: ${features.Ambientes}`);
  if ((typeof features.Piso === 'string' && features.Piso) || typeof features.Piso === 'number') parts.push(`Piso ${features.Piso}`);
  if (typeof features.Vista === 'string' && features.Vista) parts.push(`Vista: ${features.Vista}`);
  const capacity = positiveInteger(item.capacidad) || positiveInteger(features.Capacidad);
  if (capacity) parts.push(`Hasta ${capacity} personas`);
  return brief(parts.join(' · '));
}
export function reservationOptionDescription(item) {
  const safe = publicReservationOption(item);
  return safe ? brief(safe.descripcion_corta || safe.descripcion_breve || safe.descripcion) || featureSummary(safe) || 'Sin descripción disponible.' : '';
}
function usdAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 && value <= 1e12 ? value : null;
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/^USD\s*/iu, '').replace(/\s*USD$/iu, '').trim();
  let number;
  if (/^\d+(?:[.,]\d{1,2})?$/u.test(raw)) number = Number(raw.replace(',', '.'));
  else if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/u.test(raw)) number = Number(raw.replace(/\./gu, '').replace(',', '.'));
  else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/u.test(raw)) number = Number(raw.replace(/,/gu, ''));
  return Number.isFinite(number) && number > 0 && number <= 1e12 ? number : null;
}
export function reservationTariffLine(value) {
  const amount = usdAmount(value);
  if (amount === null) return 'Tarifa: a consultar.';
  const formatted = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2, minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount);
  return `Tarifa: USD ${formatted} más impuestos`;
}

/** A bounded WhatsApp block. The caller still limits the complete numbered
 * list to 4096 characters and must retain only the options actually shown. */
export function reservationOptionBlock(item, index, unit = false) {
  const safe = publicReservationOption(item, unit);
  if (!safe) return '';
  const number = Number.isSafeInteger(index) && index >= 0 ? index + 1 : 1;
  const description = brief(safe.descripcion_corta || safe.descripcion_breve || safe.descripcion) || featureSummary(safe) || 'Sin descripción disponible.';
  return [`${number}. ${safe.nombre}`, description, ...(unit ? [reservationTariffLine(safe.totalRate)] : [])].join('\n');
}

const personalForms = {
  puedes: 'podés', quieres: 'querés', prefieres: 'preferís', tienes: 'tenés', necesitas: 'necesitás', deseas: 'deseás',
  eliges: 'elegís', sabes: 'sabés', conoces: 'conocés', entiendes: 'entendés', vienes: 'venís', sigues: 'seguís',
  encuentras: 'encontrás', debes: 'debés', confirmas: 'confirmás', viajas: 'viajás', tú: 'vos', contigo: 'con vos',
};
const imperatives = {
  elige: 'elegí', selecciona: 'seleccioná', confirma: 'confirmá', revisa: 'revisá', indica: 'indicá',
  dime: 'decime', cuéntame: 'contame', háblame: 'hablame', avísame: 'avisame', dinos: 'decinos',
  envíame: 'enviame', escríbeme: 'escribime', escribe: 'escribí', vuelve: 'volvé', continúa: 'continuá', mira: 'mirá',
};
const caseLike = (source, replacement) => source === source.toUpperCase() ? replacement.toUpperCase()
  : /^[A-ZÁÉÍÓÚÑ]/u.test(source) ? replacement[0].toUpperCase() + replacement.slice(1) : replacement;
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Deterministic dialect adjustment, never another model rewrite. Pass option
 * names in options.protectedTerms (or as an array) to preserve them verbatim. */
export function localizeReservationSpanish(value, language = 'es', options = {}) {
  if (typeof value !== 'string') return '';
  if (!/^es(?:[-_].+)?$/iu.test(language || '')) return value;
  const protectedTerms = Array.isArray(options) ? options : Array.isArray(options?.protectedTerms) ? options.protectedTerms : [];
  const protectedParts = [];
  let marker = '\uE000NR';
  while (value.includes(marker)) marker += 'R';
  const protect = part => { const token = `${marker}${protectedParts.length}\uE001`; protectedParts.push(part); return token; };
  const terms = [...new Set(protectedTerms.filter(term => typeof term === 'string' && term))].sort((a, b) => b.length - a.length);
  const protectedPattern = /```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s<>]+|www\.[^\s<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:^|\n)[ \t]*(?:Nombre|Propiedad|Unidad|Departamento|ID|C[oó]digo):[^\n]*|\/[a-záéíóúñ]+(?:[ _-][a-záéíóúñ]+)*|\b[a-z0-9]+(?:[_:-][a-z0-9]+)+\b/giu;
  // Protect in one pass so terms cannot accidentally match internal tokens.
  let result = value.replace(new RegExp([protectedPattern.source, ...terms.map(escapeRegExp)].join('|'), 'giu'), protect);
  result = result.replace(/(?<![\p{L}\p{N}_])(para|a|por) ti(?![\p{L}\p{N}_])/giu, (_match, preposition) => `${preposition} vos`);
  const forms = new RegExp(`(?<![\\p{L}\\p{N}_])(${Object.keys(personalForms).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  result = result.replace(forms, word => caseLike(word, personalForms[word.toLowerCase()]));
  const commands = new RegExp(`(^[ \\t]*(?:[-*•]\\s*)?|[.!?]\\s+|(?<![\\p{L}\\p{N}_])por favor[,;:]?\\s+)(${Object.keys(imperatives).join('|')})(?![\\p{L}\\p{N}_])`, 'gimu');
  result = result.replace(commands, (_match, prefix, word) => prefix + caseLike(word, imperatives[word.toLowerCase()]));
  return result.replace(new RegExp(`${escapeRegExp(marker)}(\\d+)\uE001`, 'gu'), (_match, index) => protectedParts[Number(index)]);
}
