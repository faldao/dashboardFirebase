import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

let mobile, builder, prepareHttpRequest, createHandler0Demo;
try {
  mobile = await import('../lib/studio/mobile-tests.mjs');
  builder = await import('../lib/studio/simple-conversation-flows.mjs');
  ({ prepareHttpRequest } = await import('../lib/studio/http-api.mjs'));
  ({ createHandler0Demo } = await import('../lib/studio/handler0-demo.mjs'));
} catch (error) {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  const root = new URL('../../../../', import.meta.url);
  const load = async name => {
    const original = new URL(`lib/studio/${name}`, root);
    const source = (await fs.readFile(new URL(`../lib/studio/${name}`, import.meta.url), 'utf8'))
      .replace(/from (["'])(\.[^"']+)\1/gu, (_match, _quote, relative) => `from ${JSON.stringify(new URL(relative, original).href)}`);
    return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  };
  mobile = await load('mobile-tests.mjs'); builder = await load('simple-conversation-flows.mjs');
  ({ prepareHttpRequest } = await import(new URL('lib/studio/http-api.mjs', root)));
  ({ createHandler0Demo } = await import(new URL('lib/studio/handler0-demo.mjs', root)));
}
const { prepareMobileTest, prepareMobileExecution, createMobileTestStore } = mobile;
const ID = '02190433-baf6-4cc5-98b4-8b92750741a4';
const SESSION = `studio_${ID}_455c03a1-b646-4765-becf-6bc6ecef6df1`;
function simple() { return { ...prepareMobileTest(builder.createSimpleConversationWorkspace()), id: ID }; }
const values = () => ({ id_sesion: SESSION, mensaje_huesped: 'Hola, tengo una reserva.', respuesta_anterior: '', historial_conversacion: [{ role: 'user', content: 'Hola, tengo una reserva.' }], contexto: {} });
const configFor = (snapshot, suffix) => snapshot.flows.flatMap(flow => flow.apis).find(api => api.request.url.endsWith(suffix)).request;
const decode = prepared => JSON.parse(prepareHttpRequest(prepared.config, prepared.variables).body);

test('el helper de polling exige Consultas real dentro del snapshot y su sesión privada exacta',()=>{
  const snapshot=simple();assert.equal(mobile.validateMobileConsultasSession(snapshot,SESSION),SESSION);
  assert.throws(()=>mobile.validateMobileConsultasSession(snapshot,'otra-sesion'),/sesión/u);
  const previous={...prepareMobileTest(builder.createSimpleConversationWorkspace({version:3})),id:ID};
  assert.throws(()=>mobile.validateMobileConsultasSession(previous,SESSION),/no contiene/u);
  const altered=structuredClone(snapshot),flow=altered.flows.find(item=>item.id===builder.CONSULTAS_FLOW_ID);
  flow.apis[0].request.url='https://evil.example/api/consultas';
  assert.throws(()=>mobile.validateMobileConsultasSession(altered,SESSION),/no contiene/u);
});

for (const endpoint of ['inicioConversacion', 'datosUsuario', 'buscarReserva', 'reservaFutura', 'consultas', 'modificarReserva']) test(`el proxy admite ${endpoint} con cinco campos y la sesión española del snapshot`, () => {
  const snapshot = simple(), config = configFor(snapshot, endpoint), variables = values();
  const prepared = prepareMobileExecution(snapshot, config, variables), body = decode(prepared);
  assert.equal(prepared.endpoint, endpoint);
  assert.deepEqual(Object.keys(body), ['id_sesion', 'mensaje_huesped', 'respuesta_anterior', 'historial_conversacion', 'contexto']);
  assert.equal(body.id_sesion, SESSION);
  assert.equal(body.mensaje_huesped, variables.mensaje_huesped);
  assert.equal(Object.hasOwn(body, 'simulation'), false);
  assert.equal(Object.hasOwn(body, 'session_id'), false);
  assert.deepEqual(body.historial_conversacion, variables.historial_conversacion);
});

test('dobles llaves del huésped, contexto e historial conservan sus valores literales tras las dos resoluciones', () => {
  const snapshot = simple(), variables = values();
  variables.mensaje_huesped = 'El correo que uso contiene {{telefono}} y "comillas".';
  variables.respuesta_anterior = 'Leí {{mensaje_huesped}} como texto.';
  variables.contexto = { nombre_titular: 'Mariela {{telefono}}' };
  variables.historial_conversacion = [{ role: 'user', content: variables.mensaje_huesped }, { role: 'assistant', content: variables.respuesta_anterior }];
  variables.telefono = 'NO_REEMPLAZAR';
  for (const endpoint of ['inicioConversacion', 'datosUsuario', 'buscarReserva', 'reservaFutura', 'consultas', 'modificarReserva']) {
    const prepared = prepareMobileExecution(snapshot, configFor(snapshot, endpoint), variables), body = decode(prepared);
    assert.equal(body.mensaje_huesped, variables.mensaje_huesped);
    assert.equal(body.respuesta_anterior, variables.respuesta_anterior);
    assert.deepEqual(body.historial_conversacion, variables.historial_conversacion);
    assert.deepEqual(body.contexto, variables.contexto);
    assert.doesNotMatch(JSON.stringify(body), /NO_REEMPLAZAR/);
  }
});

test('la prueba rechaza sesiones de otra copia y nunca usa session_id inglés para reemplazar id_sesion inválido', () => {
  const snapshot = simple(), variables = values();
  for (const endpoint of ['datosUsuario', 'buscarReserva', 'reservaFutura', 'consultas', 'modificarReserva']) {
    const config = configFor(snapshot, endpoint);
    assert.throws(() => prepareMobileExecution(snapshot, config, { ...variables, id_sesion: 'real-session', session_id: SESSION }), /sesión de prueba válida/);
    assert.throws(() => prepareMobileExecution(snapshot, config, { ...variables, id_sesion: SESSION.replace(ID, '02190433-baf6-4cc5-98b4-8b92750741a5') }), /sesión de prueba válida/);
    assert.throws(() => prepareMobileExecution(snapshot, config, { ...variables, id_sesion: undefined, session_id: SESSION }), /sesión de prueba válida/);
  }
});

test('el cuerpo de un endpoint simple debe conservar exactamente la sesión validada', () => {
  const snapshot = simple(), config = configFor(snapshot, 'inicioConversacion');
  const fixed = { ...config, body: JSON.stringify({ id_sesion: SESSION.replace('455c03a1', '455c03a2'), mensaje_huesped: '{{mensaje_huesped}}', respuesta_anterior: '', historial_conversacion: [], contexto: {} }) };
  snapshot.genericApis.push({ id: 'fixed-config', request: fixed });
  assert.throws(() => prepareMobileExecution(snapshot, fixed, values()), /conservar el identificador/);
  assert.throws(() => prepareMobileExecution(snapshot, { ...config, url: 'https://evil.example/api/inicioConversacion' }, values()), /no pertenece/);
  const unsupported = { ...config, url: 'https://viproomertest5.vercel.app/api/cancelReservation' };
  snapshot.genericApis.push({ id: 'unsupported', request: unsupported });
  assert.throws(() => prepareMobileExecution(snapshot, unsupported, { ...values(), session_id: SESSION }), /modo de prueba seguro/);
});

test('los enlaces anteriores siguen validando session_id y forzando simulation', () => {
  const flow = createHandler0Demo();
  const snapshot = { ...prepareMobileTest({ flowId: flow.id, flows: [flow], genericApis: [] }), id: ID };
  const config = snapshot.flows[0].apis.find(api => api.request.url.endsWith('/api/entryPoint')).request;
  const variables = { session_id: SESSION, user_message: 'Hola {{telefono}}' };
  const body = decode(prepareMobileExecution(snapshot, config, variables));
  assert.equal(body.session_id, SESSION); assert.equal(body.simulation, true); assert.equal(body.user_message, variables.user_message);
  assert.throws(() => prepareMobileExecution(snapshot, config, { ...variables, session_id: undefined, id_sesion: SESSION }), /sesión de prueba válida/);
});

test('el default simple usa otro identificador y preserva la copia privada anterior para comparar', async () => {
  const records = new Map();
  const collection = { doc: id => ({ create: async data => { if (records.has(id)) throw Object.assign(new Error(), { code: 6 }); records.set(id, structuredClone(data)); },
    get: async () => ({ exists: records.has(id), data: () => records.get(id) }) }) };
  const common = { now: () => Date.parse('2026-11-20T12:00:00Z') }, key = Buffer.alloc(32, 7);
  const oldStore = createMobileTestStore(collection, key, { ...common, createDefault: () => { const flow = createHandler0Demo(); return { flowId: flow.id, flows: [flow], genericApis: [] }; } });
  const initialStore = createMobileTestStore(collection, key, { ...common, createDefault: () => builder.createSimpleConversationWorkspace({ version: 1 }), defaultVersion: 'inicio-datos-simple-v1' });
  const searchStore = createMobileTestStore(collection, key, { ...common, createDefault: () => builder.createSimpleConversationWorkspace({ version: 2 }), defaultVersion: 'inicio-datos-busqueda-simple-v2' });
  const futureStore = createMobileTestStore(collection, key, { ...common, createDefault: () => builder.createSimpleConversationWorkspace({version:3}), defaultVersion: 'inicio-datos-busqueda-futura-simple-v3' });
  const previousSimpleStore = createMobileTestStore(collection, key, { ...common, createDefault: () => builder.createSimpleConversationWorkspace({version:4}), defaultVersion: 'consultas-simple-v4' });
  const simpleStore = createMobileTestStore(collection, key, { ...common, createDefault: builder.createSimpleConversationWorkspace, defaultVersion: 'nueva-reserva-comercial-v5' });
  const old = await oldStore.default('operator'), previous = await initialStore.default('operator'), withSearch = await searchStore.default('operator'), withFuture = await futureStore.default('operator'), previousSimple = await previousSimpleStore.default('operator'), next = await simpleStore.default('operator');
  assert.notEqual(old.id, next.id);
  assert.notEqual(previous.id, next.id);
  assert.notEqual(withSearch.id, next.id);
  assert.notEqual(withFuture.id,next.id);
  assert.notEqual(previousSimple.id,next.id);
  assert.equal((await oldStore.load(old.id, 'operator')).name, 'Probar entryPoint y HANDLER0');
  assert.equal((await simpleStore.load(previous.id, 'operator')).flows.length, 2);
  assert.equal((await simpleStore.load(withSearch.id, 'operator')).flows.length, 3);
  assert.equal((await simpleStore.load(withFuture.id, 'operator')).flows.length,12);
  assert.equal(next.name, 'Inicio conversación');
  assert.equal((await simpleStore.load(previousSimple.id,'operator')).flows.length,8);
  assert.equal(next.flows.length, 12);
  assert.ok(next.flows.some(flow=>flow.id===builder.CONSULTAS_FLOW_ID));
  assert.equal(next.flows.some(flow=>flow.id===builder.IN_HOUSE_GUEST_FLOW_ID),false,'El stub archivado no se copia al enlace nuevo');
  assert.equal((await simpleStore.default('operator')).id, next.id);
  assert.equal(records.size, 6);
  await assert.rejects(simpleStore.load(next.id, 'other-operator'), { status: 404 });
});
