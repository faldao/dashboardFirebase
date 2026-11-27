import test from 'node:test';
import assert from 'node:assert/strict';
import { POLICY, validatePath, mergeFaq, buildEntry, commitWrites, createTransport, applyPlan, verifyPlan } from '../tools/import-areluquen-department-faq.mjs';
import { MANUALS, PROJECT, PREFIX, validateInput } from '../tools/import-areluquen-manual-knowledge.mjs';
import { decodeValue, encodeValue } from '../tools/import-airbnb-property-knowledge.mjs';

const WHEN = '2026-11-19T20:00:00.000Z';
const QUESTION = { topic: 'manual_estacionamiento', question: '¿Dónde puedo estacionar?', answer: 'Estacioná frente a la vivienda.', slides: [10] };
function fixture() {
  const input = validateInput({ project: PROJECT, property_id: '105', manuals: MANUALS.map(m => ({ ...m, title: `ARE23 - GUEST BOOK ${m.house}`, url: `https://docs.google.com/presentation/d/${m.manual_id}/view`, observed_at: WHEN, questions: [structuredClone(QUESTION)] })) });
  const docs = new Map(); let commits = 0, ticks = 0;
  const put = (relative, fields) => docs.set(relative, { name: PREFIX + relative, updateTime: new Date(Date.parse(WHEN) + ++ticks * 1000).toISOString(), fields: structuredClone(fields) });
  const documents = input.manuals.map(m => ({ name: `${PREFIX}guest_manual_documents/105_${m.unit_id}`, updateTime: WHEN, fields: { kind: 'guest_manual', property_id: '105', unit_id: m.unit_id, manual_id: m.manual_id, url: m.url } }));
  for (const m of input.manuals) put(`propiedades/105/departamentos/${m.unit_id}`, { nombre: `Arelauquen Modern Lodge casa${m.house}`, faq: [{ question: '¿Cuántos dormitorios tiene?', answer: 'Cuenta con dormitorios equipados.' }], capacidad_num: 6, descripcion: 'Descripción previa.', activar_para_venta: false });
  const transport = {
    read: async relative => {
      const doc = docs.get(relative);
      if (!doc) return null;
      return { ...structuredClone(doc), fields: Object.fromEntries(Object.entries(doc.fields).filter(([key]) => ['nombre', 'faq', 'manual_document_id'].includes(key))) };
    },
    commit: async writes => {
      assert.equal(writes.length, 8, 'un solo commit contiene las ocho casas');
      for (const w of writes) assert.equal(docs.get(w.update.name.slice(PREFIX.length)).updateTime, w.currentDocument.updateTime, 'CAS completo antes de escribir');
      for (const w of writes) {
        const relative = w.update.name.slice(PREFIX.length), before = docs.get(relative).fields;
        const incoming = Object.fromEntries(Object.entries(w.update.fields).map(([key, value]) => [key, decodeValue(value)]));
        assert.deepEqual(Object.keys(incoming).sort(), ['faq', 'manual_document_id']);
        put(relative, { ...before, ...incoming });
      }
      commits++;
      return {};
    },
  };
  const plan = async () => ({ policy: POLICY, project: PROJECT, preparedAt: WHEN, input, documents, entries: await Promise.all(input.manuals.map(async (m, i) => buildEntry(m, await transport.read(`propiedades/105/departamentos/${m.unit_id}`), documents[i]))) });
  return { input, documents, docs, transport, put, plan, commits: () => commits };
}

test('limita los documentos a los ocho departamentos existentes de Arelauquen', () => {
  for (const m of MANUALS) assert.equal(validatePath(`propiedades/105/departamentos/${m.unit_id}`).house, m.house);
  for (const bad of ['propiedades/106/departamentos/264062', 'propiedades/105', 'Reservas/264062', 'propiedades/105/departamentos/nuevo', 'propiedades/105/departamentos/264062/extra']) assert.throws(() => validatePath(bad));
});

test('conserva las preguntas anteriores y no modifica el array recibido', () => {
  const before = [{ question: '¿Cuántas camas hay?', answer: 'Hay camas individuales.' }], snapshot = structuredClone(before);
  const result = mergeFaq(before, { ...MANUALS[0], questions: [QUESTION] });
  assert.deepEqual(before, snapshot);
  assert.deepEqual(result.faq[0], before[0]);
  assert.deepEqual(result.faq[1], { question: QUESTION.question, answer: QUESTION.answer });
  assert.equal(result.added, 1);
});

test('reutiliza preguntas equivalentes sin duplicarlas y rechaza respuestas contradictorias', () => {
  const before = [{ question: 'Donde puedo estacionar', answer: QUESTION.answer }];
  const result = mergeFaq(before, { ...MANUALS[0], questions: [QUESTION] });
  assert.equal(result.added, 0);
  assert.deepEqual(result.faq, before);
  assert.deepEqual(result.reused, [QUESTION.topic]);
  assert.throws(() => mergeFaq([{ ...before[0], answer: 'No se puede estacionar.' }], { ...MANUALS[0], questions: [QUESTION] }), /Respuesta previa diferente/);
});

test('conserva sólo las dos respuestas ampliadas revisadas de casas uno y ocho', () => {
  const pairs = [
    {
      topic: 'manual_blackout_ventana', question: '¿Puedo abrir la ventana con el blackout bajo?',
      before: 'No. Subí el blackout antes de abrir la ventana para evitar daños. La casa también cuenta con cortinas screen.',
      answer: 'No. Subí el blackout antes de abrir la ventana para evitar daños.',
    },
    {
      topic: 'manual_calefaccion_master_ajuste', question: '¿Cómo regulo la calefacción de planta baja?',
      before: 'El piso radiante se regula desde el Crono Termostato Master de planta baja. Tocá el logo Finder para encender la pantalla, seleccioná el símbolo de mano y ajustá la temperatura con la barra derecha. Para salir del ajuste manual, volvé a pulsar el símbolo de mano. Este termostato regula cocina, comedor y living y define la temperatura máxima de calefacción para toda la casa.',
      answer: 'En el Crono Termostato Master de planta baja, tocá el logo Finder para encender la pantalla, seleccioná el símbolo de mano y ajustá la temperatura con la barra derecha. Volvé a pulsar el símbolo de mano para salir del ajuste manual.',
    },
  ];
  const before = pairs.map(p => ({ question: p.question, answer: p.before }));
  const questions = pairs.map(({ before: _before, ...q }) => q);
  for (const unit_id of ['264062', '266014']) {
    const result = mergeFaq(before, { unit_id, questions });
    assert.deepEqual(result.faq, before);
    assert.equal(result.added, 0);
    assert.equal(result.reused.length, 2);
  }
  assert.throws(() => mergeFaq(before, { unit_id: '264640', questions }), /Respuesta previa diferente/);
  assert.throws(() => mergeFaq([{ ...before[0], answer: before[0].answer + ' Se modificó.' }], { unit_id: '264062', questions: [questions[0]] }), /Respuesta previa diferente/);
});

test('no permite secretos ni enlaces en el FAQ público', () => {
  for (const answer of ['La contraseña es privada.', 'PIN: 1234', 'Contactá a prueba@example.invalid.', 'Llamá al +54 11 5555 1234.', 'Mirá https://example.org/manual.']) assert.throws(() => mergeFaq([], { ...MANUALS[0], questions: [{ ...QUESTION, answer }] }));
  assert.throws(() => mergeFaq([{ question: QUESTION.question, answer: QUESTION.answer, private_token: 'no' }], { ...MANUALS[0], questions: [] }));
});

test('no supera las cien preguntas admitidas por el editor ni acepta duplicados previos', () => {
  const previous = Array.from({ length: 100 }, (_, i) => ({ question: `¿Qué regla corresponde al punto ${i}?`, answer: 'Consultá las indicaciones de la casa.' }));
  assert.throws(() => mergeFaq(previous, { ...MANUALS[0], questions: [QUESTION] }), /hasta cien/);
  assert.throws(() => mergeFaq([previous[0], previous[0]], { ...MANUALS[0], questions: [] }), /duplicadas/);
});

test('verifica el nombre de la casa y el registro privado correcto antes de preparar', async () => {
  const f = fixture(), m = f.input.manuals[0], before = await f.transport.read(`propiedades/105/departamentos/${m.unit_id}`), doc = f.documents[0];
  assert.equal(buildEntry(m, before, doc).house, 1);
  assert.throws(() => buildEntry(m, { ...before, fields: { ...before.fields, nombre: 'Casa 11' } }, doc), /nombre/);
  assert.throws(() => buildEntry(m, before, f.documents[1]), /instructivo privado/);
  assert.throws(() => buildEntry(m, before, { ...doc, fields: { ...doc.fields, url: doc.fields.url + '?secret=hidden' } }), /instructivo privado/);
  assert.throws(() => buildEntry(m, { ...before, fields: { ...before.fields, manual_document_id: '105_264640' } }, doc), /otro instructivo/);
});

test('la escritura usa sólo FAQ y referencia opaca, con máscara y updateTime', async () => {
  const f = fixture(), p = await f.plan(), writes = commitWrites(p.entries);
  assert.equal(writes.length, 8);
  for (let i = 0; i < writes.length; i++) {
    const w = writes[i];
    assert.deepEqual(w.updateMask.fieldPaths, ['faq', 'manual_document_id']);
    assert.deepEqual(Object.keys(w.update.fields).sort(), ['faq', 'manual_document_id']);
    assert.deepEqual(w.currentDocument, { updateTime: p.entries[i].before.updateTime });
    assert.equal(decodeValue(w.update.fields.manual_document_id), `105_${MANUALS[i].unit_id}`);
    assert.doesNotMatch(JSON.stringify(w), /docs.google.com|manual_id|api_key|descripcion|capacidad/);
  }
});

test('publica las ocho casas en un commit y conserva todos los campos ajenos', async () => {
  const f = fixture(), p = await f.plan(), original = structuredClone([...f.docs]);
  const result = await applyPlan(p, f.transport);
  assert.equal(result.writtenDepartments, 8);
  assert.equal(result.addedQuestions, 8);
  assert.equal(f.commits(), 1);
  for (const [relative, before] of original) {
    const after = f.docs.get(relative).fields;
    for (const key of ['nombre', 'capacidad_num', 'descripcion', 'activar_para_venta']) assert.deepEqual(after[key], before.fields[key]);
    assert.deepEqual(after.faq[0], before.fields.faq[0]);
  }
  assert.ok((await verifyPlan(p, f.transport)).every(row => row.verified && row.faqCount === 2));
});

test('si una casa cambió no escribe ninguna de las ocho', async () => {
  const f = fixture(), p = await f.plan(), last = p.entries[7];
  f.put(last.path, { ...f.docs.get(last.path).fields, descripcion: 'Cambio concurrente.' });
  await assert.rejects(applyPlan(p, f.transport), /cambió después/);
  assert.equal(f.commits(), 0);
  assert.ok([...f.docs.values()].every(doc => doc.fields.faq.length === 1));
});

test('repetir el mismo plan no escribe ni agrega nuevas preguntas', async () => {
  const f = fixture(), p = await f.plan();
  await applyPlan(p, f.transport);
  const repeated = await applyPlan(p, f.transport);
  assert.equal(repeated.writtenDepartments, 0);
  assert.equal(repeated.alreadyApplied, 8);
  assert.equal(f.commits(), 1);
});

test('rechaza planes alterados, incompletos, de otro proyecto o con otro manual', async () => {
  const f = fixture(), p = await f.plan();
  for (const mutate of [
    bad => { bad.entries[0].after.faq[0].answer = 'Una respuesta cambiada.'; },
    bad => { bad.entries.pop(); },
    bad => { bad.project = 'otro'; },
    bad => { bad.entries[0].path = 'Reservas/no'; },
    bad => { bad.input.manuals[0].manual_id = MANUALS[1].manual_id; },
    bad => { bad.documents[0].fields.url = 'https://example.invalid/manual'; },
  ]) {
    const bad = structuredClone(p); mutate(bad);
    await assert.rejects(applyPlan(bad, f.transport));
  }
  assert.equal(f.commits(), 0);
});

test('la verificación detecta respuestas guardadas distintas y nombres alterados', async () => {
  const f = fixture(), p = await f.plan(); await applyPlan(p, f.transport);
  const first = f.docs.get(p.entries[0].path);
  first.fields.faq[1].answer = 'Contenido diferente.';
  await assert.rejects(verifyPlan(p, f.transport), /no coincide/);
});

test('el transporte limita las lecturas a campos públicos de las ocho casas y registro exacto', async () => {
  const calls = [];
  const transport = createTransport('fixture-token', async (url, options) => {
    calls.push({ url: new URL(url), options });
    return { ok: true, json: async () => ({ name: PREFIX + 'propiedades/105/departamentos/264062', updateTime: WHEN, fields: { nombre: encodeValue('Casa 1') } }) };
  });
  await transport.read('propiedades/105/departamentos/264062');
  assert.deepEqual(calls[0].url.searchParams.getAll('mask.fieldPaths'), ['nombre', 'faq', 'manual_document_id']);
  assert.equal(calls[0].url.origin, 'https://firestore.googleapis.com');
  assert.equal(calls[0].options.redirect, 'error');
  await transport.readManual('264062');
  assert.equal(calls[1].url.pathname.endsWith('/guest_manual_documents/105_264062'), true);
  assert.deepEqual(calls[1].url.searchParams.getAll('mask.fieldPaths'), ['kind', 'property_id', 'unit_id', 'manual_id', 'url']);
  assert.throws(() => transport.read('Reservas/private'));
  assert.throws(() => transport.readManual('999'));
  assert.equal(calls.length, 2);
});

test('el transporte rechaza escrituras fuera de máscara o casa antes de tocar la red', async () => {
  const f = fixture(), p = await f.plan(), writes = commitWrites(p.entries); let calls = 0;
  const transport = createTransport('fixture-token', async () => { calls++; return { ok: true, json: async () => ({}) }; });
  for (const mutate of [
    bad => { bad[0].update.name = PREFIX + 'Reservas/no'; },
    bad => { bad[0].update.fields.descripcion = encodeValue('Cambio ajeno.'); },
    bad => { delete bad[0].currentDocument; },
    bad => { bad[0].updateMask.fieldPaths = ['faq']; },
    bad => { bad[0].update.fields.manual_document_id = encodeValue('105_264640'); },
    bad => { bad.push(bad[0]); },
  ]) {
    const bad = structuredClone(writes); mutate(bad);
    await assert.rejects(transport.commit(bad));
  }
  assert.equal(calls, 0);
  await transport.commit(writes);
  assert.equal(calls, 1);
});

test('un error de Firestore no expone la respuesta remota ni la credencial', async () => {
  const transport = createTransport('fixture-private-token', async () => ({ ok: false, status: 403, json: async () => ({ secret: 'must-not-leak' }) }));
  await assert.rejects(transport.read('propiedades/105/departamentos/264062'), error => /HTTP 403/.test(error.message) && !/fixture-private-token|must-not-leak/.test(error.message));
});
