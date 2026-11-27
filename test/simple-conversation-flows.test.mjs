import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

let helpers, validateFlow, simulateFlow, prepareHttpRequest, publishFlowVersion;
try {
  helpers = await import('../lib/studio/simple-conversation-flows.mjs');
  ({ validateFlow } = await import('../lib/studio/flow-model.mjs'));
  ({ simulateFlow } = await import('../lib/studio/flow-preview.mjs'));
  ({ prepareHttpRequest } = await import('../lib/studio/http-api.mjs'));
  ({ publishFlowVersion } = await import('../lib/studio/flow-versions.mjs'));
} catch (error) {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  const root = new URL('../../../../', import.meta.url);
  const original = new URL('lib/studio/simple-conversation-flows.mjs', root);
  const source = (await fs.readFile(new URL('../lib/studio/simple-conversation-flows.mjs', import.meta.url), 'utf8'))
    .replace(/from (["'])(\.[^"']+)\1/gu, (_match, _quote, relative) => `from ${JSON.stringify(new URL(relative, original).href)}`);
  helpers = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  ({ validateFlow } = await import(new URL('lib/studio/flow-model.mjs', root)));
  ({ simulateFlow } = await import(new URL('lib/studio/flow-preview.mjs', root)));
  ({ prepareHttpRequest } = await import(new URL('lib/studio/http-api.mjs', root)));
  ({ publishFlowVersion } = await import(new URL('lib/studio/flow-versions.mjs', root)));
}
const { createSimpleConversationWorkspace, ensureSimpleConversationWorkspace, INITIAL_CONVERSATION_FLOW_ID, USER_DATA_FLOW_ID, RESERVATION_SEARCH_FLOW_ID,
  FUTURE_RESERVATION_FLOW_ID, FUTURE_RESERVATION_DESTINATIONS, IN_HOUSE_GUEST_FLOW_ID, CONSULTAS_FLOW_ID } = helpers;
const SESSION = 'simple-conversation-studio-session';

function app(options) {
  const workspace = options?.workspace || createSimpleConversationWorkspace({ version: 4, ...options });
  const fixtures = {}, calls = [];
  const run = () => simulateFlow({ flow: workspace.flows[0], flows: workspace.flows, genericApis: [], stepInputHistory: fixtures, sessionId: SESSION });
  const save = (entry, value) => { const key = `${entry.flowId}:${entry.stepId}`; (fixtures[key] ||= []).push(value); };
  return { workspace, calls, run, send(message) { const result = run(), entry = result.trace.at(-1); assert.equal(entry.awaitingInput, 'reply'); save(entry, message); },
    drive(callback) {
      for (let index = 0; index < 20; index++) {
        const result = run(), entry = result.trace.at(-1);
        if (entry.awaitingInput !== 'http') return result;
        const flow = workspace.flows.find(item => item.id === entry.flowId);
        const definition = flow.apis.find(item => item.id === flow.steps.find(step => step.id === entry.stepId).operation);
        const prepared = prepareHttpRequest(definition.request, entry.inputs);
        const body = JSON.parse(prepared.body);
        const call = { path: new URL(prepared.url).pathname, body }; calls.push(call);
        assert.equal(body.id_sesion, SESSION);
        assert.deepEqual(Object.keys(body), ['id_sesion', 'mensaje_huesped', 'respuesta_anterior', 'historial_conversacion', 'contexto']);
        save(entry, { status: 200, body: callback(call), ok: true });
      }
      assert.fail('La prueba hizo un bucle sin recibir otro mensaje');
    },
  };
}
const answer = (body, intencion, respuesta, contexto = body.contexto) => ({ id_sesion: body.id_sesion, intencion, respuesta, contexto,
  historial_conversacion: [...body.historial_conversacion, { role: 'assistant', content: respuesta }] });
const visible = result => result.trace.filter(entry => entry.message).map(entry => entry.message);

test('la definición histórica v4 conserva cinco handlers, nueve flujos y cinco campos españoles', () => {
  const first = createSimpleConversationWorkspace({ version: 4 }), second = createSimpleConversationWorkspace({ version: 4 });
  assert.deepEqual(first, second);
  assert.equal(first.flows.length, 9);
  assert.equal(first.flowId, INITIAL_CONVERSATION_FLOW_ID);
  for (const flow of first.flows) {
    assert.equal(flow.status, flow.id === IN_HOUSE_GUEST_FLOW_ID ? 'inactive' : 'development');
    assert.deepEqual(validateFlow(flow, first.flows, []), []);
    assert.equal(flow.steps.filter(step => step.type === 'api').length, flow.apis.length);
    if (flow.apis.length) {
      assert.equal(flow.apis[0].outputs.length, 5);
      assert.deepEqual(flow.apis[0].outputs.map(item => item.name), ['id_sesion', 'intencion', 'respuesta', 'contexto', 'historial_conversacion']);
    }
    assert.doesNotMatch(JSON.stringify(flow), /guestAssistance|identifyReservation|reservationGuest|phase|knowledge_resume/);
  }
  assert.equal(first.flows[2].id, RESERVATION_SEARCH_FLOW_ID);
  assert.equal(first.flows[2].apis[0].request.url, 'https://viproomertest5.vercel.app/api/buscarReserva');
  assert.equal(first.flows[2].apis[0].request.timeoutMs, 45000);
  assert.equal(first.flows[0].apis[0].request.timeoutMs, 20000);
  assert.equal(first.flows[1].apis[0].request.timeoutMs, 20000);
  assert.equal(first.flows[3].id, FUTURE_RESERVATION_FLOW_ID);
  assert.equal(first.flows[3].apis[0].request.url, 'https://viproomertest5.vercel.app/api/reservaFutura');
  assert.equal(first.flows[3].apis[0].request.timeoutMs, 20000);
});

test('instalar agrega trece definiciones y no toca borradores, versiones, APIs ni metadatos guardados', () => {
  const old = { id: 'original', name: 'Osvaldobot anterior', startStepId: 'old-step', steps: [{ id: 'old-step' }], versions: [{ number: 1, snapshot: { sample: true } }], productionVersion: 1 };
  const workspace = { flows: [old], genericApis: [{ id: 'api-anterior', request: { url: 'https://example.com' } }], studioMigrations: { previous: { appliedAt: 10 } } };
  const before = structuredClone(workspace);
  const installed = ensureSimpleConversationWorkspace(workspace);
  assert.equal(installed.changed, true); assert.deepEqual(installed.warnings, []); assert.deepEqual(workspace, before);
  assert.equal(installed.workspace.flows.length, 14); assert.equal(installed.workspace.flows[13], old);
  assert.equal(installed.workspace.genericApis, workspace.genericApis);
  assert.equal(installed.workspace.studioMigrations, workspace.studioMigrations);
  const changedByOperator = { ...installed.workspace, flows: installed.workspace.flows.map(flow => flow.id === USER_DATA_FLOW_ID ? { ...flow, name: 'Mis datos personalizados' } : flow) };
  const repeat = ensureSimpleConversationWorkspace(changedByOperator);
  assert.equal(repeat.changed, false); assert.equal(repeat.workspace, changedByOperator);
});

test('la actualización de Datos v1 enlaza Buscar sin pisar el nombre, estado ni versiones publicadas', () => {
  const initial = createSimpleConversationWorkspace({ version: 1 });
  initial.flows[1] = publishFlowVersion({ ...initial.flows[1], name: 'Mis datos', status: 'production' }, { now: 1 });
  const before = structuredClone(initial), previous = initial.flows[1];
  const updated = ensureSimpleConversationWorkspace(initial, { now: 2 });
  assert.equal(updated.changed, true); assert.equal(updated.linked, true); assert.deepEqual(updated.warnings, []);
  assert.deepEqual(initial, before);
  assert.deepEqual(updated.workspace.flows[0].versions[0].snapshot.steps,initial.flows[0].steps);
  assert.equal(updated.workspace.flows[0].steps.some(step => step.name === 'Esperar: derivación pendiente' || step.name === 'Conversar sobre el alcance y esperar'), false);
  const datos = updated.workspace.flows.find(flow => flow.id === USER_DATA_FLOW_ID);
  assert.equal(datos.name, 'Mis datos'); assert.equal(datos.status, 'production');
  assert.equal(datos.productionVersion, previous.productionVersion);
  assert.deepEqual(datos.versions, previous.versions);
  const route = datos.steps.find(step => step.id === datos.startStepId).conditions.find(item => item.value === 'datos_confirmados');
  assert.equal(route.nextStepId, `flow:${RESERVATION_SEARCH_FLOW_ID}`);
  assert.equal(datos.steps.some(step => step.name === 'Finalizar: búsqueda de reserva pendiente'), false);
  assert.deepEqual(validateFlow(datos, updated.workspace.flows, []), []);
  const restored = { ...updated.workspace, flows: updated.workspace.flows.map(flow => flow.id === datos.id ? previous : flow) };
  assert.equal(ensureSimpleConversationWorkspace(restored).workspace, restored);
});

test('antes de cambiar un borrador original guarda su versión y preserva los flujos ajenos', () => {
  const original = createSimpleConversationWorkspace({ version: 1 });
  const legacy = { id: 'legacy', name: 'Osvaldobot anterior', steps: [{ id: 'old' }], versions: [{ number: 1, snapshot: { id: 'old' } }] };
  original.flows.push(legacy);
  const updated = ensureSimpleConversationWorkspace(original, { now: 42 });
  const datos = updated.workspace.flows.find(flow => flow.id === USER_DATA_FLOW_ID);
  assert.equal(datos.versions.length, 1); assert.equal(datos.versions[0].savedAt, 42);
  assert.equal(datos.versions[0].snapshot.steps.some(step => step.name === 'Finalizar: búsqueda de reserva pendiente'), true);
  assert.equal(updated.workspace.flows.find(flow => flow.id === legacy.id), legacy);
});

test('un Datos personalizado conserva cada campo y obtiene Buscar sin enlace automático', () => {
  const original = createSimpleConversationWorkspace({ version: 1 });
  original.flows[1].steps[0].httpInputs[0].value = 'mi identificador personalizado';
  const customized = original.flows[1], before = structuredClone(original);
  const updated = ensureSimpleConversationWorkspace(original);
  assert.equal(updated.changed, true); assert.equal(updated.linked, false); assert.ok(updated.warnings.length);
  assert.equal(updated.workspace.flows.find(flow => flow.id === customized.id), customized);
  assert.deepEqual(original, before); assert.ok(updated.workspace.flows.some(flow => flow.id === RESERVATION_SEARCH_FLOW_ID));
});

test('Buscar v2 original guarda una versión y enlaza Reserva futura; restaurar el borrador conserva su diseño', () => {
  const original = createSimpleConversationWorkspace({ version: 2 }), before = structuredClone(original);
  const updated = ensureSimpleConversationWorkspace(original, { now: 44 });
  assert.equal(updated.changed, true); assert.equal(updated.linked, true); assert.deepEqual(updated.warnings, []);
  assert.deepEqual(original, before);
  const search = updated.workspace.flows.find(flow => flow.id === RESERVATION_SEARCH_FLOW_ID);
  assert.equal(search.versions.length, 1); assert.equal(search.versions[0].savedAt, 44);
  assert.equal(search.versions[0].snapshot.steps.some(step => step.name === 'Reserva identificada'), true);
  assert.equal(search.steps.some(step => step.name === 'Reserva identificada'), false);
  assert.equal(search.steps[0].conditions.find(item => item.value === 'reserva_identificada').nextStepId, `flow:${FUTURE_RESERVATION_FLOW_ID}`);
  const restored = { ...updated.workspace, flows: updated.workspace.flows.map(flow => flow.id === search.id ? original.flows[2] : flow) };
  assert.equal(ensureSimpleConversationWorkspace(restored).workspace, restored);
});

test('Buscar personalizado conserva configuración y versiones y recibe destinos para enlazarlos manualmente', () => {
  const original = createSimpleConversationWorkspace({ version: 2 });
  original.flows[2].steps[0].httpInputs[0].value = 'identificador personalizado';
  const customized = original.flows[2], before = structuredClone(original);
  const updated = ensureSimpleConversationWorkspace(original);
  assert.equal(updated.changed, true); assert.equal(updated.linked, false); assert.ok(updated.warnings.length);
  assert.equal(updated.workspace.flows.find(flow => flow.id === customized.id), customized);
  assert.deepEqual(original, before);
  assert.equal(updated.workspace.flows.length, 17);
  assert.ok(updated.workspace.flows.some(flow => flow.id === FUTURE_RESERVATION_FLOW_ID));
});

test('no duplica una instalación parcial ni pisa identificadores de otros flujos', () => {
  const created = createSimpleConversationWorkspace();
  const partial = { flows: [created.flows[0]], genericApis: [] };
  const result = ensureSimpleConversationWorkspace(partial);
  assert.equal(result.changed, false); assert.equal(result.workspace, partial); assert.ok(result.warnings.length);
  const collision = { flows: [{ id: INITIAL_CONVERSATION_FLOW_ID, name: 'Otro diseño', steps: [] }], genericApis: [] };
  const stopped = ensureSimpleConversationWorkspace(collision);
  assert.equal(stopped.changed, false); assert.equal(stopped.workspace, collision); assert.ok(stopped.warnings.length);
  const incomplete = { ...created, flows: created.flows.filter(flow => flow.id !== RESERVATION_SEARCH_FLOW_ID) };
  const preserved = ensureSimpleConversationWorkspace(incomplete);
  assert.equal(preserved.changed, false); assert.equal(preserved.workspace, incomplete); assert.ok(preserved.warnings.length);
});

test('Inicio itera y transfiere a Datos conservando sesión e historial sólo de mensajes visibles', () => {
  const subject = app();
  const initial = subject.run(); assert.equal(initial.trace.at(-1).awaitingInput, 'reply');
  assert.equal(subject.calls.length, 0);
  subject.send('hola');
  const greeted = subject.drive(({ body }) => answer(body, 'sin_definir', 'Hola. ¿En qué puedo ayudarte?'));
  assert.equal(greeted.trace.at(-1).message, 'Hola. ¿En qué puedo ayudarte?');
  subject.send('tengo una reserva');
  const routed = subject.drive(({ path, body }) => {
    if (path === '/api/inicioConversacion') return answer(body, 'identificar_reserva', 'RESULTADO INTERNO NO MOSTRADO', { intencion_inicial: 'identificar_reserva' });
    assert.equal(path, '/api/datosUsuario');
    assert.equal(body.respuesta_anterior, 'Hola. ¿En qué puedo ayudarte?');
    assert.deepEqual(body.historial_conversacion, [{ role: 'user', content: 'hola' }, { role: 'assistant', content: 'Hola. ¿En qué puedo ayudarte?' }, { role: 'user', content: 'tengo una reserva' }]);
    assert.equal(body.contexto.intencion_inicial, 'identificar_reserva');
    return answer(body, 'continuar', '¿A nombre de quién está la reserva?');
  });
  assert.equal(routed.trace.at(-1).flowId, USER_DATA_FLOW_ID);
  assert.equal(routed.trace.at(-1).message, '¿A nombre de quién está la reserva?');
  assert.equal(routed.variables.session_id, SESSION);
  assert.equal(routed.variables.id_sesion, SESSION);
  assert.equal(visible(routed).some(message => message.includes('RESULTADO INTERNO')), false);
  assert.equal(routed.variables.conversation_history.filter(item => item.content === 'tengo una reserva').length, 1);
});

test('volver atrás muestra la respuesta y espera en Inicio sin reenviar el mensaje anterior', () => {
  const subject = app();
  const callback = ({ path, body }) => path === '/api/inicioConversacion'
    ? answer(body, 'identificar_reserva', 'INTERNO', { ...body.contexto, intencion_inicial: 'identificar_reserva' })
    : answer(body, body.mensaje_huesped === 'volver' ? 'volver_atras' : 'continuar', body.mensaje_huesped === 'volver' ? 'Volvemos al inicio. ¿Qué necesitás?' : '¿Quién es el titular?', { ...body.contexto, nombre_titular: 'Mariela' });
  subject.send('tengo una reserva'); subject.drive(callback);
  const before = subject.calls.length;
  subject.send('volver'); const back = subject.drive(callback);
  assert.equal(subject.calls.length, before + 1);
  assert.equal(back.trace.at(-1).flowId, INITIAL_CONVERSATION_FLOW_ID);
  assert.equal(back.trace.at(-1).awaitingInput, 'reply');
  assert.equal(back.variables.contexto.nombre_titular, 'Mariela');
  assert.equal(visible(back).at(-1), 'Volvemos al inicio. ¿Qué necesitás?');
  subject.send('quiero consultar otra reserva'); const again = subject.drive(callback);
  assert.equal(again.trace.at(-1).flowId, USER_DATA_FLOW_ID);
  assert.equal(again.trace.at(-1).awaitingInput, 'reply');
});

test('Datos y Buscar derivan directamente a Reserva futura, sin cierres ocultos ni importación', () => {
  const subject = app();
  const callback = ({ path, body }) => {
    if (path === '/api/inicioConversacion') return answer(body, 'identificar_reserva', 'INTERNO', { intencion_inicial: 'identificar_reserva' });
    if (path === '/api/buscarReserva') {
      assert.equal(body.contexto.nombre_titular, 'Mariela Pérez');
      assert.equal(body.contexto.telefono, '+5491112345678');
      assert.equal(body.contexto.correo, 'mariela@example.com');
      assert.equal(body.historial_conversacion.some(item => item.content.includes('búsqueda queda pendiente')), false);
      return body.mensaje_huesped === '26/11/2026'
        ? answer(body, 'reserva_identificada', '', { ...body.contexto, fecha_ingreso: '2026-11-26', reserva: { id: 'reserva1', id_wubook: '1', propiedad_id: 'lodge', propiedad_nombre: 'Arelauquen', fecha_ingreso: '2026-11-26', fecha_salida: '2026-11-30', unidades: [] } })
        : answer(body, 'continuar', 'Mariela, ¿para qué fecha es el ingreso?');
    }
    if (path === '/api/reservaFutura') {
      assert.equal(body.contexto.reserva.propiedad_nombre, 'Arelauquen');
      assert.equal(body.historial_conversacion.some(item => item.content.includes('identifiqué tu reserva')), false);
      return answer(body, 'sin_definir', 'Mariela, ya tengo identificada tu reserva en Arelauquen. ¿Qué necesitás consultar?');
    }
    const context = { ...body.contexto };
    if (body.mensaje_huesped === 'Mariela Pérez') context.nombre_titular = 'Mariela Pérez';
    if (body.mensaje_huesped === '+5491112345678') context.telefono = '+5491112345678';
    if (body.mensaje_huesped === 'mariela@example.com') context.correo = 'mariela@example.com';
    return answer(body, body.mensaje_huesped === 'sí, esos datos' ? 'datos_confirmados' : 'continuar', body.mensaje_huesped === 'sí, esos datos' ? '' : body.mensaje_huesped === 'mariela@example.com' ? '¿Confirmás esos tres datos?' : 'Continuamos con tus datos.', context);
  };
  for (const message of ['tengo una reserva', 'Mariela Pérez', '+5491112345678', 'mariela@example.com']) { subject.send(message); assert.equal(subject.drive(callback).status, 'awaiting_input'); }
  subject.send('sí, esos datos'); const waiting = subject.drive(callback);
  assert.equal(waiting.status, 'awaiting_input'); assert.equal(waiting.trace.at(-1).flowId, RESERVATION_SEARCH_FLOW_ID);
  assert.equal(visible(waiting).at(-1), 'Mariela, ¿para qué fecha es el ingreso?');
  subject.send('26/11/2026'); const result = subject.drive(callback);
  assert.equal(result.status, 'awaiting_input');
  assert.equal(result.trace.at(-1).flowId, FUTURE_RESERVATION_FLOW_ID);
  assert.equal(result.trace.at(-1).message, 'Mariela, ya tengo identificada tu reserva en Arelauquen. ¿Qué necesitás consultar?');
  assert.equal(result.variables.contexto.reserva.propiedad_nombre, 'Arelauquen');
  assert.equal(result.variables.contexto.correo, 'mariela@example.com');
  assert.ok(subject.calls.every(call => ['/api/inicioConversacion', '/api/datosUsuario', '/api/buscarReserva', '/api/reservaFutura'].includes(call.path)));
  assert.equal(result.variables.session_id, SESSION);
  assert.equal(result.variables.user_message, '26/11/2026');
});

function futureApp() {
  const subject = app({version:3});
  const context = { nombre_titular: 'Mariela Pérez', telefono: '+5491112345678', correo: 'mariela@example.com',
    reserva: { id: 'reserva1', id_wubook: '1', propiedad_id: 'lodge', propiedad_nombre: 'Arelauquen Modern Lodge', fecha_ingreso: '2026-11-26', fecha_salida: '2026-11-30', unidades: [{ id: 'casa1', nombre: 'Casa Lago', codigo: 'CL' }] } };
  const callback = ({ path, body }) => {
    if (path === '/api/inicioConversacion') return answer(body, 'identificar_reserva', '', context);
    if (path === '/api/datosUsuario') return answer(body, 'datos_confirmados', '', context);
    if (path === '/api/buscarReserva') return body.mensaje_huesped === 'corregir fecha'
      ? answer(body, 'continuar', '¿Para qué fecha es el ingreso?', context) : answer(body, 'reserva_identificada', '', context);
    assert.equal(path, '/api/reservaFutura');
    if (body.mensaje_huesped === 'volver') return answer(body, 'volver_atras', 'Conservo tu reserva. ¿Qué dato querés revisar?');
    if (body.mensaje_huesped === 'ya estoy alojada') return answer(body, 'asistencia_estadia', '');
    if (FUTURE_RESERVATION_DESTINATIONS.some(target => target.intention === body.mensaje_huesped)) return answer(body, body.mensaje_huesped, '');
    return answer(body, 'sin_definir', 'Mariela, ¿qué necesitás sobre tu reserva?');
  };
  subject.send('tengo una reserva'); subject.drive(callback);
  return { ...subject, callback, context };
}

test('las siete rutas visibles conservan contexto y vuelven a Futura con un solo mensaje por destino', () => {
  const subject = futureApp();
  const beforeSearch = subject.calls.filter(call => call.path === '/api/buscarReserva').length;
  for (const target of FUTURE_RESERVATION_DESTINATIONS) {
    const before = subject.calls.length;
    subject.send(target.intention); const result = subject.drive(subject.callback);
    assert.equal(subject.calls.length, before + 1); assert.equal(subject.calls.at(-1).path, '/api/reservaFutura');
    assert.equal(result.trace.at(-1).flowId, target.id); assert.equal(result.trace.at(-1).awaitingInput, 'reply');
    assert.equal(result.trace.at(-1).nextStepId, undefined);
    assert.deepEqual(result.variables.contexto, subject.context); assert.equal(result.variables.session_id, SESSION);
    assert.equal(result.variables.conversation_history.filter(item => item.role === 'user' && item.content === target.intention).length, 1);
    assert.doesNotMatch(result.trace.at(-1).message, /\b(?:import[eé]|actualic[eé]|cancel[eé]|envi[eé]|solicit[eé])\b/iu);
    if (target.intention === 'consultar_reserva') assert.match(result.trace.at(-1).message, /Arelauquen Modern Lodge.*2026-11-26.*2026-11-30/u);
  }
  assert.equal(subject.calls.filter(call => call.path === '/api/buscarReserva').length, beforeSearch);
});

test('asistencia de huésped alojado tiene su destino pendiente y vuelve a Futura sin perder la reserva', () => {
  const subject = futureApp();
  subject.send('ya estoy alojada'); const result = subject.drive(subject.callback);
  assert.equal(result.trace.at(-1).flowId, IN_HOUSE_GUEST_FLOW_ID);
  assert.match(result.trace.at(-1).message, /pendiente/u); assert.deepEqual(result.variables.contexto, subject.context);
  subject.send('consultar_reserva'); const again = subject.drive(subject.callback);
  assert.equal(again.trace.at(-1).flowId, FUTURE_RESERVATION_DESTINATIONS[0].id);
  assert.equal(subject.calls.at(-1).path, '/api/reservaFutura');
});

test('volver de Futura a Buscar espera un mensaje y no reprocesa el pedido de volver', () => {
  const subject = futureApp(), before = subject.calls.length;
  subject.send('volver'); const back = subject.drive(subject.callback);
  assert.equal(subject.calls.length, before + 1); assert.equal(back.trace.at(-1).flowId, FUTURE_RESERVATION_FLOW_ID);
  assert.equal(back.trace.at(-1).awaitingInput, 'reply'); assert.deepEqual(back.variables.contexto, subject.context);
  subject.send('corregir fecha'); const corrected = subject.drive(subject.callback);
  assert.equal(subject.calls.length, before + 2); assert.equal(subject.calls.at(-1).path, '/api/buscarReserva');
  assert.equal(corrected.trace.at(-1).flowId, RESERVATION_SEARCH_FLOW_ID);
});

for (const [intention, destination] of [['volver_atras', USER_DATA_FLOW_ID], ['cambiar_intencion', INITIAL_CONVERSATION_FLOW_ID]]) {
  test(`Buscar: ${intention} espera el siguiente mensaje antes de entrar al destino`, () => {
    const subject = app();
    const callback = ({ path, body }) => {
      if (path === '/api/inicioConversacion') return answer(body, 'identificar_reserva', '', { ...body.contexto, nombre_titular: 'Mariela' });
      if (path === '/api/datosUsuario') return answer(body, body.mensaje_huesped === 'corregimos' ? 'continuar' : 'datos_confirmados', body.mensaje_huesped === 'corregimos' ? '¿Qué dato corregimos?' : '');
      return answer(body, body.mensaje_huesped === 'volver' ? intention : 'continuar', body.mensaje_huesped === 'volver' ? 'Conservo tus datos. ¿Cómo seguimos?' : '¿Para qué fecha es el ingreso?');
    };
    subject.send('tengo una reserva'); subject.drive(callback);
    const before = subject.calls.length;
    subject.send('volver'); const back = subject.drive(callback);
    assert.equal(subject.calls.length, before + 1);
    assert.equal(back.trace.at(-1).flowId, intention === 'cambiar_intencion' ? INITIAL_CONVERSATION_FLOW_ID : RESERVATION_SEARCH_FLOW_ID);
    assert.equal(back.trace.at(-1).awaitingInput, 'reply'); assert.equal(back.variables.contexto.nombre_titular, 'Mariela');
    assert.equal(visible(back).filter(message => message === 'Conservo tus datos. ¿Cómo seguimos?').length, 1);
    subject.send('corregimos'); const next = subject.drive(callback);
    assert.equal(subject.calls[before + 1].path, destination === USER_DATA_FLOW_ID ? '/api/datosUsuario' : '/api/inicioConversacion');
    assert.equal(subject.calls[before + 1].body.mensaje_huesped, 'corregimos');
    assert.equal(subject.calls[before + 1].body.id_sesion, SESSION);
    assert.equal(next.variables.conversation_history.filter(message => message.role === 'user' && message.content === 'corregimos').length, 1);
  });
}

for (const intention of ['nueva_reserva']) test(`v4: ${intention} muestra la respuesta conversacional de alcance sin añadir otro aviso fijo`, () => {
  const subject = app({ version: 4 }); subject.send('quiero consultar');
  const reply='Esta atención todavía no está disponible. Puedo ayudarte a revisar una reserva existente.';
  const result = subject.drive(({ path, body }) => { assert.equal(path, '/api/inicioConversacion'); return answer(body, intention, reply); });
  assert.equal(result.trace.at(-1).message, reply);
  assert.equal(result.trace.at(-1).awaitingInput, 'reply');
  assert.equal(subject.calls.length, 1);
  subject.send('Soy Mariela y estoy en la casa 6');
  const second=subject.drive(({path,body})=>{assert.equal(path,'/api/inicioConversacion');assert.equal(body.mensaje_huesped,'Soy Mariela y estoy en la casa 6');return answer(body,intention,'Entiendo, Mariela. ¿Querés consultar una reserva existente?');});
  assert.equal(second.trace.at(-1).message,'Entiendo, Mariela. ¿Querés consultar una reserva existente?');
  assert.equal(visible(second).filter(message=>message===reply).length,1);
  assert.equal(second.variables.session_id,SESSION);assert.equal(subject.calls.length,2);
  subject.send('Quiero revisar una reserva que ya tengo');
  const changed=subject.drive(({path,body})=>path==='/api/inicioConversacion'?answer(body,'identificar_reserva',''):answer(body,'continuar','¿La reserva está a tu nombre, Mariela?'));
  assert.equal(changed.trace.at(-1).flowId,USER_DATA_FLOW_ID);assert.equal(changed.trace.at(-1).awaitingInput,'reply');
});

test('corregir Inicio reconocido guarda su versión anterior y no toca publicados ni borradores personalizados',()=>{
  const legacy=createSimpleConversationWorkspace({version:3});
  const current=createSimpleConversationWorkspace();
  const previous={...legacy.flows.find(flow=>flow.id===INITIAL_CONVERSATION_FLOW_ID),simpleConversationVersion:4,name:'Osvaldobot'};
  const published=publishFlowVersion({...previous,status:'production'},{now:1});
  const workspace={...current,flows:current.flows.map(flow=>flow.id===INITIAL_CONVERSATION_FLOW_ID?published:flow)};
  const before=structuredClone(workspace),updated=ensureSimpleConversationWorkspace(workspace,{now:99});
  assert.equal(updated.changed,true);assert.deepEqual(workspace,before);
  const next=updated.workspace.flows.find(flow=>flow.id===INITIAL_CONVERSATION_FLOW_ID);
  assert.equal(next.name,'Osvaldobot');assert.equal(next.productionVersion,published.productionVersion);
  assert.deepEqual(next.versions,published.versions);
  assert.match(next.versions[0].snapshot.steps.find(step=>step.name==='Esperar: derivación pendiente').message,/derivación queda pendiente/u);
  assert.equal(next.steps.find(step=>step.name==='Conversar sobre el alcance y esperar').message,'{{respuesta}}');
  assert.equal(ensureSimpleConversationWorkspace(updated.workspace).workspace,updated.workspace);
  const restored={...updated.workspace,flows:updated.workspace.flows.map(flow=>flow.id===INITIAL_CONVERSATION_FLOW_ID?published:flow)};
  assert.equal(ensureSimpleConversationWorkspace(restored).workspace,restored);
  const custom={...before,flows:before.flows.map(flow=>flow.id===INITIAL_CONVERSATION_FLOW_ID?{...flow,steps:flow.steps.map((step,index)=>index===3?{...step,message:'Mi respuesta personalizada'}:step)}:flow)};
  const preserved=ensureSimpleConversationWorkspace(custom,{now:100});
  assert.equal(preserved.changed,true);assert.deepEqual(preserved.warnings,[]);
  const customInitial=preserved.workspace.flows.find(flow=>flow.id===INITIAL_CONVERSATION_FLOW_ID);
  assert.equal(customInitial.steps[3].message,'Mi respuesta personalizada');
  assert.equal(customInitial.steps[1].conditions.find(item=>item.value==='asistencia_estadia').nextStepId,`flow:${USER_DATA_FLOW_ID}`);
});

test('asistencia durante estadía identifica la reserva y consulta al anfitrión en la misma sesión, luego sigue ayudando',()=>{
  const subject=app(),message='Ya estoy en Casa 1. No puedo conectarme al wifi.';
  const context={intencion_inicial:'asistencia_estadia',nombre_usuario:'Miguel Poliche',nombre_titular:'Miguel Poliche',
    reserva:{id:'r-estadia',propiedad_id:'lodge',propiedad_nombre:'Arelauquen',fecha_ingreso:'2026-11-20',fecha_salida:'2026-11-23',cantidad_personas:5,unidades:[{id:'casa1',nombre:'Casa 1'}]}};
  const pending={id:'wifi-pendiente',tema:'wifi',estado:'esperando_anfitrion'};
  let current=context;
  const callback=({path,body})=>{
    assert.equal(body.id_sesion,SESSION);
    assert.equal(body.contexto.intencion_inicial||'asistencia_estadia','asistencia_estadia');
    if(path==='/api/inicioConversacion')return answer(body,'asistencia_estadia','INTERNO NO MOSTRAR',current);
    if(path==='/api/datosUsuario')return answer(body,'datos_confirmados','',current);
    if(path==='/api/buscarReserva')return answer(body,'reserva_identificada','',current);
    if(path==='/api/reservaFutura')return answer(body,'asistencia_estadia','',current);
    assert.equal(path,'/api/consultas');
    assert.equal(body.contexto.reserva.id,'r-estadia');
    if(body.mensaje_huesped===message){current={...current,consulta:pending};return answer(body,'esperando_anfitrion','Voy a confirmar la clave de wifi con el anfitrión. Mientras tanto, puedo seguir ayudándote.',current);}
    assert.equal(body.contexto.consulta.estado,'esperando_anfitrion');
    return answer(body,'respondida','En tu reserva figuran 5 personas.',current);
  };
  subject.send(message);const result=subject.drive(callback);
  assert.deepEqual(subject.calls.map(call=>call.path),['/api/inicioConversacion','/api/datosUsuario','/api/buscarReserva','/api/reservaFutura','/api/consultas']);
  assert.ok(subject.calls.every(call=>call.body.mensaje_huesped===message));
  assert.equal(result.trace.at(-1).flowId,CONSULTAS_FLOW_ID);assert.equal(result.trace.at(-1).awaitingInput,'reply');
  assert.equal(result.variables.session_id,SESSION);assert.equal(result.variables.contexto.consulta.estado,'esperando_anfitrion');
  assert.equal(result.variables.conversation_history.filter(turn=>turn.role==='user'&&turn.content===message).length,1);
  assert.equal(visible(result).some(text=>/INTERNO|versión de prueba|contactar.*alojamiento/iu.test(text)),false);
  subject.send('Mientras tanto, ¿cuántas personas figuran?');const continued=subject.drive(callback);
  assert.equal(subject.calls.length,6);assert.equal(subject.calls.at(-1).path,'/api/consultas');
  assert.equal(continued.trace.at(-1).flowId,CONSULTAS_FLOW_ID);assert.equal(visible(continued).at(-1),'En tu reserva figuran 5 personas.');
  assert.equal(continued.variables.contexto.consulta.estado,'esperando_anfitrion');
});

test('actualizar el stub alojado guarda el borrador, conserva producción y no cambia otras rutas o APIs personalizadas',()=>{
  const current=createSimpleConversationWorkspace(),old=createSimpleConversationWorkspace({version:3});
  const legacyGuest=publishFlowVersion({...old.flows.find(flow=>flow.id===IN_HOUSE_GUEST_FLOW_ID),simpleConversationVersion:4,status:'production',name:'Mi huésped alojado'},{now:1});
  const legacyInitial={...old.flows.find(flow=>flow.id===INITIAL_CONVERSATION_FLOW_ID),simpleConversationVersion:4,name:'Mi recepción'};
  legacyInitial.apis[0].request.timeoutMs=12345;
  legacyInitial.steps[3].message='Mi prefijo personalizado\n\nEsta derivación queda pendiente en la versión de prueba.';
  const workspace={...current,flows:current.flows.map(flow=>flow.id===INITIAL_CONVERSATION_FLOW_ID?legacyInitial:flow.id===IN_HOUSE_GUEST_FLOW_ID?legacyGuest:flow)};
  const before=structuredClone(workspace),updated=ensureSimpleConversationWorkspace(workspace,{now:55});
  assert.deepEqual(workspace,before);assert.equal(updated.changed,true);assert.deepEqual(updated.warnings,[]);
  const initial=updated.workspace.flows.find(flow=>flow.id===INITIAL_CONVERSATION_FLOW_ID),guest=updated.workspace.flows.find(flow=>flow.id===IN_HOUSE_GUEST_FLOW_ID);
  assert.deepEqual(initial.apis,legacyInitial.apis);assert.equal(initial.name,'Mi recepción');assert.equal(initial.steps[3].message,'Mi prefijo personalizado');
  assert.deepEqual(initial.versions[0].snapshot.steps,legacyInitial.steps);
  assert.equal(guest.name,legacyGuest.name);assert.equal(guest.productionVersion,legacyGuest.productionVersion);assert.deepEqual(guest.versions,legacyGuest.versions);
  assert.equal(guest.status,'inactive');assert.deepEqual(guest.steps,legacyGuest.steps);assert.deepEqual(guest.apis,[]);
  assert.equal(updated.workspace.flows.find(flow=>flow.id===FUTURE_RESERVATION_FLOW_ID).steps[0].conditions.find(item=>item.value==='asistencia_estadia').nextStepId,`flow:${CONSULTAS_FLOW_ID}`);
  for(const flow of updated.workspace.flows)assert.deepEqual(validateFlow(flow,updated.workspace.flows,[]),[]);
  assert.equal(ensureSimpleConversationWorkspace(updated.workspace).workspace,updated.workspace);
});

test('Futura reúne consultas y aliases anteriores; cancelar deriva a Modificar sin ejecutar acciones', () => {
  const workspace=createSimpleConversationWorkspace();
  const future=workspace.flows.find(flow=>flow.id===FUTURE_RESERVATION_FLOW_ID);
  const routes=future.steps[0].conditions;
  for(const intention of ['consultar','consultar_reserva','preparar_ingreso','consultar_alojamiento'])assert.equal(routes.find(item=>item.value===intention).nextStepId,`flow:${CONSULTAS_FLOW_ID}`);
  assert.equal(routes.find(item=>item.value==='cancelar_reserva').nextStepId,routes.find(item=>item.value==='modificar_reserva').nextStepId);
  const consultas=workspace.flows.find(flow=>flow.id===CONSULTAS_FLOW_ID);
  assert.equal(consultas.apis[0].request.url,'https://viproomertest5.vercel.app/api/consultas');
  assert.equal(consultas.steps[0].preserveOutputsOnError,true);
  for(const intention of ['continuar','respondida','esperando_anfitrion'])assert.equal(consultas.steps[0].conditions.find(item=>item.value===intention).nextStepId,consultas.steps[0].defaultNextStepId);
});

test('la migración v3 guarda Futura y conserva destinos personalizados o publicados',()=>{
  const original=createSimpleConversationWorkspace({version:3});
  const retired=FUTURE_RESERVATION_DESTINATIONS;
  const published=publishFlowVersion({...original.flows.find(flow=>flow.id===retired[1].id),status:'production'},{now:1});
  const customized={...original.flows.find(flow=>flow.id===retired[2].id),name:'Mi alojamiento personalizado'};
  original.flows=original.flows.map(flow=>flow.id===published.id?published:flow.id===customized.id?customized:flow);
  const updated=ensureSimpleConversationWorkspace(original,{now:42});
  assert.equal(updated.changed,true);assert.equal(updated.linked,true);
  const future=updated.workspace.flows.find(flow=>flow.id===FUTURE_RESERVATION_FLOW_ID);
  assert.equal(future.versions.length,1);assert.equal(future.versions[0].savedAt,42);
  assert.equal(updated.workspace.flows.find(flow=>flow.id===retired[0].id).status,'inactive');
  assert.equal(updated.workspace.flows.find(flow=>flow.id===published.id),published);
  assert.equal(updated.workspace.flows.find(flow=>flow.id===customized.id),customized);
  assert.equal(updated.workspace.flows.length,17);
});

test('Consultas recibe el mensaje actual, espera respuesta o anfitrión y vuelve a Futura sin bucles',()=>{
  const subject=app(),context={nombre_titular:'Mariela',reserva:{id:'r',id_wubook:'1',propiedad_id:'p',propiedad_nombre:'Lodge',fecha_ingreso:'2026-11-26',fecha_salida:'2026-11-30',unidades:[]}};
  const callback=({path,body})=>{
    if(path==='/api/inicioConversacion')return answer(body,'identificar_reserva','',context);
    if(path==='/api/datosUsuario')return answer(body,'datos_confirmados','',context);
    if(path==='/api/buscarReserva')return answer(body,'reserva_identificada','',context);
    if(path==='/api/reservaFutura')return answer(body,body.mensaje_huesped==='consultar'?'consultar':body.mensaje_huesped==='modificar_reserva'?'modificar_reserva':'sin_definir',body.mensaje_huesped==='tengo reserva'?'¿Qué necesitás?':'',context);
    if(path==='/api/modificarReserva')return answer(body,'continuar','¿Qué cambio querés solicitar?',context);
    assert.equal(path,'/api/consultas');
    return answer(body,body.mensaje_huesped==='volver'?'volver_atras':body.mensaje_huesped==='¿Hay pileta?'?'esperando_anfitrion':'respondida',body.mensaje_huesped==='volver'?'¿Qué otro tema querés revisar?':body.mensaje_huesped==='¿Hay pileta?'?'La pregunta quedó pendiente al anfitrión.':'Seguimos con tu consulta.',context);
  };
  subject.send('tengo reserva');subject.drive(callback);
  const before=subject.calls.length;subject.send('consultar');let result=subject.drive(callback);
  assert.equal(subject.calls.length,before+2);assert.equal(subject.calls.at(-1).path,'/api/consultas');assert.equal(subject.calls.at(-1).body.mensaje_huesped,'consultar');
  assert.equal(result.trace.at(-1).flowId,CONSULTAS_FLOW_ID);
  subject.send('¿Hay pileta?');result=subject.drive(callback);assert.equal(result.trace.at(-1).awaitingInput,'reply');assert.equal(result.variables.intencion,'esperando_anfitrion');
  subject.send('otra pregunta');result=subject.drive(callback);assert.equal(result.variables.intencion,'respondida');assert.deepEqual(result.variables.contexto,context);
  const calls=subject.calls.length;subject.send('volver');subject.drive(callback);assert.equal(subject.calls.length,calls+1);
  subject.send('modificar_reserva');result=subject.drive(callback);assert.equal(subject.calls.length,calls+3);assert.equal(subject.calls.at(-1).path,'/api/modificarReserva');assert.equal(result.trace.at(-1).flowId,FUTURE_RESERVATION_DESTINATIONS[4].id);assert.equal(visible(result).at(-1),'¿Qué cambio querés solicitar?');
});
