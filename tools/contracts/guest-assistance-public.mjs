const text = (value) => typeof value === "string" ? value.trim() : "";
const PRIVATE = /(?:api[_ -]?key|access[_ -]?token|bearer\s|\bpassword\b|\bpasswd\b|contrase[nñ]a|\bclave\b|\bpin\b|cerradura|c[oó]digo\s+(?:de\s+)?(?:acceso|entrada|puerta)|(?:puerta|entrada|acceso)\s*[:=]?\s*\d{3,}|\bsk-[a-z0-9]{12,}|[a-z0-9_-]{40,}|\S+@\S+|\+?\d[\d ()-]{6,}\d)/iu;
const PRIVATE_KEY = /(?:api[_ -]?key|token|secret|password|passwd|contrase[nñ]a|clave|\bpin\b|lock|cerradura|access[_ -]?code|c[oó]digo|ssid|phone|telefono|tel[eé]fono|email|correo|guest|huesped|hu[eé]sped|booker|documento|pasaporte|private|intern[oa])/iu;

export function publicText(value, maximum = 2000) {
  if (typeof value !== "string") return null;
  const chunks = value.slice(0, 20000).split(/\n|;|(?<=[.!?])\s+/u).map((part) => part.trim()).filter(Boolean);
  const safe = chunks.filter((part) => !PRIVATE.test(part.replace(/\b\d{4}-\d{2}-\d{2}\b/gu, "fecha")) && !/https?:\/\//iu.test(part)).join(" ").slice(0, maximum).trim();
  return safe || null;
}

export function publicRegistrationUrl(value) {
  if (typeof value !== "string" || value.length > 1500) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        /(?:token|secret|password|api[_-]?key|bearer)/iu.test(url.pathname) || url.pathname.split("/").some((part) => part.length >= 32)) return null;
    return url.href;
  } catch { return null; }
}

export const publicTime = (value) => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value) ? value : null;

function wifiAvailability(value) {
  if (typeof value === "boolean") return value ? "Disponible" : "No disponible";
  if (typeof value !== "string") return null;
  const normalized = value.trim().normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  if (/^(?:no|sin wifi|no disponible|no hay wifi|no incluido)$/u.test(normalized)) return "No disponible";
  return /^(?:(?:si|disponible|incluido|gratuito|gratis)|(?:wifi|wi-fi|internet)(?:\s+(?:disponible|incluido|gratuito|gratis|sin cargo))?)[.!]?$/u.test(normalized) ? "Disponible" : null;
}

function publicFeatures(value,depth=0) {
  if (!value || typeof value !== "object" || depth>6) return {};
  if(Array.isArray(value)){
    const result={},conflicts=new Set();
    const safeItems=value.flatMap(item=>{
      if(!item||typeof item!=='object')return [item];
      const label=['nombre','name','amenity','caracteristica','característica','label','titulo','title'].find(key=>Object.hasOwn(item,key));
      if(label){
        const name=item[label];
        if(typeof name!=='string'||PRIVATE_KEY.test(name.replace(/[_-]/gu,' '))||publicText(name,120)!==name.trim())return [];
        const description=['descripcion','descripción','description','valor','value','detalle','details','contenido','content','disponible','available'].find(key=>Object.hasOwn(item,key));
        if(description&&typeof item[description]==='string'&&item[description].trim()&&publicText(item[description],300)!==item[description].trim())return [];
      }
      return [publicFeatures(item,depth+1)];
    });
    for(const row of listAmenities(safeItems).slice(0,300)){
      const key=row.name,value=typeof row.value==='string'&&row.value===row.name&&!row.description?true:row.value;
      if(!key||PRIVATE_KEY.test(key.replace(/[_-]/gu,' '))||!publicText(key,120)||conflicts.has(key))continue;
      if(Object.hasOwn(result,key)&&JSON.stringify(result[key])!==JSON.stringify(value)){delete result[key];conflicts.add(key);continue;}
      Object.defineProperty(result,key,{value,enumerable:true,configurable:true,writable:true});
    }
    return publicFeatures(result,depth+1);
  }
  const result = {};
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    if (!key || key.length > 120 || PRIVATE_KEY.test(key.replace(/[_-]/gu, " ")) || !publicText(key, 120) || ["__proto__", "constructor", "prototype"].includes(key)) continue;
    if (/^(?:wifi|wi-fi|internet)$/iu.test(key) && typeof item === "string") { const safe = wifiAvailability(item); if (safe) result[key] = safe; }
    else if (typeof item === "boolean" || typeof item === "number" && Number.isFinite(item)) result[key] = item;
    else if (typeof item === "string") { const safe = publicText(item, 300); if (safe) result[key] = safe; }
    else if (item && typeof item === "object" && !Array.isArray(item)) {
      const rawQuestion = item.question ?? item.pregunta ?? item.q;
      if (rawQuestion != null && !publicText(rawQuestion, 300)) continue;
      const safe = {};
      for (const child of ["available", "included", "count", "cantidad", "description", "descripcion", "label", "value"]) {
        const entry = item[child];
        if (typeof entry === "boolean" || typeof entry === "number" && Number.isFinite(entry)) safe[child] = entry;
        else if (typeof entry === "string" && publicText(entry, 200)) safe[child] = publicText(entry, 200);
      }
      const question = publicText(rawQuestion, 300);
      const answer = publicText(item.answer ?? item.respuesta ?? item.a, 1000);
      if (question) safe.question = question;
      if (answer) safe.answer = answer;
      if (Array.isArray(item.answers)) {
        const answers = item.answers.slice(0, 30).flatMap((entry) => {
          if (typeof entry === "boolean" || typeof entry === "number" && Number.isFinite(entry)) return [entry];
          if (typeof entry === "string") { const clean = publicText(entry, 400); return clean ? [clean] : []; }
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
          const rawLabel = entry.label ?? entry.answer ?? entry.respuesta;
          const label = publicText(rawLabel, 300);
          if (rawLabel != null && !label) return [];
          const value = typeof entry.value === "boolean" || typeof entry.value === "number" && Number.isFinite(entry.value) ? entry.value : publicText(entry.value, 400);
          return label || value != null ? [{ ...(label ? { label } : {}), ...(value != null ? { value } : {}) }] : [];
        });
        if (answers.length) safe.answers = answers;
      }
      if (Object.keys(safe).length) result[key] = safe;
      else if(!Object.keys(item).some(child=>PRIVATE_KEY.test(child.replace(/[_-]/gu,' ')))){const nested=publicFeatures(item,depth+1);if(Object.keys(nested).length)result[key]=nested;}
    }
  }
  return result;
}

function publicFaq(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const question = publicText(entry.question ?? entry.pregunta ?? entry.q, 300);
    const answer = publicText(entry.answer ?? entry.respuesta ?? entry.a, 1000);
    return question && answer ? [{ question, answer }] : [];
  });
}

function includedServices(value) {
  const entries = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return entries.slice(0, 30).flatMap((entry) => {
    if (typeof entry === "string") { const safe = publicText(entry, 200); return safe ? [safe] : []; }
    if (!entry || typeof entry !== "object" || entry.included === false) return [];
    const name = publicText(entry.name ?? entry.nombre, 150);
    const description = publicText(entry.description ?? entry.descripcion, 400);
    return name ? [{ name, ...(description ? { description } : {}) }] : [];
  });
}

function explicitOperations(data) {
  return {
    checkin_time: publicTime(data.checkin_time), checkout_time: publicTime(data.checkout_time),
    checkin_instructions: publicText(data.checkin_instructions, 1500), registration_url: publicRegistrationUrl(data.registration_url),
    included_services: includedServices(data.included_services),
  };
}

export function publicProperty(id, data) {
  const location = data.ubicacion && typeof data.ubicacion === "object" ? data.ubicacion : {};
  return {
    id, name: publicText(data.nombre ?? data.name ?? data.displayName, 200) || "Alojamiento",
    descripcion: publicText(data.descripcion), descripcion_detallada: publicText(data.descripcion_detallada, 4000),
    estacionamiento: publicText(data.estacionamiento, 500), mascotas: publicText(data.mascotas, 500), wifi: wifiAvailability(publicText(data.wifi, 500)),
    caracteristicas: publicFeatures(data.caracteristicas), faq: publicFaq(data.faq),
    ubicacion: { direccion: publicText(location.direccion, 500), zona: publicText(location.zona, 300),
      lat: typeof location.lat === "number" && Number.isFinite(location.lat) && Math.abs(location.lat) <= 90 ? location.lat : null,
      lng: typeof location.lng === "number" && Number.isFinite(location.lng) && Math.abs(location.lng) <= 180 ? location.lng : null },
    ...explicitOperations(data),
  };
}

export function publicDepartment(id, propertyId, data) {
  return { id, property_id: propertyId, name: publicText(data.nombre ?? data.name ?? data.wubook_shortname, 200) || "Unidad",
    descripcion: publicText(data.descripcion), consulta: publicText(data.consulta, 2000), caracteristicas: publicFeatures(data.caracteristicas), faq: publicFaq(data.faq),
    m2: publicText(data.m2, 80), vista: publicText(data.vista, 300), dormitorios: publicText(data.dormitorios, 120), capacidad: publicText(data.capacidad, 120),
    ...(typeof data.capacidad_num === "number" && Number.isFinite(data.capacidad_num) && data.capacidad_num > 0 ? { capacidad_num: data.capacidad_num } : {}),
    ...explicitOperations(data) };
}

export const PUBLIC_PROPERTY_FIELDS = ["nombre", "name", "displayName", "short_name", "alias", "aliases", "descripcion", "descripcion_detallada", "estacionamiento", "mascotas", "wifi", "caracteristicas", "faq", "ubicacion", "checkin_time", "checkout_time", "checkin_instructions", "registration_url", "included_services"];
export const PUBLIC_DEPARTMENT_FIELDS = ["nombre", "name", "wubook_shortname", "codigo_depto", "descripcion", "consulta", "caracteristicas", "faq", "m2", "vista", "dormitorios", "capacidad", "capacidad_num", "checkin_time", "checkout_time", "checkin_instructions", "registration_url", "included_services"];
import {listAmenities} from './catalog-amenities.mjs';
