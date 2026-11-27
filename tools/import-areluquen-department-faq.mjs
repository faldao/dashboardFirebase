// Copy reviewed manual answers into the existing eight department FAQ arrays.
// Only FAQ and an opaque private-document reference are written; masked CAS commit.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { validateInput, MANUALS, PROJECT, PREFIX } from './import-areluquen-manual-knowledge.mjs';
import { encodeValue, decodeValue } from './import-airbnb-property-knowledge.mjs';
import { publicText } from '../../dashboard-hosts/lib/integrations/guest-assistance-public.js';

export const POLICY = 'areluquen-department-faq-v1';
const FIELDS = ['nombre', 'faq', 'manual_document_id'];
const WRITTEN_FIELDS = ['faq', 'manual_document_id'];
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const stable = value => JSON.stringify(value, (_key, item) => object(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const same = (a, b) => stable(a) === stable(b);
const digest = value => createHash('sha256').update(value).digest('hex');
const hash = value => digest(stable(value));
const normalized = value => value.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
const fail = message => { throw new Error(message); };

// Reviewed: existing answers in houses 1 and 8 contain all these instructions,
// with additional valid detail. Keep those answers rather than duplicate them.
const REVIEWED_EXISTING = {
  manual_blackout_ventana: ['7638f93736c8200654e1adaad19099607e3fe27d001ff27a3c8fa58132fd0ba4', '451165ea0cc85b9577c15871574cf5764e7187d57b6a682ef5410c64adc8b4b9'],
  manual_calefaccion_master_ajuste: ['f521afe7a00f7585d2d1e7a75571c9e768c057a47aefa2ae8b3733247eed2a43', '0060194fc3119adb03eb3c2651f3870a264bd3b04a2f8b269bd8761b1375b2a7'],
};

export function validatePath(value) {
  const unit = /^propiedades\/105\/departamentos\/(\d+)$/u.exec(value || '')?.[1];
  const manual = MANUALS.find(item => item.unit_id === unit);
  if (!manual) fail('Documento fuera de las ocho casas confirmadas.');
  return manual;
}

function safeFaq(value) {
  if (!Array.isArray(value) || value.length > 100) fail('FAQ debe ser una lista de hasta cien preguntas.');
  const seen = new Set();
  for (const item of value) {
    if (!object(item) || Object.keys(item).some(key => !['question', 'answer'].includes(key))) fail('Formato FAQ no canónico; revisar antes de importar.');
    for (const [key, maximum] of [['question', 300], ['answer', 1000]]) {
      if (typeof item[key] !== 'string' || !item[key].trim() || item[key].length > maximum || normalized(publicText(item[key], maximum) || '') !== normalized(item[key])) fail('FAQ contiene un texto no público o demasiado extenso.');
    }
    if (seen.has(normalized(item.question))) fail('Hay preguntas previas duplicadas; revisar antes de importar.');
    seen.add(normalized(item.question));
  }
}

export function mergeFaq(before, manual) {
  safeFaq(before);
  const merged = structuredClone(before), reused = [];
  for (const item of manual.questions) {
    const existing = merged.find(entry => normalized(entry.question) === normalized(item.question));
    if (!existing) merged.push({ question: item.question, answer: item.answer });
    else {
      const reviewed = REVIEWED_EXISTING[item.topic];
      const approved = ['264062', '266014'].includes(manual.unit_id) && reviewed && digest(existing.answer) === reviewed[0] && digest(item.answer) === reviewed[1];
      if (normalized(existing.answer) !== normalized(item.answer) && !approved) fail(`Respuesta previa diferente para ${manual.unit_id}: ${item.question}`);
      reused.push(item.topic);
    }
  }
  safeFaq(merged);
  return { faq: merged, added: merged.length - before.length, reused };
}

export function buildEntry(manual, before, document) {
  const relative = `propiedades/105/departamentos/${manual.unit_id}`;
  const expected = validatePath(relative);
  if (!before || before.name !== PREFIX + relative || !Number.isFinite(Date.parse(before.updateTime)) || !object(before.fields) || Object.keys(before.fields).some(key => !FIELDS.includes(key))) fail('Lectura previa fuera de alcance.');
  if (typeof before.fields.nombre !== 'string' || !new RegExp(`\\bcasa\\s*${expected.house}\\b`, 'iu').test(before.fields.nombre)) fail('El nombre no corresponde a la casa confirmada.');
  const reference = `105_${manual.unit_id}`;
  if (before.fields.manual_document_id != null && before.fields.manual_document_id !== reference) fail('El departamento ya referencia otro instructivo.');
  if (!object(document) || document.name !== PREFIX + 'guest_manual_documents/' + reference || document.fields?.kind !== 'guest_manual' || document.fields.property_id !== '105' || document.fields.unit_id !== manual.unit_id || document.fields.manual_id !== manual.manual_id || document.fields.url !== manual.url) fail('No existe el instructivo privado de esta casa.');
  const merged = mergeFaq(before.fields.faq ?? [], manual);
  return { path: relative, house: expected.house, before, after: { faq: merged.faq, manual_document_id: reference }, added: merged.added, reused: merged.reused, source: { document_id: reference, title: manual.title, url: manual.url, questions: manual.questions.map(({ topic, question, slides }) => ({ topic, question, slides })) } };
}

function validatePlan(plan) {
  const input = validateInput(plan.input);
  if (plan.policy !== POLICY || plan.project !== PROJECT || input.manuals.length !== 8 || !Array.isArray(plan.entries) || plan.entries.length !== 8 || !Array.isArray(plan.documents) || plan.documents.length !== 8) fail('Plan de importación fuera de alcance.');
  for (let i = 0; i < 8; i++) if (!same(buildEntry(input.manuals[i], plan.entries[i].before, plan.documents[i]), plan.entries[i])) fail('El plan cambió después de prepararse.');
  return input;
}

export function commitWrites(entries) {
  return entries.map(entry => {
    validatePath(entry.path); safeFaq(entry.after.faq);
    if (entry.after.manual_document_id !== '105_' + validatePath(entry.path).unit_id) fail('Referencia de instructivo ajena al departamento.');
    return { update: { name: PREFIX + entry.path, fields: Object.fromEntries(WRITTEN_FIELDS.map(key => [key, encodeValue(entry.after[key])])) }, updateMask: { fieldPaths: WRITTEN_FIELDS }, currentDocument: { updateTime: entry.before.updateTime } };
  });
}

export function createTransport(accessToken, fetchImpl = fetch) {
  async function request(url, options = {}) {
    const r = await fetchImpl(url, { ...options, headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(25000) });
    if (!r.ok) fail(`Firestore rechazó la operación (HTTP ${r.status}); no se muestran detalles privados.`);
    return r.json();
  }
  const decode = doc => ({ name: doc.name, updateTime: doc.updateTime, fields: Object.fromEntries(Object.entries(doc.fields || {}).map(([key, value]) => [key, decodeValue(value)])) });
  async function read(relative, fields) {
    const url = new URL(`https://firestore.googleapis.com/v1/${PREFIX}${relative}`);
    fields.forEach(field => url.searchParams.append('mask.fieldPaths', field));
    return decode(await request(url.href));
  }
  return {
    read(relative) { validatePath(relative); return read(relative, FIELDS); },
    readManual(unitId) {
      if (!MANUALS.some(item => item.unit_id === unitId)) fail('Casa fuera de alcance.');
      return read(`guest_manual_documents/105_${unitId}`, ['kind', 'property_id', 'unit_id', 'manual_id', 'url']);
    },
    async commit(writes) {
      if (!Array.isArray(writes) || !writes.length || writes.length > 8 || new Set(writes.map(w => w.update?.name)).size !== writes.length) fail('Lote de departamentos inválido.');
      for (const w of writes) {
        const relative = w.update?.name?.slice(PREFIX.length);
        const manual = validatePath(relative);
        if (w.update.name !== PREFIX + relative || !Number.isFinite(Date.parse(w.currentDocument?.updateTime)) || Object.keys(w).some(key => !['update', 'updateMask', 'currentDocument'].includes(key)) || !same(w.updateMask?.fieldPaths, WRITTEN_FIELDS) || !same(Object.keys(w.update.fields).sort(), [...WRITTEN_FIELDS].sort())) fail('Escritura fuera de la máscara revisada.');
        const faq = decodeValue(w.update.fields.faq), reference = decodeValue(w.update.fields.manual_document_id);
        safeFaq(faq);
        if (reference !== `105_${manual.unit_id}`) fail('Referencia ajena a la casa.');
      }
      return request(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents:commit`, { method: 'POST', body: JSON.stringify({ writes }) });
    },
  };
}

export async function applyPlan(plan, transport) {
  validatePlan(plan);
  const current = await Promise.all(plan.entries.map(entry => transport.read(entry.path)));
  const pending = [];
  for (let i = 0; i < plan.entries.length; i++) {
    const entry = plan.entries[i], doc = current[i];
    if (doc.name !== entry.before.name) fail('Lectura ajena al departamento.');
    if (WRITTEN_FIELDS.every(key => same(doc.fields[key], entry.after[key]))) continue;
    if (!same(doc, entry.before)) fail('El departamento cambió después de preparar el lote; no se escribe.');
    pending.push(entry);
  }
  if (pending.length) await transport.commit(commitWrites(pending));
  return { writtenDepartments: pending.length, alreadyApplied: 8 - pending.length, manualQuestions: plan.entries.reduce((n, e) => n + e.source.questions.length, 0), addedQuestions: plan.entries.reduce((n, e) => n + e.added, 0), reusedQuestions: plan.entries.reduce((n, e) => n + e.reused.length, 0) };
}

export async function verifyPlan(plan, transport) {
  validatePlan(plan);
  return Promise.all(plan.entries.map(async entry => {
    const doc = await transport.read(entry.path);
    if (doc.name !== entry.before.name || doc.fields.nombre !== entry.before.fields.nombre || !WRITTEN_FIELDS.every(key => same(doc.fields[key], entry.after[key]))) fail('El departamento guardado no coincide con el plan.');
    return { house: entry.house, unit_id: validatePath(entry.path).unit_id, faqCount: doc.fields.faq.length, added: entry.added, reused: entry.reused.length, verified: true };
  }));
}

async function cli() {
  const [action, inputFile, planFile] = process.argv.slice(2);
  if (!['--prepare', '--apply', '--verify'].includes(action) || !inputFile || action === '--prepare' && !planFile) fail('Usar --prepare contenido.json plan.json | --apply plan.json | --verify plan.json.');
  const { getExistingFirebaseCliAccessToken } = await import('../.integration-staging/firebase-cli-read-token.mjs');
  const { accessToken } = await getExistingFirebaseCliAccessToken();
  const transport = createTransport(accessToken);
  if (action === '--prepare') {
    const input = validateInput(JSON.parse(await fs.readFile(path.resolve(inputFile), 'utf8')));
    if (input.manuals.length !== 8) fail('Se requieren los ocho manuales revisados.');
    const documents = await Promise.all(input.manuals.map(m => transport.readManual(m.unit_id)));
    const entries = await Promise.all(input.manuals.map(async (m, i) => buildEntry(m, await transport.read(`propiedades/105/departamentos/${m.unit_id}`), documents[i])));
    const plan = { policy: POLICY, project: PROJECT, preparedAt: new Date().toISOString(), input, documents, entries };
    validatePlan(plan);
    await fs.writeFile(path.resolve(planFile), JSON.stringify(plan, null, 2), { flag: 'wx' });
    console.log(JSON.stringify({ prepared: true, planHash: hash(plan), entries: entries.map(e => ({ house: e.house, path: e.path, before: e.before.fields.faq?.length || 0, after: e.after.faq.length, added: e.added, reused: e.reused.length })) }));
  } else {
    const plan = JSON.parse(await fs.readFile(path.resolve(inputFile), 'utf8'));
    if (action === '--apply') {
      try {
        const receipt = JSON.parse(await fs.readFile(path.resolve(inputFile) + '.receipt.json', 'utf8'));
        if (receipt.planHash !== hash(plan)) fail('El recibo local corresponde a otro plan; no se escribe.');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const result = action === '--apply' ? await applyPlan(plan, transport) : await verifyPlan(plan, transport);
    if (action === '--apply') {
      const receiptFile = path.resolve(inputFile) + '.receipt.json';
      const receipt = { appliedAt: new Date().toISOString(), planHash: hash(plan), result };
      try { await fs.writeFile(receiptFile, JSON.stringify(receipt, null, 2), { flag: 'wx' }); }
      catch (error) { if (error.code !== 'EEXIST' || JSON.parse(await fs.readFile(receiptFile, 'utf8')).planHash !== receipt.planHash) throw error; }
    }
    console.log(JSON.stringify({ action, result }));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli().catch(error => { console.error(error.message || 'No se pudo completar la carga de departamentos.'); process.exitCode = 1; });
