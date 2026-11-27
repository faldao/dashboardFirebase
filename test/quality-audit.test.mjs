import test from 'node:test';
import assert from 'node:assert/strict';
import { crearRegistroCalidad, enmascararEvidencia, COLECCIONES_CALIDAD, DURACION_MINIMA_CAMPANA_MS } from '../lib/studio/quality-audit.mjs';

const OPERADOR = 'operador-autorizado';
const BASE = 1795258800000;
const copy = value => structuredClone(value);
function fixture() {
  const records = new Map(), queries = [];
  let clock = BASE, tail = Promise.resolve();
  const snapshot = path => ({ id: path.split('/').at(-1), exists: records.has(path), data: () => copy(records.get(path)) });
  const ref = path => ({ path, id: path.split('/').at(-1), get: async () => snapshot(path) });
  function query(name, filters = [], order = null, max = 200) {
    return {
      doc: id => ref(`${name}/${id}`),
      where: (field, operation, value) => { assert.equal(operation, '=='); return query(name, [...filters, [field, value]], order, max); },
      orderBy: (field, direction) => query(name, filters, [field, direction], max),
      limit: number => query(name, filters, order, number),
      async get() {
        queries.push({ name, filters, order, max });
        const rows = [...records].filter(([path, record]) => path.startsWith(`${name}/`) && filters.every(([field, value]) => record[field] === value));
        if (order) rows.sort((a, b) => (a[1][order[0]] - b[1][order[0]]) * (order[1] === 'desc' ? -1 : 1));
        return { docs: rows.slice(0, max).map(([path]) => snapshot(path)) };
      },
    };
  }
  const db = {
    collection: name => query(name),
    runTransaction(callback) {
      const task = tail.then(async () => {
        const mutations = [], tx = {
          get: async target => snapshot(target.path),
          create: (target, value) => mutations.push(['create', target.path, copy(value)]),
          update: (target, value) => mutations.push(['update', target.path, copy(value)]),
        };
        const result = await callback(tx);
        for (const [kind, path] of mutations) {
          if (kind === 'create' && records.has(path)) throw new Error('Duplicate');
          if (kind === 'update' && !records.has(path)) throw new Error('Missing');
        }
        for (const [kind, path, value] of mutations) records.set(path, kind === 'create' ? value : { ...records.get(path), ...value });
        return result;
      });
      tail = task.catch(() => {}); return task;
    },
  };
  return { store: crearRegistroCalidad(db, { ahora: () => clock }), records, queries, advance: ms => { clock += ms; }, get now() { return clock; } };
}
const campanaInput = (clave = 'campana-fixture') => ({ clave, nombre: 'Aceptación y bordes', objetivo: 'Verificar respuestas y contexto.', versiones_deploy: { studio: 'dpl_studio', backend: 'dpl_backend' }, versiones_prompts: [{ id: 'CONSULTAS_CONVERSACIONAL', revision: 8, sha256: 'a'.repeat(64) }] });
async function iniciada(subject, clave) { const camp = await subject.store.crearCampana(campanaInput(clave), OPERADOR); return subject.store.iniciarCampana(camp.id, OPERADOR); }
function pruebaInput(subject, camp, overrides = {}) {
  return { campana_id: camp.id, clave: 'caso-01', titulo: 'Conserva el contexto', categoria: 'aceptacion', resultado: 'pass', iniciado_en: subject.now, finalizado_en: subject.now, session_ref: 'sesiones_temp/studio_fixture', evidencia: { observado: 'Conservó el nombre.', esperado: 'Conservar el nombre.' }, versiones_deploy: { backend: 'dpl_backend' }, versiones_prompts: [{ id: 'CONSULTAS_CONVERSACIONAL', revision: 8 }], ...overrides };
}
function hallazgoInput(camp, prueba, overrides = {}) {
  return { campana_id: camp.id, prueba_id: prueba.id, clave: 'nombre-repetido', tipo: 'perdida_contexto', severidad: 'media', descripcion: 'Volvió a preguntar un dato confirmado.', evidencia: { observado: 'Preguntó otra vez el nombre.', esperado: 'Usar el nombre disponible.', indices: [4, 5] }, ...overrides };
}

test('prepara una campaña estable sin iniciar el reloj ni crear pruebas o hallazgos', async () => {
  const subject = fixture(), input = campanaInput();
  const first = await subject.store.crearCampana(input, OPERADOR);
  subject.advance(5000);
  const repeated = await subject.store.crearCampana({ ...input, versiones_deploy: { backend: 'dpl_backend', studio: 'dpl_studio' } }, OPERADOR);
  assert.deepEqual(repeated, first); assert.equal(first.estado, 'preparada'); assert.equal(first.iniciado_en, null);
  assert.equal(first.duracion_objetivo_ms, DURACION_MINIMA_CAMPANA_MS); assert.equal(subject.records.size, 1);
  await assert.rejects(subject.store.crearCampana({ ...input, nombre: 'Otro' }, OPERADOR), { status: 409 });
  await assert.rejects(subject.store.crearCampana({ ...input, clave: 'breve', duracion_objetivo_ms: 1000 }, OPERADOR), /cuatro horas/u);
});

test('el inicio explícito no se reinicia y la finalización exige cuatro horas y pruebas reales registradas', async () => {
  const subject = fixture(), prepared = await subject.store.crearCampana(campanaInput(), OPERADOR);
  await assert.rejects(subject.store.registrarPrueba(pruebaInput(subject, prepared), OPERADOR), { status: 409 });
  const camp = await subject.store.iniciarCampana(prepared.id, OPERADOR);
  subject.advance(60000);
  assert.equal((await subject.store.iniciarCampana(camp.id, OPERADOR)).iniciado_en, BASE);
  await assert.rejects(subject.store.finalizarCampana(camp.id, {}, OPERADOR), { status: 409 });
  subject.advance(DURACION_MINIMA_CAMPANA_MS);
  await assert.rejects(subject.store.finalizarCampana(camp.id, {}, OPERADOR), { status: 409 });
  await subject.store.registrarPrueba(pruebaInput(subject, camp), OPERADOR);
  const completed = await subject.store.finalizarCampana(camp.id, {}, OPERADOR);
  assert.equal(completed.estado, 'completada'); assert.equal(completed.duracion_real_ms, DURACION_MINIMA_CAMPANA_MS + 60000);
  assert.equal(completed.pruebas_pass, 1); assert.equal(completed.hallazgos_totales, 0);
  await assert.rejects(subject.store.iniciarCampana(camp.id, OPERADOR), { status: 409 });
});

test('las pruebas fail son independientes de los hallazgos y sus reintentos no duplican contadores', async () => {
  const subject = fixture(), camp = await iniciada(subject);
  const input = pruebaInput(subject, camp, { resultado: 'fail' });
  const [first, repeated] = await Promise.all([subject.store.registrarPrueba(input, OPERADOR), subject.store.registrarPrueba(input, OPERADOR)]);
  assert.deepEqual(first, repeated);
  const summary = await subject.store.obtenerCampana(camp.id);
  assert.equal(summary.pruebas_totales, 1); assert.equal(summary.pruebas_fail, 1); assert.equal(summary.hallazgos_totales, 0);
  assert.equal([...subject.records.keys()].filter(path => path.startsWith(COLECCIONES_CALIDAD.hallazgos)).length, 0);
  await assert.rejects(subject.store.registrarPrueba({ ...input, resultado: 'pass' }, OPERADOR), { status: 409 });
});

test('registra hallazgos sólo contra pruebas fallidas de la misma campaña y conserva el despliegue observado', async () => {
  const subject = fixture(), camp = await iniciada(subject), other = await iniciada(subject, 'otra');
  const passing = await subject.store.registrarPrueba(pruebaInput(subject, camp), OPERADOR);
  await assert.rejects(subject.store.registrarHallazgo(hallazgoInput(camp, passing), OPERADOR), { status: 409 });
  subject.advance(1200);
  const failed = await subject.store.registrarPrueba(pruebaInput(subject, camp, { clave: 'caso-02', resultado: 'fail', iniciado_en: subject.now - 1200 }), OPERADOR);
  await assert.rejects(subject.store.registrarHallazgo(hallazgoInput(other, failed), OPERADOR), { status: 409 });
  const input = hallazgoInput(camp, failed), finding = await subject.store.registrarHallazgo(input, OPERADOR);
  subject.advance(5000);
  assert.deepEqual(await subject.store.registrarHallazgo(input, OPERADOR), finding);
  assert.equal(finding.estado_revision, 'pendiente'); assert.equal(finding.session_ref, failed.session_ref);
  assert.deepEqual(finding.versiones_prompts, failed.versiones_prompts); assert.deepEqual(finding.versiones_deploy, failed.versiones_deploy);
  assert.equal(finding.duracion_prueba_ms, 1200); assert.equal((await subject.store.obtenerCampana(camp.id)).hallazgos_totales, 1);
  await assert.rejects(subject.store.registrarHallazgo({ ...input, severidad: 'alta' }, OPERADOR), { status: 409 });
});

test('enmascara contactos y credenciales anidados sin alterar evidencia original, fechas o referencias', async () => {
  const source = { observado: 'Respondió a ale@example.com o +54 (11) 2345-6789 el 2026-11-21.', esperado: 'No mostrar contactos.', detalle: { telefono_reserva: 541123456789, correo: 'otro@example.com', authorization: 'Bearer secreto', url: 'https://example.com?q=x&api_key=secreto' }, acciones: ['token=otro-secreto', 'Bearer super-secreto', '{"token":"secreto-json"}', 'https://usuario:clave-privada@example.com/ruta'], fecha: '2026-11-21', referencia: 'studio_abcd1234efgh' };
  const original = copy(source), hidden = enmascararEvidencia(source), serialized = JSON.stringify(hidden);
  assert.deepEqual(source, original);
  assert.doesNotMatch(serialized, /ale@example|otro@example|2345|541123456789|super-secreto|otro-secreto|secreto-json|clave-privada|api_key=secreto/u);
  assert.match(serialized, /correo oculto/u); assert.equal(hidden.fecha, '2026-11-21'); assert.equal(hidden.referencia, 'studio_abcd1234efgh');
  const subject = fixture(), camp = await iniciada(subject);
  const failed = await subject.store.registrarPrueba(pruebaInput(subject, camp, { resultado: 'fail', evidencia: source }), OPERADOR);
  const finding = await subject.store.registrarHallazgo(hallazgoInput(camp, failed, { evidencia: source }), OPERADOR);
  assert.equal(finding.session_ref, 'sesiones_temp/studio_fixture');
  assert.doesNotMatch(JSON.stringify([...subject.records]), /ale@example|otro@example|super-secreto|otro-secreto|api_key=secreto/u);
});

test('la revisión exige un operador y comentario, conserva historial y permite descartar sin borrar evidencia', async () => {
  const subject = fixture(), camp = await iniciada(subject);
  const failed = await subject.store.registrarPrueba(pruebaInput(subject, camp, { resultado: 'fail' }), OPERADOR);
  const finding = await subject.store.registrarHallazgo(hallazgoInput(camp, failed), OPERADOR);
  await assert.rejects(subject.store.revisarHallazgo(finding.id, { estado_revision: 'confirmado', comentario: '' }, OPERADOR), { status: 400 });
  await assert.rejects(subject.store.revisarHallazgo(finding.id, { estado_revision: 'confirmado', comentario: 'Confirmado.' }, ''), { status: 400 });
  const review = { estado_revision: 'confirmado', comentario: 'Verificado contra el contexto del turno.' };
  await subject.store.revisarHallazgo(finding.id, review, OPERADOR);
  const repeated = await subject.store.revisarHallazgo(finding.id, review, OPERADOR);
  assert.equal(repeated.historial_revision.length, 1);
  subject.advance(500);
  const resolved = await subject.store.revisarHallazgo(finding.id, { estado_revision: 'resuelto', comentario: 'Corregido y vuelto a probar.' }, OPERADOR);
  assert.equal(resolved.historial_revision.length, 2); assert.deepEqual(resolved.evidencia, finding.evidencia);
  assert.equal(resolved.historial_revision[0].operador, OPERADOR); assert.equal(resolved.estado_revision, 'resuelto');
});

test('consulta por tipo y campaña, o severidad y revisión, con los índices previstos', async () => {
  const subject = fixture(), camp = await iniciada(subject);
  const failed = await subject.store.registrarPrueba(pruebaInput(subject, camp, { resultado: 'fail' }), OPERADOR);
  const first = await subject.store.registrarHallazgo(hallazgoInput(camp, failed), OPERADOR);
  subject.advance(500);
  const second = await subject.store.registrarHallazgo(hallazgoInput(camp, failed, { clave: 'otro-error', tipo: 'error_tecnico', severidad: 'alta' }), OPERADOR);
  assert.deepEqual((await subject.store.consultarPorTipo({ tipo: 'perdida_contexto', campana_id: camp.id })).map(row => row.id), [first.id]);
  assert.deepEqual((await subject.store.consultarPorRevision({ severidad: 'alta', estado_revision: 'pendiente', limite: 10 })).map(row => row.id), [second.id]);
  assert.deepEqual(subject.queries[0], { name: COLECCIONES_CALIDAD.hallazgos, filters: [['tipo', 'perdida_contexto'], ['campana_id', camp.id]], order: ['creado_en', 'desc'], max: 100 });
  await assert.rejects(subject.store.consultarPorTipo({ tipo: 'desconocido' }), { status: 400 });
  await assert.rejects(subject.store.consultarPorRevision({ severidad: 'alta', estado_revision: 'pendiente', limite: 1000 }), { status: 400 });
});

test('una campaña interrumpida informa su duración real y no se declara completada', async () => {
  const subject = fixture(), camp = await iniciada(subject);
  subject.advance(60000);
  const interrupted = await subject.store.finalizarCampana(camp.id, { estado: 'interrumpida', motivo: 'La sesión de Chrome necesita atención.' }, OPERADOR);
  assert.equal(interrupted.estado, 'interrumpida'); assert.equal(interrupted.duracion_real_ms, 60000);
  await assert.rejects(subject.store.finalizarCampana(camp.id, {}, OPERADOR), { status: 409 });
});

test('rechaza pruebas futuras, evidencias no JSON, ciclos y falta de comportamiento esperado sin escribir registros', async () => {
  const subject = fixture(), camp = await iniciada(subject), before = subject.records.size;
  const invalid = [
    { resultado: 'fail', evidencia: { observado: 'Falló.' } },
    { finalizado_en: subject.now + 1 },
    { iniciado_en: subject.now - 1 },
    { session_ref: 'usuarios/persona' },
    { evidencia: { observado: undefined } },
    { evidencia: { dato: NaN } },
    { versiones_prompts: [{ id: 'PROMPT', revision: 0 }] },
  ];
  for (const item of invalid) await assert.rejects(subject.store.registrarPrueba(pruebaInput(subject, camp, item), OPERADOR), error => error.status === 400 || error.status === 409);
  const cyclic = {}; cyclic.otra = cyclic;
  assert.throws(() => enmascararEvidencia(cyclic), /sin ciclos/u);
  assert.throws(() => enmascararEvidencia({ contenido: 'x'.repeat(16001) }), /demasiado largo/u);
  assert.equal(subject.records.size, before);
});
