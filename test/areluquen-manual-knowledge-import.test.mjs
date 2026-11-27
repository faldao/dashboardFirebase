import test from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT, POLICY, PREFIX, MANUALS, COLLECTIONS, ACTOR, validateInput, preparePlan, buildHouse, writesForHouse, applyPlan, verifyPlan, createManualTransport } from '../tools/import-areluquen-manual-knowledge.mjs';
import { hash, scopeKey } from '../../dashboard-hosts/lib/integrations/guest-knowledge-model.js';
import { decodeValue, encodeValue } from '../tools/import-airbnb-property-knowledge.mjs';

const WHEN = '2026-11-19T20:00:00.000Z';
function manual(house = 1, questions = [{ topic: 'manual_estacionamiento', question: '¿Dónde puedo estacionar?', answer: 'Se permiten dos autos frente a la vivienda.', slides: [10] }]) {
  const known = MANUALS.find(item => item.house === house);
  return { ...known, title: `ARE23 - GUEST BOOK ${house} - Presentaciones de Google`, url: `https://docs.google.com/presentation/d/${known.manual_id}/edit?usp=sharing`, observed_at: WHEN, questions };
}
const input = (manuals = [manual()]) => ({ project: PROJECT, property_id: '105', manuals });
function memory(houses = [1, 2]) {
  const docs = new Map(); let counter = 0, commits = 0, transactions = 0;
  const timestamp = () => new Date(Date.parse(WHEN) + ++counter * 1000).toISOString();
  const put = (relative, fields) => docs.set(relative, { name: PREFIX + relative, updateTime: timestamp(), fields: structuredClone(fields) });
  put('propiedades/105', { nombre: 'Arelauquen Modern Lodge' });
  for (const house of houses) put(`propiedades/105/departamentos/${MANUALS.find(m => m.house === house).unit_id}`, { nombre: `Arelauquen Modern Lodge Casa ${house}` });
  const transport = {
    read: async relative => structuredClone(docs.get(relative) || null),
    entries: async unitId => [...docs].filter(([relative, doc]) => relative.startsWith(COLLECTIONS.entries + '/') && doc.fields.scope_key === scopeKey('unit', '105', unitId)).map(([, doc]) => structuredClone(doc)),
    commit: async (writes, transaction) => {
      assert.ok(transaction, 'el commit de la casa necesita transacción');
      const decoded = writes.map(write => ({ write, relative: write.update.name.slice(PREFIX.length), fields: Object.fromEntries(Object.entries(write.update.fields).map(([key, value]) => [key, decodeValue(value)])) }));
      for (const { write, relative } of decoded) {
        const before = docs.get(relative);
        if (write.currentDocument.exists === false) assert.equal(before, undefined, 'inmutable o creación repetida');
        else assert.equal(before?.updateTime, write.currentDocument.updateTime, 'CAS');
      }
      for (const { relative, fields } of decoded) put(relative, fields);
      commits++; return {};
    },
    transaction: async run => { transactions++; return run(`transaction-${transactions}`); },
  };
  return { docs, put, transport, commits: () => commits, transactions: () => transactions };
}

test('valida las ocho correspondencias y convierte los enlaces suministrados en enlaces de lectura', () => {
  const parsed = validateInput(input(MANUALS.map(m => manual(m.house))));
  assert.equal(parsed.manuals.length, 8);
  for (const m of parsed.manuals) {
    assert.equal(m.title, `ARE23 - GUEST BOOK ${m.house}`);
    assert.equal(m.url, `https://docs.google.com/presentation/d/${m.manual_id}/view`);
    assert.ok(!m.questions.some(q => q.answer.includes('https:')));
  }
  assert.deepEqual(validateInput(parsed), parsed, 'normalización idempotente del plan');
});

test('rechaza propiedad ajena, manual de otra casa, enlace extraño, título incorrecto y repetición', () => {
  const examples = [
    { ...input(), project: 'otro' }, { ...input(), property_id: '106' },
    input([{ ...manual(), unit_id: MANUALS[1].unit_id }]),
    input([{ ...manual(), manual_id: MANUALS[1].manual_id }]),
    input([{ ...manual(), title: 'ARE23 - GUEST BOOK 8' }]),
    input([manual(), manual()]),
  ];
  for (const bad of examples) assert.throws(() => validateInput(bad));
  for (const url of ['http://docs.google.com/presentation/d/' + MANUALS[0].manual_id + '/view', manual().url + '&token=private', manual().url + '#private', manual().url.replace('docs.google.com', 'example.org'), manual().url.replace(MANUALS[0].manual_id, MANUALS[1].manual_id)]) assert.throws(() => validateInput(input([{ ...manual(), url }])));
});

test('rechaza secretos, contactos, enlaces en respuestas, temas privados y preguntas repetidas', () => {
  for (const patch of [
    { answer: 'PIN: 1234' }, { answer: 'La contraseña es privada.' }, { answer: 'Contactá a prueba@example.invalid.' },
    { answer: 'Llamá al +54 11 5555 1234.' }, { answer: 'Mirá https://example.org/manual.' },
    { question: '¿Cuál es la clave?', topic: 'manual_clave' }, { topic: 'Tema No Canónico' }, { slides: [] }, { slides: [0] },
  ]) assert.throws(() => validateInput(input([manual(1, [{ ...manual().questions[0], ...patch }])])));
  const q = manual().questions[0];
  assert.throws(() => validateInput(input([manual(1, [q, { ...q, topic: 'manual_otra' }])])));
  assert.throws(() => validateInput(input([manual(1, [q, { ...q, question: '¿Dónde aparco?' }])])));
});

test('prepara pregunta independiente, versión, evento y registro privado de manual sin modificar catálogo', async () => {
  const m = memory(); const plan = await preparePlan(input(), m.transport, WHEN);
  assert.equal(plan.policy, POLICY);
  const house = plan.houses[0], action = house.actions[0], expected = hash([scopeKey('unit', '105', '264062'), 'manual_estacionamiento']);
  assert.equal(action.entry_id, expected);
  assert.equal(action.version.revision, 1);
  assert.deepEqual(action.version.author, { uid: ACTOR });
  assert.equal(action.version.source.type, 'document');
  assert.equal(action.version.source.reference, 'ARE23 - GUEST BOOK 1, diapositivas 10');
  assert.deepEqual(action.version.document, { kind: 'guest_manual', property_id: '105', unit_id: '264062', manual_id: MANUALS[0].manual_id, title: 'ARE23 - GUEST BOOK 1', url: `https://docs.google.com/presentation/d/${MANUALS[0].manual_id}/view`, slides: [10] });
  assert.equal(house.manualDocument.after.url, action.version.document.url);
  const writes = writesForHouse(house);
  assert.equal(writes.length, 4);
  assert.ok(writes.every(write => write.currentDocument.exists === false));
  assert.ok(writes.every(write => !write.update.name.includes('/propiedades/')));
  assert.equal(m.commits(), 0);
});

test('aplica con transacción por casa, CAS e historial inmutable; repetir no escribe', async () => {
  const m = memory(), plan = await preparePlan(input([manual(1), manual(2)]), m.transport, WHEN);
  const result = await applyPlan(plan, m.transport);
  assert.deepEqual(result.map(row => row.writtenQuestions), [1, 1]);
  assert.deepEqual(result.map(row => row.writtenDocuments), [4, 4]);
  assert.equal(m.commits(), 2);
  const repeated = await applyPlan(plan, m.transport);
  assert.ok(repeated.every(row => row.alreadyApplied && row.writtenDocuments === 0));
  assert.equal(m.commits(), 2);
  assert.ok((await verifyPlan(plan, m.transport)).every(row => row.verified));
  const versionCount = [...m.docs.keys()].filter(key => key.startsWith(COLLECTIONS.versions + '/')).length;
  assert.equal(versionCount, 2);
});

test('otra preparación idéntica conserva versiones actuales y no crea revisiones vacías', async () => {
  const m = memory(), original = await preparePlan(input(), m.transport, WHEN);
  await applyPlan(original, m.transport);
  const next = await preparePlan(input(), m.transport, '2026-11-19T20:30:00.000Z');
  assert.equal(next.houses[0].actions[0].operation, 'unchanged');
  assert.equal(next.houses[0].manualDocument.changed, false);
  assert.equal(writesForHouse(next.houses[0]).length, 0);
  await applyPlan(next, m.transport);
  assert.equal(m.commits(), 1);
});

test('añade una versión sólo al cambiar metadatos de respaldo y conserva toda versión anterior', async () => {
  const m = memory(), original = await preparePlan(input(), m.transport, WHEN);
  await applyPlan(original, m.transport);
  const first = original.houses[0].actions[0];
  const revised = input([manual(1, [{ ...manual().questions[0], slides: [9, 10] }])]);
  const next = await preparePlan(revised, m.transport, '2026-11-19T20:30:00.000Z');
  assert.equal(next.houses[0].actions[0].operation, 'new_version');
  assert.equal(next.houses[0].actions[0].version.revision, 2);
  assert.equal(writesForHouse(next.houses[0])[0].currentDocument.updateTime, next.houses[0].actions[0].before.updateTime);
  await applyPlan(next, m.transport);
  assert.deepEqual(m.docs.get(COLLECTIONS.versions + '/' + first.version.id).fields, first.version);
  assert.deepEqual(m.docs.get(COLLECTIONS.manuals + '/105_264062').fields.slides, [9, 10]);
});

test('respuesta diferente en una entrada existente genera conflicto y bloquea toda escritura', async () => {
  const m = memory(), original = await preparePlan(input(), m.transport, WHEN);
  await applyPlan(original, m.transport);
  const changed = input([manual(1, [{ ...manual().questions[0], answer: 'Se permite un auto.' }])]);
  const next = await preparePlan(changed, m.transport, '2026-11-19T20:30:00.000Z');
  assert.equal(next.houses[0].conflicts.length, 1);
  await assert.rejects(() => applyPlan(next, m.transport), /conflictos/u);
  assert.equal(m.commits(), 1);
});

test('un conflicto concurrente en la última casa se descubre antes del primer commit', async () => {
  const m = memory(), plan = await preparePlan(input([manual(1), manual(2)]), m.transport, WHEN);
  const action = plan.houses[1].actions[0];
  m.put(COLLECTIONS.entries + '/' + action.entry_id, action.entry);
  await assert.rejects(() => applyPlan(plan, m.transport), /historial|evento/u);
  assert.equal(m.commits(), 0);
});

test('CAS de entrada y registro del manual se comprueba otra vez dentro de cada transacción', async () => {
  const m = memory(), original = await preparePlan(input(), m.transport, WHEN);
  await applyPlan(original, m.transport);
  const revised = input([manual(1, [{ ...manual().questions[0], slides: [9, 10] }])]);
  const next = await preparePlan(revised, m.transport, '2026-11-19T20:30:00.000Z');
  const actual = m.transport.transaction;
  m.transport.transaction = async run => {
    m.put(COLLECTIONS.manuals + '/105_264062', next.houses[0].manualDocument.before.fields);
    return actual(run);
  };
  await assert.rejects(() => applyPlan(next, m.transport), /manual cambió/u);
  assert.equal(m.commits(), 1);
});

test('no permite superar cien temas por casa contando los ya existentes', async () => {
  const m = memory();
  for (let index = 0; index < 100; index++) {
    const topic = `previo_${index}`, id = hash([scopeKey('unit', '105', '264062'), topic]);
    m.put(COLLECTIONS.entries + '/' + id, { scope: 'unit', property_id: '105', unit_id: '264062', scope_key: scopeKey('unit', '105', '264062'), id, topic, question: `Pregunta ${index}`, current_version_id: `version_${index}`, revision: 1, updated_at: WHEN });
  }
  await assert.rejects(() => preparePlan(input(), m.transport, WHEN), /cien/u);
  assert.equal(m.commits(), 0);
  const tooMany = Array.from({ length: 101 }, (_, i) => ({ topic: `q_${i}`, question: `Pregunta ${i}`, answer: 'Respuesta pública.', slides: [10] }));
  assert.throws(() => validateInput(input([manual(1, tooMany)])), /cantidad/u);
});

test('alterar un plan o su enlace de documento no autoriza otra escritura', async () => {
  const m = memory(), plan = await preparePlan(input(), m.transport, WHEN);
  plan.houses[0].actions[0].version.document.url = 'https://example.org/manual';
  await assert.rejects(() => applyPlan(plan, m.transport), /plan cambió/u);
  assert.equal(m.commits(), 0);
  const badSnapshot = { entries: [], versions: {}, manualDocument: { name: PREFIX + COLLECTIONS.manuals + '/105_264062', updateTime: WHEN, fields: { kind: 'guest_manual', property_id: '106', unit_id: '264062', manual_id: MANUALS[0].manual_id, title: 'ARE23 - GUEST BOOK 1', url: `https://docs.google.com/presentation/d/${MANUALS[0].manual_id}/view`, slides: [10] } } };
  assert.throws(() => buildHouse(validateInput(input()).manuals[0], badSnapshot, WHEN), /fuera/u);
});

test('transporte limita lecturas, máscara, consulta de alcance y escrituras al contrato público revisado', async () => {
  const calls = [];
  const transport = createManualTransport('fixture-owner-token', async (url, options) => { calls.push({ url, options }); if (url.includes(':runQuery')) return Response.json([]); if (url.includes(':beginTransaction')) return Response.json({ transaction: 'fixture-transaction' }); if (url.includes(':commit') || url.includes(':rollback')) return Response.json({}); return Response.json({ name: PREFIX + 'propiedades/105', updateTime: WHEN, fields: { nombre: { stringValue: 'Arelauquen Modern Lodge' } } }); });
  await transport.read('propiedades/105');
  assert.deepEqual(new URL(calls[0].url).searchParams.getAll('mask.fieldPaths'), ['nombre']);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer fixture-owner-token');
  await transport.entries('264062', 'fixture-transaction');
  const query = JSON.parse(calls[1].options.body);
  assert.equal(query.structuredQuery.limit, 101);
  assert.deepEqual(query.structuredQuery.where.fieldFilter.value, encodeValue(scopeKey('unit', '105', '264062')));
  assert.equal(query.transaction, 'fixture-transaction');
  await assert.rejects(() => transport.read('Reservas/private'));
  await assert.rejects(() => transport.read('propiedades/106'));
  await assert.rejects(() => transport.entries('unknown'));
  const m = memory(), plan = await preparePlan(input(), m.transport, WHEN), writes = writesForHouse(plan.houses[0]);
  await transport.transaction(tx => transport.commit(writes, tx));
  const commit = calls.find(call => call.url.endsWith(':commit'));
  assert.equal(JSON.parse(commit.options.body).transaction, 'fixture-transaction');
  const broken = structuredClone(writes); broken[1].currentDocument = { updateTime: WHEN };
  await assert.rejects(() => transport.commit(broken, 'fixture-transaction'), /inmutables/u);
  const unpaired = structuredClone(writes); unpaired.splice(2, 1);
  await assert.rejects(() => transport.commit(unpaired, 'fixture-transaction'), /juntos/u);
});

test('un corpus de 59 preguntas por cada una de ocho casas produce 178 escrituras por casa', async () => {
  const m = memory(MANUALS.map(item => item.house));
  const corpus = input(MANUALS.map(item => manual(item.house, Array.from({ length: 59 }, (_, index) => ({ topic: `manual_pregunta_${index}`, question: `¿Cómo se usa el equipo ${index}?`, answer: 'Seguí las indicaciones del manual de esta casa.', slides: [9 + index % 20] })))));
  const plan = await preparePlan(corpus, m.transport, WHEN);
  assert.equal(plan.houses.length, 8);
  assert.ok(plan.houses.every(house => house.actions.length === 59 && writesForHouse(house).length === 178));
  assert.equal(m.commits(), 0);
});

test('agregar metadatos de manual no amplía la vigencia definida por el operador', async () => {
  const m = memory(), original = await preparePlan(input(), m.transport, WHEN);
  await applyPlan(original, m.transport);
  const first = original.houses[0].actions[0];
  const old = m.docs.get(COLLECTIONS.versions + '/' + first.version.id);
  old.fields.valid_until = '2027-01-01T23:59:59.999Z';
  const revised = input([manual(1, [{ ...manual().questions[0], slides: [9, 10] }])]);
  const next = await preparePlan(revised, m.transport, '2026-11-19T20:30:00.000Z');
  assert.equal(next.houses[0].actions[0].version.valid_until, old.fields.valid_until);
});

test('no prepara un respaldo de secretos ocultos en una respuesta anterior', async () => {
  const m = memory(), original = await preparePlan(input(), m.transport, WHEN);
  await applyPlan(original, m.transport);
  const first = original.houses[0].actions[0];
  m.docs.get(COLLECTIONS.versions + '/' + first.version.id).fields.answer = 'Se permiten dos autos. PIN: 1234';
  await assert.rejects(() => preparePlan(input(), m.transport, WHEN), /privados|pública/u);
  assert.equal(m.commits(), 1);
});

test('reconoce los ocho nombres del inventario real sin confundir casa2 con casa22', async () => {
  // Public names observed in airbnb-areluquen-hosts-inventory.json; no network.
  const observedNames = {
    '264062': 'Arelauquen Modern Lodge casa 1',
    '264640': 'Arelauquen Modern Lodge casa2',
    '265411': 'Arelauquen Modern Lodge casa 5',
    '266010': 'Arelauquen Modern Lodge Casa 3',
    '266011': 'Arelauquen Modern Lodge casa 4',
    '266012': 'Arelauquen Modern Lodge casa 6',
    '266013': 'Arelauquen Modern Lodge casa 7',
    '266014': 'Arelauquen Modern Lodge casa 8',
  };
  const m = memory(MANUALS.map(item => item.house));
  for (const [unitId, name] of Object.entries(observedNames)) m.put(`propiedades/105/departamentos/${unitId}`, { nombre: name });
  const plan = await preparePlan(input(MANUALS.map(item => manual(item.house))), m.transport, WHEN);
  assert.equal(plan.houses.length, 8);
  assert.equal(m.commits(), 0);
  m.put('propiedades/105/departamentos/264640', { nombre: 'Arelauquen Modern Lodge casa22' });
  await assert.rejects(() => preparePlan(input([manual(2)]), m.transport, WHEN), /No se confirmó/u);
  assert.equal(m.commits(), 0);
});
