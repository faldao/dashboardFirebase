// Shared, lossless adapter for the historical feature shapes stored in the catalogue.
// Guest-facing callers must apply their public-field filter before reading these rows.
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const clone = value => structuredClone(value);
const nameKeys = ['nombre', 'name', 'amenity', 'caracteristica', 'característica', 'label', 'titulo', 'title'];
const descriptionKeys = ['descripcion', 'descripción', 'description', 'valor', 'value', 'detalle', 'details', 'contenido', 'content', 'disponible', 'available'];
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const normalize = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase().replace(/\s+/gu, ' ');
const label = value => String(value).replace(/[_-]+/gu, ' ');
export const amenityDescription = value => value == null ? '' : typeof value === 'boolean' ? value ? 'Sí' : 'No' : String(value);

function pair(value) {
  if (!object(value)) return null;
  const nameKey = nameKeys.find(key => own(value, key) && typeof value[key] === 'string' && value[key].trim());
  const descriptionKey = descriptionKeys.find(key => own(value, key) && (value[key] == null || typeof value[key] !== 'object'));
  return nameKey ? { nameKey, descriptionKey: descriptionKey || 'descripcion', hasDescription: Boolean(descriptionKey) } : null;
}

export function createAmenitiesDraft(value = {}) {
  const original = value == null ? {} : clone(value);
  const rows = [];
  function walk(current, path = [], context = [], arrayItem = false) {
    const recognized = pair(current);
    if (recognized) {
      const description = recognized.hasDescription ? current[recognized.descriptionKey] : '';
      rows.push({ id: `feature:${JSON.stringify(path)}`, kind: 'pair', path, context, ...recognized, name: current[recognized.nameKey], description: amenityDescription(description), originalName: current[recognized.nameKey], originalDescription: amenityDescription(description), originalValue: clone(description) });
      return;
    }
    if (Array.isArray(current)) {
      current.forEach((item, index) => walk(item, [...path, index], context, true));
      return;
    }
    if (object(current)) {
      Object.entries(current).forEach(([key, item]) => {
        if (item && typeof item === 'object') walk(item, [...path, key], [...context, label(key)]);
        else rows.push({ id: `feature:${JSON.stringify([...path, key])}`, kind: 'property', path: [...path, key], context, name: label(key), originalName: label(key), description: amenityDescription(item), originalDescription: amenityDescription(item), originalValue: clone(item), originalKey: key });
      });
      return;
    }
    const name = typeof current === 'string' && arrayItem ? current : `Característica${typeof path.at(-1) === 'number' ? ` ${path.at(-1) + 1}` : ''}`;
    const description = typeof current === 'string' && arrayItem ? '' : amenityDescription(current);
    rows.push({ id: `feature:${JSON.stringify(path)}`, kind: arrayItem ? 'item' : 'scalar', path, context, name, originalName: name, description, originalDescription: description, originalValue: clone(current) });
  }
  walk(original);
  return { format: Array.isArray(original) ? 'array' : object(original) ? 'object' : 'scalar', singlePair: Boolean(pair(original)), original, originalRows: clone(rows), rows };
}

function typedValue(row) {
  const text = String(row.description ?? '');
  if (text === row.originalDescription) return clone(row.originalValue);
  if (typeof row.originalValue === 'boolean') {
    const normalized = normalize(text);
    if (['si', 'sí', 'true', 'disponible', 'incluido'].includes(normalized)) return true;
    if (['no', 'false', 'no disponible', 'no incluido'].includes(normalized)) return false;
  }
  if (typeof row.originalValue === 'number' && text.trim() && Number.isFinite(Number(text.replace(',', '.')))) return Number(text.replace(',', '.'));
  return text;
}

export function amenitiesDraftErrors(draft) {
  if (!draft || !Array.isArray(draft.rows)) return { form: 'No se pudieron leer las características.' };
  const errors = {}, names = new Map();
  if (draft.rows.length > 300) errors.form = 'Se admiten hasta 300 características por ficha.';
  for (const row of draft.rows) {
    const name = String(row.name || '').trim(), description = String(row.description ?? '');
    if (!name) errors[row.id] = 'Indicá el nombre de la característica.';
    else if (name.length > 150 || /[\x00-\x1f]/u.test(name)) errors[row.id] = 'El nombre debe tener hasta 150 caracteres.';
    else if (description.length > 6000) errors[row.id] = 'La descripción debe tener hasta 6.000 caracteres.';
    else if ((row.kind === 'new' || name !== row.originalName) && reserved.has(name)) errors[row.id] = 'Usá otro nombre para esta característica.';
    const parent = row.kind === 'property' || typeof row.path?.at(-1) === 'number' ? JSON.stringify(row.path.slice(0, -1)) : row.kind === 'new' || draft.singlePair && row.kind === 'pair' ? '[]' : `row:${row.id}`;
    const key = `${parent}:${normalize(name)}`;
    const previous = names.get(key);
    if (previous && (row.kind === 'new' || previous.kind === 'new' || row.name !== row.originalName || previous.name !== previous.originalName)) { errors[row.id] = 'Ya hay una característica con ese nombre.'; errors[previous.id] = errors[row.id]; }
    else if (!previous) names.set(key, row);
  }
  return errors;
}

function getAt(value, path) { return path.reduce((current, key) => current?.[key], value); }
function assign(value, key, item) { Object.defineProperty(value, key, { value: item, enumerable: true, configurable: true, writable: true }); }
const REMOVED = Symbol('removed-feature');
function compact(value) {
  if (Array.isArray(value)) return value.filter(item => item !== REMOVED).map(compact);
  if (object(value)) { for (const key of Object.keys(value)) assign(value, key, compact(value[key])); }
  return value;
}

export function serializeAmenities(draft) {
  const errors = amenitiesDraftErrors(draft);
  if (Object.keys(errors).length) throw new Error(Object.values(errors)[0]);
  const originalRows = draft.originalRows || [], same = draft.rows.length === originalRows.length && draft.rows.every((row, index) => row.id === originalRows[index].id && row.name === originalRows[index].name && row.description === originalRows[index].description);
  if (same) return clone(draft.original);
  let result = clone(draft.original);
  const kept = new Set(draft.rows.map(row => row.id));
  for (const row of originalRows) if (!kept.has(row.id)) {
    if (!row.path.length) result = draft.format === 'array' ? [] : {};
    else { const parent = getAt(result, row.path.slice(0, -1)); if (Array.isArray(parent)) parent[row.path.at(-1)] = REMOVED; else if (parent) delete parent[row.path.at(-1)]; }
  }
  const renames = draft.rows.filter(row => row.kind === 'property' && row.name !== row.originalName);
  for (const row of renames) { const parent = getAt(result, row.path.slice(0, -1)); if (parent) delete parent[row.originalKey]; }
  for (const row of draft.rows.filter(row => row.kind !== 'new')) {
    const parent = row.path.length ? getAt(result, row.path.slice(0, -1)) : null, key = row.path.at(-1);
    if (row.kind === 'property') {
      const newKey = row.name === row.originalName ? row.originalKey : row.name.trim();
      if (newKey !== row.originalKey && own(parent, newKey)) throw new Error(`Ya existe una característica llamada «${newKey}».`);
      assign(parent, newKey, typedValue(row));
    } else if (row.kind === 'pair') {
      const current = row.path.length ? getAt(result, row.path) : result;
      assign(current, row.nameKey, row.name === row.originalName ? current[row.nameKey] : row.name.trim());
      if (row.hasDescription || row.description !== row.originalDescription) assign(current, row.descriptionKey, typedValue(row));
    } else {
      const updated = row.name === row.originalName ? typeof row.originalValue === 'string' && row.kind === 'item' ? row.description ? { nombre: row.name, descripcion: row.description } : row.name : typedValue(row) : row.description ? { nombre: row.name.trim(), descripcion: typedValue(row) } : row.name.trim();
      if (!row.path.length) result = updated; else if (parent) parent[key] = updated;
    }
  }
  result = compact(result);
  const added = draft.rows.filter(row => row.kind === 'new');
  if (added.length && (draft.singlePair || !Array.isArray(result) && !object(result))) result = draft.rows.some(row => row.kind !== 'new') ? [result] : [];
  for (const row of added) {
    const name = row.name.trim(), description = String(row.description ?? '');
    if (Array.isArray(result)) result.push({ nombre: name, descripcion: description });
    else { if (own(result, name)) throw new Error(`Ya existe una característica llamada «${name}».`); assign(result, name, description); }
  }
  return result;
}

export function listAmenities(value) {
  return createAmenitiesDraft(value).rows.map(row => ({ name: [...row.context, row.name].filter(Boolean).join(' · '), description: row.description, value: clone(row.originalValue), path: [...row.path] }));
}

export function knowledgeFaqUrl({ propertyId, departmentId } = {}) {
  const params = new URLSearchParams({ scope: departmentId ? 'unit' : 'property', property_id: String(propertyId || '') });
  if (departmentId) params.set('unit_id', String(departmentId));
  return `/conocimiento?${params}`;
}

export function catalogFormPayload(form) {
  const { id, amenitiesDraft, faq, caracteristicas, ...data } = form;
  return { ...data, caracteristicas: serializeAmenities(amenitiesDraft) };
}
