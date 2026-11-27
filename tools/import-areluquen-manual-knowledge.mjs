// Narrow owner-authorized import. No reads of reservation records or property credentials.
// Public answers and restricted manual references remain separate fields.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { answer, hash, normalize, scopeKey, sensitiveSubject, topic } from '../../dashboard-hosts/lib/integrations/guest-knowledge-model.js';
import { publicText } from '../../dashboard-hosts/lib/integrations/guest-assistance-public.js';
import { encodeValue, decodeValue } from './import-airbnb-property-knowledge.mjs';

export const PROJECT = 'gestion-reservas-viproomer';
export const POLICY = 'areluquen-manual-unit-knowledge-v1';
export const ACTOR = 'import:areluquen-manuals';
export const PREFIX = `projects/${PROJECT}/databases/(default)/documents/`;
export const COLLECTIONS = Object.freeze({ entries: 'guest_knowledge_entries', versions: 'guest_knowledge_versions', events: 'guest_knowledge_events', manuals: 'guest_manual_documents' });
export const MANUALS = Object.freeze([
  { house: 1, unit_id: '264062', manual_id: '1e4INSK3i9OUkoRYwjtfbPcld7fv7ZctBQaWXaaaljZY' },
  { house: 2, unit_id: '264640', manual_id: '1wEefpRrxmDKv2Sp4UkGpBzBeg_B-3H3DIl4wYstq9W4' },
  { house: 3, unit_id: '266010', manual_id: '1jkDdCqzm4-IewV0xlyykInqFO_5JVDtPTyQnKgucfvk' },
  { house: 4, unit_id: '266011', manual_id: '1zA3XFB9hw6FBkxIQJMhj16Tt9Hz-klkKTIMSzLXhS9Y' },
  { house: 5, unit_id: '265411', manual_id: '1fPaMivl42peDjd8XmTx_L1xjCOnHHzULERSEpzxuDhw' },
  { house: 6, unit_id: '266012', manual_id: '1n6AM0D5sKi80HL1B-pz7FH-GbSvDt1V04axHWiSQHqI' },
  { house: 7, unit_id: '266013', manual_id: '1jG-lab3fe_eQcpgje_FP6SX4WigVe9PelEGads9FALk' },
  { house: 8, unit_id: '266014', manual_id: '1DuIJKQuaP26CAaxUYQi1KjepcZAxDE28QYUAMX5jU20' },
]);
const ENTRY_FIELDS = ['id', 'scope', 'property_id', 'unit_id', 'scope_key', 'topic', 'question', 'current_version_id', 'revision', 'updated_at'];
const VERSION_FIELDS = ['id', 'entry_id', 'revision', 'scope', 'property_id', 'unit_id', 'scope_key', 'topic', 'question', 'answer', 'valid_from', 'valid_until', 'source', 'author', 'created_at', 'reverted_from', 'document'];
const EVENT_FIELDS = ['action', 'entry_id', 'version_id', 'author_uid', 'created_at'];
const DOCUMENT_FIELDS = ['kind', 'property_id', 'unit_id', 'manual_id', 'title', 'url', 'slides'];
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const stable = value => JSON.stringify(value, (_key, item) => object(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const same = (left, right) => stable(left) === stable(right);
const fail = message => { throw new Error(message); };
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const selectedManual = unitId => MANUALS.find(manual => manual.unit_id === unitId);
const scopeFor = unitId => ({ scope: 'unit', property_id: '105', unit_id: unitId, scope_key: scopeKey('unit', '105', unitId) });
const entryIdFor = (unitId, chosenTopic) => hash([scopeKey('unit', '105', unitId), chosenTopic]);
function exactFields(value, allowed) { if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('Campos no admitidos en la importación.'); }
function safeText(value, maximum) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) fail('Texto vacío o demasiado extenso.');
  const cleaned = publicText(value, maximum);
  if (!cleaned || normalize(cleaned) !== normalize(value)) fail('El texto contiene datos privados, enlaces o instrucciones no públicas.');
  return cleaned;
}
function publicAnswer(value) {
  const result = answer(value);
  if (normalize(result) !== normalize(value)) fail('La respuesta contiene datos privados o enlaces.');
  return result;
}
function canonicalManualUrl(value, manual) {
  let url; try { url = new URL(value); } catch { fail('URL de manual no válida.'); }
  const base = `https://docs.google.com/presentation/d/${manual.manual_id}`;
  // The input is the supplied shared edit URL or the canonical read-only URL.
  if (url.origin !== 'https://docs.google.com' || url.username || url.password || url.hash ||
      ![`${base}/edit`, `${base}/view`].includes(url.origin + url.pathname) ||
      [...url.searchParams].some(([key, item]) => key !== 'usp' || item !== 'sharing') ||
      url.searchParams.getAll('usp').length > 1) fail('El enlace no pertenece al manual y casa confirmados.');
  return `${base}/view`;
}
export function validateInput(input) {
  exactFields(input, ['project', 'property_id', 'manuals']);
  if (input.project !== PROJECT || input.property_id !== '105' || !Array.isArray(input.manuals) || !input.manuals.length || input.manuals.length > 8) fail('Proyecto, propiedad o cantidad de manuales fuera de alcance.');
  const seen = new Set();
  const manuals = input.manuals.map(raw => {
    exactFields(raw, ['house', 'unit_id', 'manual_id', 'title', 'url', 'observed_at', 'questions']);
    const expected = selectedManual(raw.unit_id);
    if (!expected || raw.house !== expected.house || raw.manual_id !== expected.manual_id || seen.has(raw.unit_id)) fail('Correspondencia manual, casa y unidad no confirmada o repetida.');
    seen.add(raw.unit_id);
    const observedTitle = safeText(raw.title, 150), title = `ARE23 - GUEST BOOK ${expected.house}`;
    if (![normalize(title), normalize(title + ' - Presentaciones de Google')].includes(normalize(observedTitle))) fail('El título observado no corresponde a la casa.');
    if (!validDate(raw.observed_at) || !Array.isArray(raw.questions) || !raw.questions.length || raw.questions.length > 100) fail('Falta fecha de observación o cantidad de preguntas válida.');
    const url = canonicalManualUrl(raw.url, expected), topics = new Set(), questionsSeen = new Set();
    const questions = raw.questions.map(rawQuestion => {
      exactFields(rawQuestion, ['topic', 'question', 'answer', 'slides']);
      const chosenTopic = topic(rawQuestion.topic, true), question = safeText(rawQuestion.question, 1200);
      if (chosenTopic !== rawQuestion.topic || sensitiveSubject(chosenTopic, question) || topics.has(chosenTopic) || questionsSeen.has(normalize(question))) fail('Tema privado, no canónico o pregunta/tema duplicado en la casa.');
      if (!Array.isArray(rawQuestion.slides) || !rawQuestion.slides.length || rawQuestion.slides.length > 30 || rawQuestion.slides.some(number => !Number.isSafeInteger(number) || number < 1 || number > 200)) fail('Faltan diapositivas de respaldo válidas.');
      topics.add(chosenTopic); questionsSeen.add(normalize(question));
      return { topic: chosenTopic, question, answer: publicAnswer(rawQuestion.answer), slides: [...new Set(rawQuestion.slides)].sort((a, b) => a - b) };
    });
    return { ...expected, title, url, observed_at: new Date(raw.observed_at).toISOString(), questions };
  });
  return { project: PROJECT, property_id: '105', manuals };
}
function validateDocument(document, unitId) {
  exactFields(document, DOCUMENT_FIELDS);
  const manual = selectedManual(unitId);
  if (!manual || document.kind !== 'guest_manual' || document.property_id !== '105' || document.unit_id !== unitId || document.manual_id !== manual.manual_id ||
      document.title !== `ARE23 - GUEST BOOK ${manual.house}` || document.url !== `https://docs.google.com/presentation/d/${manual.manual_id}/view` ||
      !Array.isArray(document.slides) || !document.slides.length || document.slides.length > 200 || document.slides.some(n => !Number.isSafeInteger(n) || n < 1 || n > 200)) fail('Documento tipado fuera del manual y unidad revisados.');
}
function validateEntrySnapshot(snapshot, unitId) {
  if (!snapshot || !snapshot.name?.startsWith(PREFIX + COLLECTIONS.entries + '/') || !validDate(snapshot.updateTime)) fail('Entrada previa no válida.');
  exactFields(snapshot.fields, ENTRY_FIELDS);
  const data = snapshot.fields;
  if (!same(Object.fromEntries(Object.keys(scopeFor(unitId)).map(key => [key, data[key]])), scopeFor(unitId)) ||
      data.id !== entryIdFor(unitId, topic(data.topic, true)) || snapshot.name !== PREFIX + COLLECTIONS.entries + '/' + data.id ||
      !Number.isSafeInteger(data.revision) || data.revision < 1 || typeof data.current_version_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/u.test(data.current_version_id)) fail('La entrada previa pertenece a otro alcance o su versión no es válida.');
  safeText(data.question, 1200);
}
function validateVersionSnapshot(snapshot, entry, unitId) {
  if (!snapshot || snapshot.name !== PREFIX + COLLECTIONS.versions + '/' + entry.current_version_id || !validDate(snapshot.updateTime)) fail('Falta la versión previa de una entrada.');
  exactFields(snapshot.fields, VERSION_FIELDS);
  const data = snapshot.fields;
  if (data.id !== entry.current_version_id || data.entry_id !== entry.id || data.revision !== entry.revision || data.topic !== entry.topic ||
      !same(Object.fromEntries(Object.keys(scopeFor(unitId)).map(key => [key, data[key]])), scopeFor(unitId))) fail('La versión previa no corresponde a la entrada y unidad.');
  safeText(data.question, 1200); publicAnswer(data.answer);
  if (data.document != null) validateDocument(data.document, unitId);
  if (data.source) {
    exactFields(data.source, ['type', 'reference']);
    if (!['operator', 'catalog', 'document', 'authorized_host', 'host_validated'].includes(data.source.type)) fail('Fuente previa no reconocida.');
    if (data.source.reference) safeText(data.source.reference, 200);
  }
  if (data.author) { exactFields(data.author, ['uid', 'host_id']); for (const value of Object.values(data.author)) if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/u.test(value)) fail('Autor previo no válido.'); }
}
export function buildHouse(manual, snapshot, preparedAt) {
  if (!validDate(preparedAt) || !object(snapshot) || !Array.isArray(snapshot.entries) || !object(snapshot.versions) || snapshot.entries.length > 100) fail('Inventario de conocimiento no válido o supera cien entradas.');
  const expected = selectedManual(manual.unit_id);
  if (!expected) fail('Casa fuera de alcance.');
  const manualBefore = snapshot.manualDocument || null;
  if (manualBefore) {
    if (manualBefore.name !== PREFIX + COLLECTIONS.manuals + '/105_' + manual.unit_id || !validDate(manualBefore.updateTime)) fail('Registro previo del manual no válido.');
    validateDocument(manualBefore.fields, manual.unit_id);
  }
  for (const entry of snapshot.entries) validateEntrySnapshot(entry, manual.unit_id);
  if (new Set(snapshot.entries.map(entry => entry.fields.id)).size !== snapshot.entries.length) fail('Entrada duplicada en el inventario.');
  const prior = new Map(snapshot.entries.map(entry => [entry.fields.id, entry])), actions = [], conflicts = [];
  const total = new Set([...prior.keys(), ...manual.questions.map(question => entryIdFor(manual.unit_id, question.topic))]).size;
  if (total > 100) fail('La casa excedería el límite de cien entradas de conocimiento.');
  for (const question of manual.questions) {
    const entryId = entryIdFor(manual.unit_id, question.topic), before = prior.get(entryId) || null;
    let previousVersion = null;
    if (before) { previousVersion = snapshot.versions[before.fields.current_version_id]; validateVersionSnapshot(previousVersion, before.fields, manual.unit_id); }
    const document = { kind: 'guest_manual', property_id: '105', unit_id: manual.unit_id, manual_id: manual.manual_id, title: `ARE23 - GUEST BOOK ${manual.house}`, url: manual.url, slides: question.slides };
    validateDocument(document, manual.unit_id);
    const source = { type: 'document', reference: `${document.title}, diapositivas ${question.slides.join(', ')}` };
    safeText(source.reference, 200);
    // Attaching a reviewed document never broadens an operator's prior validity.
    const content = { ...scopeFor(manual.unit_id), topic: question.topic, question: question.question, answer: question.answer,
      valid_from: previousVersion?.fields.valid_from || null, valid_until: previousVersion?.fields.valid_until || null, source, document };
    const previousContent = previousVersion && Object.fromEntries(Object.keys(content).map(key => [key, previousVersion.fields[key]]));
    const changedAnswer = previousVersion && (previousVersion.fields.answer !== content.answer || normalize(previousVersion.fields.question) !== normalize(content.question));
    if (changedAnswer) conflicts.push({ entry_id: entryId, topic: question.topic, reason: 'existing_answer_or_question_differs' });
    const revision = (before?.fields.revision || 0) + 1;
    const versionId = hash([POLICY, entryId, revision, content]), eventId = hash([POLICY, 'published', versionId]);
    const version = { ...content, id: versionId, entry_id: entryId, revision, author: { uid: ACTOR }, created_at: preparedAt };
    const entry = { ...scopeFor(manual.unit_id), id: entryId, topic: question.topic, question: question.question, current_version_id: versionId, revision, updated_at: preparedAt };
    const event = { action: 'published', entry_id: entryId, version_id: versionId, author_uid: ACTOR, created_at: preparedAt };
    actions.push({ entry_id: entryId, before, previousVersion: previousVersion || null, operation: previousVersion && same(previousContent, content) ? 'unchanged' : before ? 'new_version' : 'create', entry, version, event, event_id: eventId });
  }
  const document = { kind: 'guest_manual', property_id: '105', unit_id: manual.unit_id, manual_id: manual.manual_id, title: `ARE23 - GUEST BOOK ${manual.house}`, url: manual.url, slides: [...new Set([...(manualBefore?.fields.slides || []), ...manual.questions.flatMap(question => question.slides)])].sort((a, b) => a - b) };
  // Registry covers the whole manual rather than one question; up to 200 pages.
  validateDocument(document, manual.unit_id);
  return { house: manual.house, unit_id: manual.unit_id, snapshot: structuredClone(snapshot), totalEntriesAfter: total, actions, conflicts,
    manualDocument: { before: manualBefore, after: document, changed: !manualBefore || !same(manualBefore.fields, document) } };
}
function assertPlan(plan) {
  if (plan?.policy !== POLICY || plan.project !== PROJECT || !validDate(plan.preparedAt) || !Array.isArray(plan.houses)) fail('Plan de importación no válido.');
  const input = validateInput(plan.input);
  if (!same(input, plan.input) || input.manuals.length !== plan.houses.length) fail('El plan no corresponde al contenido revisado.');
  for (let index = 0; index < input.manuals.length; index++) {
    const rebuilt = buildHouse(input.manuals[index], plan.houses[index].snapshot, plan.preparedAt);
    if (!same(rebuilt, plan.houses[index]) || rebuilt.conflicts.length) fail('El plan cambió o contiene conflictos que requieren revisión.');
  }
}
function encodeFields(fields) { return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encodeValue(value)])); }
function createWrite(collection, id, fields) { return { update: { name: PREFIX + collection + '/' + id, fields: encodeFields(fields) }, currentDocument: { exists: false } }; }
export function writesForHouse(house) {
  if (house.conflicts.length) fail('La casa contiene conflictos que requieren revisión.');
  const writes = house.actions.filter(action => action.operation !== 'unchanged').flatMap(action => [
    { update: { name: PREFIX + COLLECTIONS.entries + '/' + action.entry_id, fields: encodeFields(action.entry) }, updateMask: { fieldPaths: Object.keys(action.entry) }, currentDocument: action.before ? { updateTime: action.before.updateTime } : { exists: false } },
    createWrite(COLLECTIONS.versions, action.version.id, action.version), createWrite(COLLECTIONS.events, action.event_id, action.event),
  ]);
  if (house.manualDocument.changed) writes.push({ update: { name: PREFIX + COLLECTIONS.manuals + '/105_' + house.unit_id, fields: encodeFields(house.manualDocument.after) },
    updateMask: { fieldPaths: DOCUMENT_FIELDS }, currentDocument: house.manualDocument.before ? { updateTime: house.manualDocument.before.updateTime } : { exists: false } });
  return writes;
}
function pathKind(documentPath) {
  if (documentPath === 'propiedades/105' || /^propiedades\/105\/departamentos\/\d+$/u.test(documentPath) && selectedManual(documentPath.split('/').at(-1))) return { kind: 'catalog', fields: ['nombre'] };
  if (/^guest_manual_documents\/105_\d+$/u.test(documentPath) && selectedManual(documentPath.split('_').at(-1))) return { kind: 'manuals', fields: DOCUMENT_FIELDS };
  for (const [kind, collection] of Object.entries(COLLECTIONS).filter(([kind]) => kind !== 'manuals')) if (new RegExp(`^${collection}/[A-Za-z0-9_.:-]{1,128}$`, 'u').test(documentPath)) return { kind, fields: kind === 'entries' ? ENTRY_FIELDS : kind === 'versions' ? VERSION_FIELDS : EVENT_FIELDS };
  fail('Ruta de lectura fuera del conocimiento y casas autorizadas.');
}
function decodeDoc(doc) { return { name: doc.name, updateTime: doc.updateTime, fields: Object.fromEntries(Object.entries(doc.fields || {}).map(([key, value]) => [key, decodeValue(value)])) }; }
export function createManualTransport(accessToken, fetchImpl = fetch) {
  const base = `https://firestore.googleapis.com/v1/${PREFIX.slice(0, -1)}`;
  const committedTransactions = new Set();
  async function request(url, options = {}, allowMissing = false) {
    const response = await fetchImpl(url, { ...options, headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(25000) });
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) fail(`Firestore rechazó la operación acotada (HTTP ${response.status}).`);
    return response.json();
  }
  const transport = {
    async read(documentPath, transaction) {
      const { fields } = pathKind(documentPath), url = new URL(`${base}/${documentPath}`);
      fields.forEach(field => url.searchParams.append('mask.fieldPaths', field));
      if (transaction) url.searchParams.set('transaction', transaction);
      const data = await request(url.href, {}, true); return data ? decodeDoc(data) : null;
    },
    async entries(unitId, transaction) {
      if (!selectedManual(unitId)) fail('Unidad de consulta fuera de alcance.');
      const rows = await request(base + ':runQuery', { method: 'POST', body: JSON.stringify({ structuredQuery: { select: { fields: ENTRY_FIELDS.map(fieldPath => ({ fieldPath })) }, from: [{ collectionId: COLLECTIONS.entries }], where: { fieldFilter: { field: { fieldPath: 'scope_key' }, op: 'EQUAL', value: encodeValue(scopeKey('unit', '105', unitId)) } }, limit: 101 }, ...(transaction ? { transaction } : {}) }) });
      if (!Array.isArray(rows)) fail('Respuesta de inventario no válida.');
      return rows.filter(row => row.document).map(row => decodeDoc(row.document));
    },
    async commit(writes, transaction) {
      if (!Array.isArray(writes) || !writes.length || writes.length > 301) fail('Commit vacío o fuera del límite por casa.');
      if (new Set(writes.map(write => write.update?.name)).size !== writes.length) fail('Un commit no puede repetir documentos.');
      let unitId;
      const writtenEntries = new Map(), writtenVersions = new Map(), writtenEvents = [];
      for (const write of writes) {
        if (!write.update?.name?.startsWith(PREFIX) || !write.currentDocument || Object.keys(write.currentDocument).length !== 1 || Object.keys(write).some(key => !['update', 'updateMask', 'currentDocument'].includes(key))) fail('Escritura sin precondición o fuera de alcance.');
        const relative = write.update.name.slice(PREFIX.length), { kind } = pathKind(relative), data = Object.fromEntries(Object.entries(write.update.fields || {}).map(([key, value]) => [key, decodeValue(value)]));
        if (kind === 'catalog') fail('El importador no modifica propiedades ni reservas.');
        if (kind !== 'events') {
          if (!selectedManual(data.unit_id) || data.property_id !== '105' || kind !== 'manuals' && (data.scope !== 'unit' || data.scope_key !== scopeKey('unit', '105', data.unit_id))) fail('Escritura fuera de las casas revisadas.');
          if (unitId && unitId !== data.unit_id) fail('Cada commit debe corresponder a una única casa.');
          unitId = data.unit_id;
          if (kind === 'manuals') {
            validateDocument(data, data.unit_id);
            if (relative !== COLLECTIONS.manuals + '/105_' + data.unit_id) fail('Registro de manual fuera de su unidad.');
          } else {
            if (data.topic !== topic(data.topic, true) || sensitiveSubject(data.topic, data.question) || !Number.isSafeInteger(data.revision) || data.revision < 1) fail('Tema o revisión no válidos.');
            safeText(data.question, 1200);
            if (kind === 'versions') {
              exactFields(data, VERSION_FIELDS); publicAnswer(data.answer); validateDocument(data.document, data.unit_id);
              if (data.entry_id !== entryIdFor(data.unit_id, data.topic) || relative !== COLLECTIONS.versions + '/' + data.id || !same(data.author, { uid: ACTOR }) || !validDate(data.created_at)) fail('Versión fuera de la entrada revisada.');
              writtenVersions.set(data.id, data);
            } else {
              exactFields(data, ENTRY_FIELDS);
              if (data.id !== entryIdFor(data.unit_id, data.topic) || relative !== COLLECTIONS.entries + '/' + data.id || !validDate(data.updated_at)) fail('Entrada fuera del tema revisado.');
              writtenEntries.set(data.id, data);
            }
          }
        } else {
          exactFields(data, EVENT_FIELDS);
          if (data.action !== 'published' || data.author_uid !== ACTOR || !validDate(data.created_at) || relative !== COLLECTIONS.events + '/' + hash([POLICY, 'published', data.version_id])) fail('Evento fuera de la importación.');
          writtenEvents.push(data);
        }
        if (!['entries', 'manuals'].includes(kind) && (write.currentDocument.exists !== false || write.updateMask)) fail('El historial y eventos son inmutables.');
        if (['entries', 'manuals'].includes(kind) && (!Array.isArray(write.updateMask?.fieldPaths) || !same([...write.updateMask.fieldPaths].sort(), Object.keys(data).sort()) || !(write.currentDocument.exists === false || validDate(write.currentDocument.updateTime)))) fail('Entrada sin máscara y CAS.');
      }
      if (writtenEntries.size !== writtenVersions.size || writtenEvents.length !== writtenVersions.size) fail('Cada pregunta debe guardar entrada, versión e historial juntos.');
      for (const version of writtenVersions.values()) {
        const entry = writtenEntries.get(version.entry_id);
        if (!entry || entry.current_version_id !== version.id || entry.revision !== version.revision || entry.question !== version.question || !writtenEvents.some(event => event.entry_id === entry.id && event.version_id === version.id)) fail('El versionado de la casa no es consistente.');
      }
      const result = await request(base + ':commit', { method: 'POST', body: JSON.stringify({ writes, ...(transaction ? { transaction } : {}) }) });
      if (transaction) committedTransactions.add(transaction);
      return result;
    },
    async transaction(run) {
      const begun = await request(base + ':beginTransaction', { method: 'POST', body: JSON.stringify({ options: { readWrite: {} } }) });
      if (typeof begun.transaction !== 'string' || !begun.transaction) fail('No se pudo iniciar la transacción de la casa.');
      try { return await run(begun.transaction); }
      finally {
        if (committedTransactions.has(begun.transaction)) committedTransactions.delete(begun.transaction);
        else await request(base + ':rollback', { method: 'POST', body: JSON.stringify({ transaction: begun.transaction }) }).catch(() => {});
      }
    },
  };
  return transport;
}
async function catalogCheck(transport, manual, transaction) {
  const [property, unit] = await Promise.all([transport.read('propiedades/105', transaction), transport.read(`propiedades/105/departamentos/${manual.unit_id}`, transaction)]);
  if (!property || !unit || !normalize(property.fields.nombre).includes('arelauquen') || !new RegExp(`\\b(?:casa|house)\\s*${manual.house}\\b`, 'u').test(normalize(unit.fields.nombre))) fail('No se confirmó la propiedad o la casa existente en Hosts.');
}
async function snapshotFor(transport, manual, transaction) {
  await catalogCheck(transport, manual, transaction);
  const entries = await transport.entries(manual.unit_id, transaction);
  if (entries.length > 100) fail('La casa ya supera cien entradas de conocimiento.');
  const chosen = new Set(manual.questions.map(question => entryIdFor(manual.unit_id, question.topic)));
  const versions = Object.fromEntries(await Promise.all(entries.filter(entry => chosen.has(entry.fields.id)).map(async entry => [entry.fields.current_version_id, await transport.read(COLLECTIONS.versions + '/' + entry.fields.current_version_id, transaction)])));
  const manualDocument = await transport.read(COLLECTIONS.manuals + '/105_' + manual.unit_id, transaction);
  return { entries, versions, manualDocument };
}
export async function preparePlan(raw, transport, preparedAt = new Date().toISOString()) {
  const input = validateInput(raw);
  const houses = [];
  for (const manual of input.manuals) houses.push(buildHouse(manual, await snapshotFor(transport, manual), preparedAt));
  return { policy: POLICY, project: PROJECT, preparedAt, input, houses };
}
async function appliedState(house, transport, transaction) {
  const entries = await transport.entries(house.unit_id, transaction);
  if (entries.length > 100) fail('La casa supera el límite de entradas.');
  const currentById = new Map(entries.map(entry => [entry.fields.id, entry]));
  let applied = 0;
  for (const action of house.actions) {
    const current = currentById.get(action.entry_id);
    if (action.operation === 'unchanged') {
      if (!current || !same(current, action.before)) fail('Una entrada sin cambios recibió una versión concurrente.');
      const version = await transport.read(COLLECTIONS.versions + '/' + action.before.fields.current_version_id, transaction);
      if (!version || !same(version, action.previousVersion)) fail('La versión previa cambió después de preparar.');
      continue;
    }
    if (current && same(current.fields, action.entry)) {
      const [version, event] = await Promise.all([transport.read(COLLECTIONS.versions + '/' + action.version.id, transaction), transport.read(COLLECTIONS.events + '/' + action.event_id, transaction)]);
      if (!version || !event || !same(version.fields, action.version) || !same(event.fields, action.event)) fail('La entrada existe pero su historial o evento no coincide.');
      applied++;
    } else {
      if (action.before ? !current || !same(current, action.before) : Boolean(current)) fail('Una entrada cambió después de preparar el lote. No se sobrescribe.');
      if (action.before) {
        const version = await transport.read(COLLECTIONS.versions + '/' + action.before.fields.current_version_id, transaction);
        if (!version || !same(version, action.previousVersion)) fail('La versión previa cambió después de preparar.');
      }
    }
  }
  const idsAfter = new Set([...currentById.keys(), ...house.actions.map(action => action.entry_id)]);
  if (idsAfter.size > 100) fail('La casa excedería cien entradas tras los cambios concurrentes.');
  const manualCurrent = await transport.read(COLLECTIONS.manuals + '/105_' + house.unit_id, transaction);
  const manualApplied = house.manualDocument.changed && manualCurrent && same(manualCurrent.fields, house.manualDocument.after) ? 1 : 0;
  if (!manualApplied && (house.manualDocument.before ? !manualCurrent || !same(manualCurrent, house.manualDocument.before) : Boolean(manualCurrent))) fail('El registro del manual cambió después de preparar.');
  const expectedNew = house.actions.filter(action => action.operation !== 'unchanged').length;
  const expectedTotal = expectedNew + Number(house.manualDocument.changed), actualTotal = applied + Number(manualApplied);
  if (actualTotal && actualTotal !== expectedTotal) fail('Se encontró una casa aplicada parcialmente; revisar antes de continuar.');
  return actualTotal === expectedTotal;
}
export async function applyPlan(plan, transport, onHouse = async () => {}) {
  assertPlan(plan);
  // Preflight all houses before making the first write. Each commit then rechecks
  // its scoped query and exact versions inside a read/write transaction.
  for (let index = 0; index < plan.houses.length; index++) { await catalogCheck(transport, plan.input.manuals[index]); await appliedState(plan.houses[index], transport); }
  const results = [];
  for (let index = 0; index < plan.houses.length; index++) {
    const house = plan.houses[index], manual = plan.input.manuals[index];
    const result = await transport.transaction(async transaction => {
      await catalogCheck(transport, manual, transaction);
      const alreadyApplied = await appliedState(house, transport, transaction);
      const writes = alreadyApplied ? [] : writesForHouse(house);
      if (writes.length) await transport.commit(writes, transaction);
      return { house: house.house, unit_id: house.unit_id, writtenQuestions: writes.length ? house.actions.filter(action => action.operation !== 'unchanged').length : 0, writtenDocuments: writes.length, alreadyApplied };
    });
    results.push(result); await onHouse(result, results);
  }
  return results;
}
export async function verifyPlan(plan, transport) {
  assertPlan(plan);
  const results = [];
  for (let index = 0; index < plan.houses.length; index++) {
    const house = plan.houses[index];
    await catalogCheck(transport, plan.input.manuals[index]);
    if (!await appliedState(house, transport)) fail('Hay preguntas que todavía no se aplicaron.');
    results.push({ house: house.house, unit_id: house.unit_id, questions: house.actions.length, verified: true });
  }
  return results;
}
async function cli() {
  const [action, inputFile, outputFile] = process.argv.slice(2);
  if (!['--prepare', '--apply', '--verify'].includes(action) || !inputFile || action === '--prepare' && !outputFile) fail('Usar --prepare contenido.json plan.json | --apply plan.json | --verify plan.json.');
  const { getExistingFirebaseCliAccessToken } = await import('../.integration-staging/firebase-cli-read-token.mjs');
  const { accessToken } = await getExistingFirebaseCliAccessToken();
  const transport = createManualTransport(accessToken);
  if (action === '--prepare') {
    const plan = await preparePlan(JSON.parse(await fs.readFile(path.resolve(inputFile), 'utf8')), transport);
    await fs.writeFile(path.resolve(outputFile), JSON.stringify(plan, null, 2), { flag: 'wx' });
    const conflicts = plan.houses.flatMap(house => house.conflicts);
    console.log(JSON.stringify({ prepared: true, plan: path.resolve(outputFile), planHash: hash(stable(plan)), houses: plan.houses.map(house => ({ house: house.house, questions: house.actions.length, writes: house.actions.filter(action => action.operation !== 'unchanged').length, conflicts: house.conflicts })) }));
    if (conflicts.length) process.exitCode = 2;
  } else {
    const plan = JSON.parse(await fs.readFile(path.resolve(inputFile), 'utf8'));
    if (action === '--verify') { console.log(JSON.stringify({ verified: await verifyPlan(plan, transport) })); return; }
    const receiptFile = path.resolve(inputFile) + '.receipt.json', planHash = hash(stable(plan));
    try { const receipt = JSON.parse(await fs.readFile(receiptFile, 'utf8')); if (receipt.planHash !== planHash) fail('El recibo corresponde a otro plan.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const result = await applyPlan(plan, transport, async (_house, completed) => {
      await fs.writeFile(receiptFile, JSON.stringify({ planHash, appliedAt: new Date().toISOString(), completed, sources: plan.input.manuals.map(({ house, unit_id, manual_id, title, url, observed_at }) => ({ house, unit_id, manual_id, title, url, observed_at })) }, null, 2));
    });
    console.log(JSON.stringify({ applied: true, result }));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli().catch(error => { console.error(error.message || 'No se pudo completar la importación acotada.'); process.exitCode = 1; });
