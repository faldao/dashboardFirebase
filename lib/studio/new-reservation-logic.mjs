/** Pure orchestration. Existing handlers own extraction, availability and intent. */
import { publicReservationOption, reservationOptionBlock, reservationTariffLine, localizeReservationSpanish } from './new-reservation-presentation.mjs';
import { reservationAttachments, reservationPage, reservationPageOptions, reservationCollectionId, normalizeReservationInteraction } from './reservation-media.mjs';
export const NEW_RESERVATION_OPERATION = 'new-reservation';
export const isNewReservationStep = step => step?.type === 'api' && step.apiMode === 'local' && step.operation === NEW_RESERVATION_OPERATION;

const FIELDS = ['nombre', 'checkin', 'checkout', 'zona', 'personas'];
const SEARCH_FIELDS = ['checkin', 'checkout', 'zona', 'personas'];
const STAGES = new Set(['search', 'properties', 'property', 'units', 'unit', 'commercial', 'ended']);
const PENDING = new Set(['search', 'property', 'unit']);
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = (value, max = 4096) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const normal = value => text(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim();
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/u.test(value) ? value : Number.isSafeInteger(value) && value >= 0 ? String(value) : '';
// Remove retired additions when resuming a saved conversation or an echoed reply.
const actionFooters = [
  '/volver · /cambiar fechas · /cambiar zona · /cambiar personas · /cambiar nombre · /inicio · /salir',
  'Podés corregir tus datos con /cambiar fechas, /cambiar zona, /cambiar personas o /cambiar nombre. /inicio · /salir',
  '¿Querés continuar con la gestión de la reserva?',
];
const own = (value, key) => Object.hasOwn(value, key);

function date(value) {
  if (typeof value !== 'string' || !/^\d{2}\/\d{2}\/\d{4}$/u.test(value)) return null;
  const [day, month, year] = value.split('/').map(Number), parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCDate() === day && parsed.getUTCMonth() === month - 1 && parsed.getUTCFullYear() === year ? value : null;
}
function data(value = {}, previous = {}) {
  const result = {};
  for (const key of FIELDS) {
    const current = own(value, key) ? value[key] : previous[key];
    result[key] = key === 'personas' ? Number.isSafeInteger(current) && current > 0 ? current : null
      : key === 'checkin' || key === 'checkout' ? date(current) : text(current, key === 'nombre' ? 200 : 160) || null;
  }
  return result;
}
function rangeValid(value) {
  if (!value.checkin || !value.checkout) return false;
  const stamp = raw => { const [d, m, y] = raw.split('/').map(Number); return Date.UTC(y, m - 1, d); };
  return stamp(value.checkout) > stamp(value.checkin);
}
const publicOption = publicReservationOption;
function options(value, unit = false) {
  const found = new Map();
  for (const item of Array.isArray(value) ? value : []) {
    const safe = publicOption(item, unit);
    if (safe && !found.has(safe.id)) found.set(safe.id, safe);
  }
  return [...found.values()];
}
function requestValue(value, pending) {
  if (!object(value) || !PENDING.has(pending)) return null;
  const result = { datos: data(object(value.datos) ? value.datos : {}), user_message: text(value.user_message) };
  if (pending === 'search' && value.interpretar_cambios === true) result.interpretar_cambios = true;
  if (!result.user_message) return null;
  if (pending !== 'search') { result.propiedad_id = identifier(value.propiedad_id); if (!result.propiedad_id) return null; }
  if (pending === 'unit') { result.departamento_id = identifier(value.departamento_id); if (!result.departamento_id) return null; }
  return result;
}
function savedRequest(value) {
  if (!object(value) || !PENDING.has(value.pending)) return null;
  const request = requestValue(value.request, value.pending);
  return request ? { pending: value.pending, request, selectionOnly: value.selectionOnly === true } : null;
}
function contact(value = {}) {
  const result = {};
  const nombre = text(value.nombre_usuario || value.nombre, 200), telefono = text(value.telefono || value.telefono_conversacion, 30), correo = text(value.correo, 254);
  if (nombre) result.nombre = nombre;
  if (/^\+[1-9]\d{7,14}$/u.test(telefono)) result.telefono = telefono;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(correo)) result.correo = correo;
  return result;
}
const criteriaKey = value => JSON.stringify(SEARCH_FIELDS.map(key => value[key] ?? null));
function preference(value) {
  if (!object(value)) return null;
  const property = publicOption(value.property), unit = publicOption(value.unit, true);
  return property || unit ? { property, unit } : null;
}
function probeValue(value) {
  if (!object(value) || !['properties', 'property', 'units', 'unit'].includes(value.stage)) return null;
  return { stage: value.stage, user_message: text(value.user_message),
    properties: options(value.properties), units: options(value.units, true),
    propertyId: identifier(value.propertyId) || null, unitId: identifier(value.unitId) || null,
    confirmed: value.confirmed === true, awaitingCommercialDecision: value.awaitingCommercialDecision === true,
    availabilityKey: typeof value.availabilityKey === 'string' ? value.availabilityKey.slice(0, 500) : null,
    unitsKey: typeof value.unitsKey === 'string' ? value.unitsKey.slice(0, 500) : null,
  };
}
function stateValue(value, context) {
  const source = object(value) ? value : {};
  const canonical = data(object(source.data) ? source.data : {});
  if ((!object(source.data) || !own(source.data, 'nombre')) && text(context?.nombre_usuario, 200)) canonical.nombre = text(context.nombre_usuario, 200);
  const state = {
    stage: STAGES.has(source.stage) ? source.stage : 'search', data: canonical,
    properties: options(source.properties), units: options(source.units, true),
    propertyId: identifier(source.propertyId) || null, unitId: identifier(source.unitId) || null,
    confirmed: source.confirmed === true, selectionOnly: source.selectionOnly === true,
    awaitingCommercialDecision: source.awaitingCommercialDecision === true,
    pending: PENDING.has(source.pending) ? source.pending : null,
    lastRequest: savedRequest(source.lastRequest), retryRequest: savedRequest(source.retryRequest),
    message: text(source.message), returningToSearch: source.returningToSearch === true,
    contact: contact({ ...contact(source.contact), ...contact(context) }),
    language: ['es', 'en', 'pt'].includes(context?.idioma) ? context.idioma : ['es', 'en', 'pt'].includes(source.language) ? source.language : 'es',
    preference: preference(source.preference), probe: probeValue(source.probe),
    availabilityKey: typeof source.availabilityKey === 'string' ? source.availabilityKey.slice(0, 500) : !own(source, 'availabilityKey') && source.confirmed === true ? criteriaKey(canonical) : null,
    unitsKey: typeof source.unitsKey === 'string' ? source.unitsKey.slice(0, 500) : !own(source, 'unitsKey') && source.confirmed === true && Array.isArray(source.units) && source.units.length ? criteriaKey(canonical) : null,
    availabilityChecked: source.availabilityChecked === true,
    notice: text(source.notice, 500),
    mediaRevision: Number.isSafeInteger(source.mediaRevision) && source.mediaRevision >= 0 ? source.mediaRevision : 0,
    mediaPages: { property: Number.isSafeInteger(source.mediaPages?.property) && source.mediaPages.property >= 0 ? source.mediaPages.property : 0,
      unit: Number.isSafeInteger(source.mediaPages?.unit) && source.mediaPages.unit >= 0 ? source.mediaPages.unit : 0 },
    mediaView: source.mediaView?.type === 'gallery' && ['property','unit'].includes(source.mediaView.entityType) && identifier(source.mediaView.id)
      ? {type:'gallery',entityType:source.mediaView.entityType,id:identifier(source.mediaView.id),...(source.mediaView.entityType==='unit'?{parentId:identifier(source.mediaView.parentId)}:{})} : null,
  };
  if (!state.properties.some(item => item.id === state.propertyId)) state.propertyId = null;
  if (!state.units.some(item => item.id === state.unitId)) state.unitId = null;
  return state;
}
function clearSelection(state, property = true) {
  state.mediaView = null;
  state.unitId = null; state.awaitingCommercialDecision = false;
  if (property) { state.propertyId = null; state.units = []; state.mediaPages.unit = 0; }
  state.selectionOnly = false; state.pending = null; state.retryRequest = null; state.probe = null;
  state.availabilityChecked = false;
  if (property) { state.availabilityKey = null; state.unitsKey = null; }
}
function rememberPreference(state) {
  const property = state.properties.find(item => item.id === state.propertyId);
  const unit = state.units.find(item => item.id === state.unitId);
  if (property || unit) state.preference = { property: property || state.preference?.property || null, unit: unit || state.preference?.unit || null };
}
function summary(state) {
  const labels = { nombre: 'Nombre', checkin: 'Ingreso', checkout: 'Salida', zona: 'Zona', personas: 'Personas' };
  return FIELDS.filter(key => state.data[key] != null).map(key => `${labels[key]}: ${state.data[key]}`).join('\n');
}
function listing(state, unit) {
  // Keep the complete availability set; the presentation owns its ten-card page.
  const list = reservationPageOptions(state, unit ? 'unit' : 'property');
  let body = `${state.notice ? `${state.notice}\n\n` : ''}${unit ? 'Elegí una unidad por su número o nombre:' : 'Elegí una propiedad por su número o nombre:'}`;
  state.notice = '';
  for (const [index,item] of list.entries()) {
    const block=reservationOptionBlock(item,index,unit).split('\n');
    // Text is a compatible fallback; cards retain the full public title/details.
    const line=`\n\n${block.map((part,i)=>part.length>(i===0?115:200)?part.slice(0,i===0?114:199)+'…':part).join('\n')}`;
    if ((body+line).length<=4096) body+=line;
  }
  const total=unit?state.units.length:state.properties.length;
  if(total>10)body+=`\n\nOpciones ${reservationPage(state,unit?'unit':'property')*10+1}–${reservationPage(state,unit?'unit':'property')*10+list.length} de ${total}.`;
  return body;
}
function defaultMessage(state) {
  if (state.stage === 'properties') return listing(state, false);
  if (state.stage === 'units') return listing(state, true);
  if (state.stage === 'property') return `Propiedad elegida: ${state.properties.find(item => item.id === state.propertyId)?.nombre || 'pendiente'}. Podés pedir más información o ver las unidades.`;
  if (state.stage === 'unit') return `Unidad elegida: ${state.units.find(item => item.id === state.unitId)?.nombre || 'pendiente'}.`;
  if (state.stage === 'commercial') return 'Tu selección está lista para gestión comercial. La reserva todavía no está creada ni confirmada.';
  if (state.stage === 'ended') return 'Dejamos la búsqueda acá. Gracias por conversar con nosotros.';
  return `${summary(state)}${summary(state) ? '\n\n' : ''}Contame las fechas de ingreso y salida, la zona y la cantidad de personas que todavía falten.`;
}
function selectedMessage(state, unit) {
  const item = (unit ? state.units : state.properties).find(option => option.id === (unit ? state.unitId : state.propertyId));
  if (!item) return defaultMessage(state);
  const [, ...details] = reservationOptionBlock(item, 0, unit).split('\n');
  return `Elegiste ${item.nombre}.\n${details.join('\n')}`;
}
function emit(state, route, message, extra = {}) {
  const clean = actionFooters.reduce((body, footer) => body.replaceAll(footer, ''), text(message || state.message || defaultMessage(state))).trim();
  const output = localizeReservationSpanish(clean, state.language, { protectedTerms: [state.data.nombre, ...state.properties.map(item => item.nombre), ...state.units.map(item => item.nombre)].filter(Boolean) });
  state.message = output;
  const attachments=route.startsWith('wait_')?reservationAttachments(state):[];
  const carousel=attachments.find(item=>item.type==='carousel'&&item.replaceText);
  if(carousel){
    const starts=['Elegí una unidad por su número o nombre:','Elegí una propiedad por su número o nombre:'].map(label=>output.indexOf(label)).filter(index=>index>=0);
    const prefix=starts.length?output.slice(0,Math.min(...starts)).trim():output;
    if(prefix&&prefix!==carousel.text)carousel.text=text(`${prefix}\n\n${carousel.text}`);
  }
  return { state, route, request: null, message: output, attachments, ...extra };
}
function wait(state, message) {
  return emit(state, state.stage === 'commercial' ? 'commercial' : state.stage === 'ended' ? 'end' : `wait_${state.stage}`, message);
}
function call(state, pending, message, selectionOnly = false) {
  const request = { datos: data(state.data), user_message: text(message) };
  if (pending !== 'search') request.propiedad_id = state.propertyId;
  if (pending === 'unit') request.departamento_id = state.unitId;
  state.pending = pending; state.selectionOnly = selectionOnly; state.retryRequest = null;
  state.lastRequest = { pending, request: structuredClone(request), selectionOnly };
  return { state, route: `call_${pending}`, request, message: '' };
}
function failed(state) {
  state.retryRequest = state.lastRequest; state.pending = null;
  return wait(state, 'No pude completar este paso. Conservé los datos; podés usar /reintentar o /volver. /inicio · /salir');
}
function choose(message, list) {
  const raw = text(message), key = normal(raw);
  if (/^\d+$/u.test(raw)) {
    const index = Number(raw) - 1;
    if (index >= 0 && index < list.length) return list[index];
  }
  const matches = list.filter(item => item.id === raw || normal(item.nombre) === key);
  return matches.length === 1 ? matches[0] : null;
}
function naturalChoice(message, list) {
  const exact = choose(message, list);
  if (exact) return exact;
  const value = normal(message).replace(/[.!]+$/u, '').trim();
  // Only resolve affirmative selections against actual options. Questions,
  // negations and comparisons do not become a selection through a name match.
  if (/[?¿]/u.test(value) || /\b(?:no|ni|ningun|ninguna|descarto|descartar|entre|ambos|ambas|comparar|comparo)\b/u.test(value)) return null;
  if (!/\b(?:elijo|elegir|quiero|prefiero|vuelvo|volver|quedo|reservar|reservame|me gustaria)\b/u.test(value)) return null;
  const tokens = input => ` ${input.replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/gu, ' ').trim()} `;
  const haystack = tokens(value);
  const matches = list.filter(item => haystack.includes(tokens(normal(item.nombre))) ||
    [...normal(item.nombre).matchAll(/\b\d+\b/gu)].some(match => {
      const number = match[0];
      return list.filter(other => new RegExp(`\\b${number}\\b`, 'u').test(normal(other.nombre))).length === 1 &&
        new RegExp(`\\b(?:el|la|unidad|departamento|studio) ${number}\\b`, 'u').test(value);
    }));
  return matches.length === 1 ? matches[0] : null;
}
function beginProbe(state, message) {
  state.probe = { stage: state.stage, user_message: message, properties: options(state.properties), units: options(state.units, true),
    propertyId: state.propertyId, unitId: state.unitId, confirmed: state.confirmed,
    awaitingCommercialDecision: state.awaitingCommercialDecision, availabilityKey: state.availabilityKey, unitsKey: state.unitsKey };
  const result = call(state, 'search', message);
  result.request.interpretar_cambios = true;
  state.lastRequest.request.interpretar_cambios = true;
  return result;
}
function continueInput(state, input) {
  if (state.stage === 'properties' || state.stage === 'units') {
    const unit = state.stage === 'units', list = reservationPageOptions(state,unit?'unit':'property'), selected = naturalChoice(input, list);
    if (!selected) return wait(state, `${list.length === 1 ? 'Para esta búsqueda tengo una sola opción disponible. Si querés ampliar la búsqueda, indicame otra zona o nuevas fechas.' : 'Decime cuál de estas opciones preferís; podés usar su nombre o número.'}\n\n${listing(state, unit)}`);
    if (unit) { state.unitId = selected.id; state.stage = 'unit'; return call(state, 'unit', input, true); }
    state.propertyId = selected.id; state.unitId = null; state.units = []; state.unitsKey = null; state.stage = 'property'; return call(state, 'property', input, true);
  }
  const selectedUnit = naturalChoice(input, state.units);
  if (state.stage === 'unit' && selectedUnit && selectedUnit.id !== state.unitId) {
    state.unitId = selectedUnit.id; state.awaitingCommercialDecision = false;
    return call(state, 'unit', input, true);
  }
  const selectedProperty = naturalChoice(input, state.properties);
  if (selectedProperty && selectedProperty.id !== state.propertyId) {
    state.propertyId = selectedProperty.id; state.unitId = null; state.units = []; state.unitsKey = null; state.awaitingCommercialDecision = false; state.stage = 'property';
    return call(state, 'property', input, true);
  }
  if (state.stage === 'unit' && state.availabilityChecked &&
      /\b(?:disponib\w*|cupo)\b/u.test(normal(input)) &&
      !/\b(?:otr[oa]s?|cambiar|reserv\w*|avanz\w*|continu\w*)\b/u.test(normal(input))) {
    return wait(state, availabilityReply(state));
  }
  if (state.stage === 'property' && state.propertyId) return call(state, 'property', input);
  if (state.stage === 'unit' && state.propertyId && state.unitId) return call(state, 'unit', input);
  clearSelection(state); state.stage = 'search'; state.confirmed = false; state.properties = [];
  return wait(state, 'Necesitamos revisar los datos de la búsqueda antes de seguir.');
}
function probeResult(state, response, reply) {
  const probe = state.probe, incoming = data(response.datos, state.data);
  const changed = SEARCH_FIELDS.some(key => incoming[key] !== state.data[key]);
  const available = options(response.propiedades);
  state.pending = null; state.retryRequest = null; state.probe = null;
  if (changed) {
    rememberPreference(state);
    for (const key of SEARCH_FIELDS) state.data[key] = incoming[key];
    clearSelection(state); state.properties = []; state.confirmed = false; state.stage = 'search';
    return wait(state, available.length && FIELDS.every(key => state.data[key] != null) && state.language === 'es'
      ? `Actualicé los datos de la búsqueda:\n\n${summary(state)}\n\n¿Confirmás que busque propiedades con estos datos?` : reply);
  }
  rememberPreference(state);
  Object.assign(state, probe); delete state.user_message; state.probe = null; state.lastRequest = null;
  state.properties = available;
  state.mediaRevision++; state.mediaPages.property=0;
  state.availabilityChecked = true;
  state.availabilityKey = available.length ? criteriaKey(state.data) : null;
  if (!available.length) {
    rememberPreference(state); clearSelection(state); state.confirmed = false; state.stage = 'search'; state.properties = [];
    return wait(state, reply);
  }
  const requestedProperty = naturalChoice(probe.user_message, probe.properties);
  if (requestedProperty && !available.some(item => item.id === requestedProperty.id)) {
    rememberPreference(state); clearSelection(state); state.properties = available; state.confirmed = true;
    state.availabilityKey = criteriaKey(state.data); state.stage = 'properties';
    state.notice = `${requestedProperty.nombre} ya no figura entre las opciones disponibles para esta búsqueda.`;
    return wait(state, listing(state, false));
  }
  if (state.propertyId && !available.some(item => item.id === state.propertyId)) {
    const previousName = probe.properties.find(item => item.id === state.propertyId)?.nombre || 'La propiedad anterior';
    rememberPreference(state); clearSelection(state); state.properties = available; state.confirmed = true;
    state.availabilityKey = criteriaKey(state.data); state.stage = 'properties';
    if (requestedProperty) return continueInput(state, probe.user_message);
    state.notice = `${previousName} ya no figura entre las opciones disponibles para esta búsqueda.`;
    return wait(state, listing(state, false));
  }
  if (['units', 'unit'].includes(state.stage)) {
    const property = response.propiedades.find(item => identifier(item.id) === state.propertyId);
    const requestedUnit = naturalChoice(probe.user_message, probe.units);
    const currentIds = Array.isArray(property?.departamentos_disponibles) ? new Set(property.departamentos_disponibles.map(item => identifier(item.id))) : null;
    // H1 owns current availability; a historical unit never proves current cupo.
    if (state.unitsKey !== criteriaKey(state.data) || !currentIds || state.unitId && !currentIds.has(state.unitId) || requestedUnit && !currentIds.has(requestedUnit.id)) {
      rememberPreference(state); clearSelection(state, false); state.stage = 'property';
      if (requestedUnit && currentIds && !currentIds.has(requestedUnit.id)) state.notice = `${requestedUnit.nombre} ya no figura entre las opciones disponibles para esta búsqueda.`;
      return call(state, 'property', 'Quiero ver los departamentos disponibles.');
    }
    state.units = state.units.filter(item => currentIds.has(item.id));
  }
  return continueInput(state, probe.user_message);
}
function availabilityReply(state) {
  const unit = state.units.find(item => item.id === state.unitId);
  if (state.language === 'en') return `I checked availability from ${state.data.checkin} to ${state.data.checkout} for ${state.data.personas} guests. ${unit?.nombre || 'The selected unit'} is available for this search.`;
  if (state.language === 'pt') return `Consultei a disponibilidade de ${state.data.checkin} a ${state.data.checkout} para ${state.data.personas} pessoas. ${unit?.nombre || 'A unidade escolhida'} está disponível para esta busca.`;
  return `Consulté la disponibilidad para el ${state.data.checkin} al ${state.data.checkout}, para ${state.data.personas} personas. ${unit?.nombre || 'La unidad elegida'} figura disponible para esa búsqueda.`;
}
function factualReply(state, reply) {
  if (state.language === 'es' && state.stage === 'unit' && state.availabilityChecked && state.availabilityKey === criteriaKey(state.data) &&
      /\b(?:no tengo acceso|no puedo (?:consultar|verificar|confirmar))[^.!\n]{0,200}(?:disponibilidad|tiempo real)/iu.test(reply)) return availabilityReply(state);
  return reply;
}
function showGallery(state,entityType,item){
  state.mediaView={type:'gallery',entityType,id:item.id,...(entityType==='unit'?{parentId:state.propertyId}:{})};
  const count=item.galeria?.length||0;
  const subject=item.gallerySource?.entityType==='unit'?`${item.gallerySource.title}, dentro de ${item.nombre}`:item.nombre;
  return wait(state,count?`${item.gallerySource?'Como referencia de esta propiedad, te':'Te'} paso ${count===1?'la foto disponible':`las ${count} fotos disponibles`} de ${subject}.`:`Por ahora no tengo fotos cargadas de ${item.nombre}.`);
}
function mediaInput(state,input,rawInteraction,previousView){
  if(!['properties','property','units','unit'].includes(state.stage))return rawInteraction!=null?wait(state,'Esas opciones ya cambiaron. Revisemos la búsqueda actual.'):null;
  if(rawInteraction!=null){
    const action=normalizeReservationInteraction(rawInteraction),entityType=action?.entityType,unit=entityType==='unit';
    const list=unit?state.units:state.properties;
    if(!action||action.collectionId!==reservationCollectionId(state,entityType)||unit&&(!state.propertyId||action.parentId&&action.parentId!==state.propertyId))return wait(state,'Estas opciones cambiaron. Elegí sobre la lista actual.');
    if(action.type==='page'){
      if(!(unit?['units','unit']:['properties','property']).includes(state.stage)||action.page>=Math.ceil(list.length/10))return wait(state,'Esa página ya no está disponible. Revisá las opciones actuales.');
      if(state.stage===(unit?'unit':'property')){const availability=state.availabilityKey;clearSelection(state,!unit);if(!unit)state.availabilityKey=availability;state.stage=unit?'units':'properties';}
      state.mediaPages[entityType]=action.page;
      return wait(state,listing(state,unit));
    }
    const item=list.find(option=>option.id===action.id);
    const shown=['properties','units'].includes(state.stage)?reservationPageOptions(state,entityType):list.filter(option=>option.id===(unit?state.unitId:state.propertyId));
    const viewed=previousView?.type==='gallery'&&previousView.entityType===entityType&&previousView.id===item?.id&&(!unit||previousView.parentId===state.propertyId);
    if(!item||!viewed&&!shown.some(option=>option.id===item.id)||unit&&!['units','unit'].includes(state.stage)||!unit&&!['properties','property'].includes(state.stage))return wait(state,'Esa opción ya no está en la lista actual. Revisá las opciones disponibles.');
    if(action.type==='gallery')return showGallery(state,entityType,item);
    if(!state.confirmed||state.availabilityKey!==criteriaKey(state.data)||unit&&state.unitsKey!==criteriaKey(state.data))return wait(state,'Primero necesitamos actualizar la disponibilidad de esta búsqueda.');
    if(unit){state.unitId=item.id;state.stage='unit';state.awaitingCommercialDecision=false;return call(state,'unit',`Elijo ${item.nombre}.`,true);}
    state.propertyId=item.id;state.unitId=null;state.units=[];state.unitsKey=null;state.mediaPages.unit=0;state.stage='property';
    return call(state,'property',`Elijo ${item.nombre}.`,true);
  }
  const value=normal(input).replace(/[.!?¿¡]+$/gu,'').trim();
  if(/\b(?:fotos?|imagenes|fotografias?)\b/u.test(value)&&! /\b(?:no|sin)\b/u.test(value)){
    const explicitProperty=/\b(?:propiedad|complejo|edificio)\b/u.test(value),explicitUnit=/\b(?:departamento|depto|unidad|studio)\b/u.test(value);
    const entityType=explicitProperty&&!explicitUnit?'property':explicitUnit?'unit':['units','unit'].includes(state.stage)?'unit':'property';
    const list=entityType==='unit'?state.units:state.properties;
    const matches=list.filter(item=>{
      if(value.includes(normal(item.nombre)))return true;
      return [...normal(item.nombre).matchAll(/\b\d+\b/gu)].some(([number])=>list.filter(other=>new RegExp(`\\b${number}\\b`,'u').test(normal(other.nombre))).length===1&&new RegExp(`\\b(?:de|del|de la|propiedad|departamento|depto|unidad|studio) (?:numero )?${number}\\b`,'u').test(value));
    });
    const selectedId=entityType==='unit'?state.unitId:state.propertyId;
    const referencesOther=/\b(?:otra|otras|otro|otros|del|de la|departamento|depto|unidad|studio|propiedad)\b/u.test(value);
    const item=matches.length===1?matches[0]:!matches.length&&!referencesOther?list.find(option=>option.id===selectedId)||(list.length===1?list[0]:null):null;
    return item?showGallery(state,entityType,item):wait(state,`¿De cuál ${entityType==='unit'?'departamento':'propiedad'} querés ver las fotos? Indicame su nombre.`);
  }
  if(['properties','units'].includes(state.stage)){
    const entityType=state.stage==='units'?'unit':'property',unit=entityType==='unit',page=reservationPage(state,entityType),count=Math.ceil((unit?state.units:state.properties).length/10);
    const next=/^(?:ver |mostrar |quiero ver )?(?:mas opciones|mas propiedades|mas departamentos|siguientes|pagina siguiente)$/u.test(value),back=/^(?:ver |mostrar )?(?:opciones anteriores|anteriores|pagina anterior)$/u.test(value),all=/^(?:ver |mostrar )?todas(?: las opciones)?$/u.test(value);
    if(next||back||all){
      const target=all?0:page+(next?1:-1);
      if(target<0||target>=count)return wait(state,`${next?'Estas son las últimas opciones disponibles.':'Estás en la primera página.'}\n\n${listing(state,unit)}`);
      state.mediaPages[entityType]=target;return wait(state,listing(state,unit));
    }
  }
  return null;
}
function control(state, message) {
  const raw = normal(message), command = raw.startsWith('/') ? raw : `/${raw}`;
  if (command === '/salir') { state.stage = 'ended'; state.pending = null; state.retryRequest = null; state.probe = null; return wait(state, defaultMessage(state)); }
  if (command === '/inicio') { state.pending = null; state.retryRequest = null; state.probe = null; return emit(state, 'exit', 'Volvemos al inicio y conservamos el borrador de tu búsqueda.'); }
  if (state.stage === 'commercial' && (command === '/reintentar' || /^\/cambiar (?:fechas|zona|personas|nombre)$/u.test(command))) {
    return wait(state, 'La elección ya está pendiente de gestión comercial. Conservamos el expediente; para revisarlo, continuá con el equipo o usá /inicio. Esto no confirma una reserva.');
  }
  if (command === '/reintentar') {
    if (!state.retryRequest) return wait(state, 'No hay un paso fallido para reintentar.');
    const saved = state.retryRequest; state.pending = saved.pending; state.lastRequest = saved;
    state.selectionOnly = saved.selectionOnly; state.retryRequest = null;
    return { state, route: `call_${saved.pending}`, request: structuredClone(saved.request), message: '' };
  }
  const change = /^\/cambiar (fechas|zona|personas|nombre)$/u.exec(command);
  if (change) {
    rememberPreference(state);
    const keys = change[1] === 'fechas' ? ['checkin', 'checkout'] : [change[1]];
    for (const key of keys) state.data[key] = null;
    clearSelection(state); state.confirmed = false; state.properties = []; state.stage = 'search'; state.returningToSearch = true;
    const questions = { fechas: '¿Cuáles son las nuevas fechas de ingreso y salida?', zona: '¿Qué zona querés buscar?', personas: '¿Para cuántas personas buscás?', nombre: '¿Cuál es tu nombre?' };
    return wait(state, questions[change[1]]);
  }
  if (command !== '/volver') return null;
  state.pending = null; state.retryRequest = null; state.probe = null;
  if (state.stage === 'search') return emit(state, 'exit', 'Volvemos al inicio y conservamos los datos de tu búsqueda.');
  if (state.stage === 'properties') {
    clearSelection(state); state.properties = []; state.confirmed = false; state.stage = 'search'; state.returningToSearch = true;
    return wait(state, 'Volvemos a los datos de la búsqueda. Indicame qué querés corregir o usá /cambiar fechas, /cambiar zona, /cambiar personas o /cambiar nombre.');
  }
  if (state.stage === 'property') { const availability=state.availabilityKey;clearSelection(state);state.availabilityKey=availability;state.stage = 'properties'; return wait(state, listing(state, false)); }
  if (state.stage === 'units') { clearSelection(state, false); state.stage = 'property'; return wait(state, defaultMessage(state)); }
  if (state.stage === 'unit') { clearSelection(state, false); state.stage = 'units'; return wait(state, listing(state, true)); }
  // A commercial request can already have been recorded by the caller; never undo it locally.
  return wait(state, 'La selección ya pasó a gestión comercial. Para revisarla, continuá con el equipo; esto no confirma una reserva.');
}
function decision(message, state) {
  // HANDLER3 classifies intent; orchestration only binds that classification to
  // a later, nonempty turn after an actual selection.
  const value = normal(message).replace(/[.!]+$/u, '').trim();
  return state.awaitingCommercialDecision && Boolean(value) && !['no', 'no gracias', 'no quiero reservar', 'not now', 'no thanks', 'nao'].includes(value);
}
function commercial(state) {
  const property = state.properties.find(item => item.id === state.propertyId), unit = state.units.find(item => item.id === state.unitId);
  if (!property || !unit || !FIELDS.every(key => state.data[key] != null) || !rangeValid(state.data) || state.probe || !state.confirmed ||
      state.availabilityKey !== criteriaKey(state.data) || state.unitsKey !== criteriaKey(state.data)) return failed(state);
  state.stage = 'commercial';
  const handoff = { tipo: 'nueva_reserva', estado: 'pendiente_gestion_comercial', datos: data(state.data), propiedad: { ...property }, departamento: { ...unit }, contacto: { ...state.contact } };
  return emit(state, 'commercial', `${summary(state)}\nPropiedad: ${property.nombre}\nUnidad: ${unit.nombre}\n${reservationTariffLine(unit.totalRate)}\n\nTu selección está lista para gestión comercial. La reserva todavía no está creada ni confirmada.`, { handoff });
}
function result(state, response) {
  const pending = state.pending;
  if (!pending || !object(response) || !object(response.datos)) return failed(state);
  const reply = text(response.respuesta) || text(response.respuesta_ia);
  if (!reply) return failed(state);
  if (pending === 'search' && (![0, 1].includes(response.completo) || ![0, 1].includes(response.confirmado) || !Array.isArray(response.propiedades))) return failed(state);
  if (pending === 'property' && (![0, 1].includes(response.reiniciar_propiedad) || ![0, 1].includes(response.avanzar_departamentos) || !Array.isArray(response.departamentos) || typeof response.intencion !== 'string')) return failed(state);
  if (pending === 'unit' && (![0, 1].includes(response.reiniciar_propiedad) || ![0, 1].includes(response.reiniciar_departamento) || typeof response.intencion !== 'string')) return failed(state);
  if (pending === 'property' && (response.reiniciar_propiedad !== Number(response.intencion === 'cambiar_propiedad') || response.avanzar_departamentos !== Number(response.intencion === 'ver_departamentos'))) return failed(state);
  if (pending === 'unit' && (response.reiniciar_propiedad !== Number(response.intencion === 'cambiar_propiedad') || response.reiniciar_departamento !== Number(response.intencion === 'cambiar_departamento'))) return failed(state);
  if (pending === 'search' && state.probe) return probeResult(state, response, reply);
  // H2/H3 do not own search extraction. Their echoed data cannot silently
  // replace confirmed criteria or the guest's literal name.
  if (pending !== 'search' && SEARCH_FIELDS.some(key => own(response.datos, key) && data(response.datos, state.data)[key] !== state.data[key])) return failed(state);
  const wasSelection = state.selectionOnly;
  if (pending === 'search') state.data = data(response.datos, state.data);
  state.pending = null; state.retryRequest = null; state.selectionOnly = false;
  if (pending === 'search') {
    state.confirmed = false; clearSelection(state); state.properties = [];
    const before = state.lastRequest?.request.datos;
    const changedConfirmedSummary = before && FIELDS.every(key => before[key] != null) && FIELDS.some(key => before[key] !== state.data[key]);
    if (!changedConfirmedSummary && response.confirmado === 1 && response.completo === 1 && FIELDS.every(key => state.data[key] != null) && rangeValid(state.data)) {
      state.properties = options(response.propiedades);
      state.mediaRevision++; state.mediaPages={property:0,unit:0};
      if (state.properties.length) { state.confirmed = true; state.availabilityKey = criteriaKey(state.data); state.stage = 'properties'; return wait(state, listing(state, false)); }
    }
    state.stage = 'search';
    return wait(state, reply);
  }
  if (pending === 'property') {
    if (!['ver_mas_info', 'ninguna', 'cambiar_propiedad', 'ver_departamentos'].includes(response.intencion)) {
      state.stage = 'property';
      return wait(state, 'No pude interpretar qué querés hacer con esta propiedad. Podés pedir más información o ver las unidades.');
    }
    if (wasSelection && response.intencion === 'cambiar_propiedad') {
      state.stage = 'property';
      return wait(state, selectedMessage(state, false));
    }
    if (response.intencion === 'cambiar_propiedad' && response.reiniciar_propiedad === 1) {
      clearSelection(state); state.stage = 'properties'; return wait(state, listing(state, false));
    }
    if (!wasSelection && response.intencion === 'ver_departamentos' && response.avanzar_departamentos === 1) {
      state.units = options(response.departamentos, true); state.unitId = null;
      state.mediaRevision++; state.mediaPages.unit=0;
      if (state.units.length) { state.unitsKey = criteriaKey(state.data); state.stage = 'units'; return wait(state, listing(state, true)); }
      state.stage = 'property';
      return wait(state, 'No pude obtener opciones de unidades para mostrar. Esto no confirma que no haya disponibilidad. Podés volver a pedirlas, elegir otra propiedad con /volver o cambiar la búsqueda.');
    }
    state.stage = 'property';
    const body = wasSelection && response.intencion === 'ver_departamentos' ? defaultMessage(state) : reply;
    return wait(state, body);
  }
  if (!['ver_mas_info_depto', 'ver_mas_info_propiedad', 'ninguna', 'cambiar_departamento', 'cambiar_propiedad', 'proceder_reserva'].includes(response.intencion)) {
    state.stage = 'unit'; state.awaitingCommercialDecision = false;
    return wait(state, 'No pude interpretar qué querés hacer con esta unidad. Podés pedir más información o indicar que querés reservar.');
  }
  // The catalog already resolved this affirmative selection. A detector that
  // describes leaving the previous option must not undo the newly chosen ID.
  if (wasSelection && ['cambiar_departamento', 'cambiar_propiedad'].includes(response.intencion)) {
    state.stage = 'unit'; state.awaitingCommercialDecision = true;
    return wait(state, selectedMessage(state, true));
  }
  if (response.intencion === 'cambiar_propiedad' && response.reiniciar_propiedad === 1) {
    clearSelection(state); state.stage = 'properties'; return wait(state, listing(state, false));
  }
  if (response.intencion === 'cambiar_departamento' && response.reiniciar_departamento === 1) {
    clearSelection(state, false); state.stage = 'units'; return wait(state, listing(state, true));
  }
  if (!wasSelection && response.intencion === 'proceder_reserva' && decision(state.lastRequest?.request.user_message || '', state)) return commercial(state);
  state.stage = 'unit'; state.awaitingCommercialDecision = true;
  const body = response.intencion === 'proceder_reserva' ? `Elegiste ${state.units.find(item => item.id === state.unitId)?.nombre || 'esta unidad'}. Todavía no se creó una reserva.` : factualReply(state, reply);
  return wait(state, body);
}

/** No I/O. The caller executes call_* requests and records commercial handoffs. */
export function runNewReservation(action, { state: raw = {}, response, message = '', previous = '', context = {}, interaction } = {}) {
  const state = stateValue(raw, context);
  if (action === 'error') return failed(state);
  if (action === 'result') return result(state, response);
  if (action === 'resume' || action === 'enter' && state.pending) {
    if (state.pending && state.lastRequest?.pending === state.pending) return { state, route: `call_${state.pending}`, request: structuredClone(state.lastRequest.request), message: '' };
    if (state.stage === 'commercial') return commercial(state);
    return wait(state);
  }
  if (action === 'enter' && state.returningToSearch) { state.returningToSearch = false; return wait(state); }
  if (!['enter', 'input'].includes(action)) return wait(state, 'No pude interpretar ese paso de la búsqueda. /volver · /inicio · /salir');
  if (action === 'enter' && state.stage === 'ended') {
    clearSelection(state); state.properties = []; state.confirmed = false; state.stage = 'search';
    state.message = ''; state.lastRequest = null;
  }
  const input = text(message);
  const navigation = control(state, input);
  if (navigation) return navigation;
  if (state.stage === 'ended') return wait(state);
  state.returningToSearch = false;
  if (!input) return wait(state);
  if (state.stage === 'commercial') return commercial(state);
  const previousView=state.mediaView;state.mediaView=null;
  const media=mediaInput(state,input,interaction,previousView);
  if(media)return media;
  if (state.stage === 'search') return call(state, 'search', input);
  if (['properties', 'units'].includes(state.stage)) {
    const list = reservationPageOptions(state,state.stage==='units'?'unit':'property');
    if (choose(input, list) || /^\d+$/u.test(input)) return continueInput(state, input);
  }
  return beginProbe(state, input);
}
