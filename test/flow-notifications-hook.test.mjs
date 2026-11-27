import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

let root = new URL('../', import.meta.url);
try { await fs.access(new URL('lib/studio/flow-model.mjs', root)); }
catch { root = new URL('../../../../', import.meta.url); }
const original = new URL('src/studio/useFlowSimulation.js', root);
const bridge = `notificationHookHarness_${globalThis.crypto.randomUUID()}`;
const react = 'data:text/javascript;base64,' + Buffer.from(['useState', 'useRef', 'useMemo', 'useEffect'].map(name =>
  `export const ${name} = (...args) => globalThis[${JSON.stringify(bridge)}].${name}(...args);`).join('\n')).toString('base64');
const source = (await fs.readFile(original, 'utf8')).replace('from "react"', `from ${JSON.stringify(react)}`)
  .replace(/from (["'])(\.[^"']+)\1/gu, (_match, _quote, relative) => `from ${JSON.stringify(new URL(relative, original).href)}`);
const { useFlowSimulation } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const { createFlow, createStep } = await import(new URL('lib/studio/flow-model.mjs', root));
const { createHttpApiConfig } = await import(new URL('lib/studio/http-api.mjs', root));

// Exercise the actual hook and state updaters without mounting browser effects.
function harness({ deferred = false } = {}) {
  const slots = []; let cursor = 0, serial = 0, complete;
  const hooks = {
    useState(initial) { const index = cursor++; if (!Object.hasOwn(slots, index)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
    useRef(initial) { const index = cursor++; return slots[index] ||= { current: initial }; },
    useMemo(factory) { cursor++; return factory(); },
    useEffect() { cursor++; },
  };
  const flow = createFlow(), wait = flow.steps[0], api = createStep('api');
  wait.message = 'Respuesta de la consulta.'; wait.waitForReply = true; wait.defaultNextStepId = api.id;
  Object.assign(api, { operation: 'consulta-http', apiMode: 'http', defaultNextStepId: wait.id, errorNextStepId: wait.id,
    httpInputs: [{ name: 'contexto', value: '{{contexto}}' }, { name: 'historial', value: '{{conversation_history}}' },
      { name: 'mensaje', value: '{{user_message}}' }, { name: 'anterior', value: '{{assistant_message}}' }],
  });
  flow.steps.push(api);
  flow.apis = [{ id: 'consulta-http', name: 'Consulta', scope: 'exclusive', request: { ...createHttpApiConfig(), url: 'https://api.example.com/consulta',
    method: 'POST', bodyFormat: 'json', body: '{"mensaje":"{{mensaje}}","anterior":"{{anterior}}","contexto":{{contexto}},"historial":{{historial}}}' },
    outputs: [{ id: 'context', source: 'body', path: '$.contexto', name: 'contexto', type: 'json', missing: 'clear' }] }];
  const response = { status: 200, body: { contexto: { telefono_conversacion: '+5491112345015', nombre_titular: 'Mariela', reserva: { id: 'reserva-nueva' } } } };
  const promise = deferred ? new Promise(resolve => { complete = resolve; }) : Promise.resolve(response);
  const options = { flow, backendAccess: true, initialMode: 'mock', initialContext: { telefono_conversacion: '+5492221476' },
    createSessionId: () => `notification-session-${++serial}`, testRequest: async () => promise };
  function render() { globalThis[bridge] = hooks; cursor = 0; const hook = useFlowSimulation(options); assert.deepEqual(hook.errors, []); return hook; }
  const notice = (sessionId, id = 'notice-1') => ({ id_sesion: sessionId, notificaciones: [{ id, texto: 'El anfitrión respondió.',
    contexto: { telefono_conversacion: 'teléfono-obsoleto', nombre_titular: 'Nombre viejo', reserva: { id: 'reserva-vieja' }, consulta: { id: 'consulta-1', estado: 'respondida' } } }] });
  return { render, notice, complete: () => complete(response) };
}

test('el hook entrega sólo el contexto de consulta, deduplica y conserva mensaje, reserva y orden visibles', async () => {
  const app = harness(); let hook = app.render();
  assert.equal(hook.recordInput('Quiero consultar algo.'), true);
  hook = app.render(); await hook.executeHttpStep(); hook = app.render();
  assert.equal(hook.awaitingReply, true);
  const session = hook.sessionId;
  assert.equal(hook.receiveNotifications(app.notice('otra-sesión')), 0);
  assert.equal(hook.receiveNotifications(app.notice(session)), 1);
  hook = app.render();
  assert.equal(hook.result.variables.contexto.telefono_conversacion, '+5491112345015');
  assert.equal(hook.result.variables.contexto.nombre_titular, 'Mariela');
  assert.equal(hook.result.variables.contexto.reserva.id, 'reserva-nueva');
  assert.equal(hook.result.variables.contexto.consulta.id, 'consulta-1');
  assert.equal(hook.result.variables.user_message, 'Quiero consultar algo.');
  assert.deepEqual(hook.result.variables.user_message_history, ['Quiero consultar algo.']);
  assert.equal(hook.receiveNotifications(app.notice(session)), 0);
  hook = app.render(); assert.equal(hook.messages.filter(message => message.text === 'El anfitrión respondió.').length, 1);
  hook.recordInput('Gracias, ¿y la cochera?'); hook = app.render();
  assert.equal(hook.current.inputs.mensaje, 'Gracias, ¿y la cochera?');
  assert.equal(hook.current.inputs.contexto.reserva.id, 'reserva-nueva');
  const history = hook.current.inputs.historial;
  assert.deepEqual(history.slice(-2), [{ role: 'assistant', content: 'El anfitrión respondió.' }, { role: 'user', content: 'Gracias, ¿y la cochera?' }]);
  assert.equal(hook.sessionId, session);
});

test('el hook retiene entregas durante HTTP y descarta avisos anteriores después de reiniciar', async () => {
  const app = harness({ deferred: true }); let hook = app.render();
  const oldSession = hook.sessionId;
  hook.recordInput('Una consulta.');
  assert.equal(hook.receiveNotifications(app.notice(oldSession)), 0, 'bloquea antes incluso del siguiente render');
  hook = app.render(); const request = hook.executeHttpStep();
  assert.equal(hook.restart(), false, 'no reinicia una API en vuelo');
  assert.equal(hook.receiveNotifications(app.notice(oldSession)), 0);
  hook = app.render(); assert.equal(hook.pending, true);
  assert.equal(hook.receiveNotifications(app.notice(oldSession)), 0);
  app.complete(); await request; hook = app.render();
  assert.equal(hook.pending, false); assert.equal(hook.awaitingReply, true);
  assert.equal(hook.receiveNotifications(app.notice(oldSession)), 1); hook = app.render();
  assert.equal(hook.restart(), true); hook = app.render();
  assert.notEqual(hook.sessionId, oldSession);
  assert.equal(hook.receiveNotifications(app.notice(oldSession)), 0);
  assert.equal(hook.result.trace.some(entry => entry.type === 'event'), false);
  assert.equal(hook.result.variables.user_message, '');
  assert.deepEqual(hook.result.variables.user_message_history, []);
});

const mobileSource = await fs.readFile(new URL('src/studio/MobileSimulator.jsx', root), 'utf8');
const pollStart = mobileSource.indexOf('const refreshConsultas = useCallback(');
const arrowStart = mobileSource.indexOf('async () => {', pollStart);
const arrowEnd = mobileSource.indexOf('\n  }, [consultasReady,pollConsultas,snapshot.id,sessionId]);', arrowStart);
assert.ok(pollStart >= 0 && arrowStart > pollStart && arrowEnd > arrowStart, 'localiza el callback real de polling');
const callbackSource = mobileSource.slice(arrowStart, arrowEnd + '\n  }'.length);
const makePollingCallback = new Function('consultasReady', 'pollConsultas', 'pollBusy', 'document', 'notificationReceiver', 'sessionId', 'snapshot',
  'notificationCursor', 'setHostQueries', 'setHostError', `return (${callbackSource});`);

function pollingHarness() {
  let resolve, requests = 0, deliveries = 0, queries = [], error = '';
  const reply = new Promise(done => { resolve = done; });
  const session = 'poll-session', busy = { current: false }, cursor = { current: '' };
  const receiver = { current: { sessionId: session, inputKey: 'espera-A', awaitingReply: true, pending: false,
    receiveNotifications: () => { deliveries++; return 1; } } };
  const payload = { id_sesion: session, pendientes: [{ id: 'query-1', pregunta: '¿Hay pileta?' }], notificaciones: [{ id: 'notice-1', texto: 'Sí.' }] };
  const poll = makePollingCallback(true, async () => { requests++; return reply; }, busy, { visibilityState: 'visible' }, receiver,
    session, { id: 'snapshot' }, cursor, value => { queries = value; }, value => { error = value; });
  return { poll, busy, cursor, receiver, complete: () => resolve(payload), get stats() { return { requests, deliveries, queries, error }; } };
}

test('el polling móvil no entrega ni avanza cursor si cambia la espera antes de recibir la respuesta', async () => {
  const app = pollingHarness(); const flight = app.poll();
  assert.equal(app.busy.current, true);
  app.receiver.current = { ...app.receiver.current, inputKey: 'espera-B' };
  app.complete(); await flight;
  assert.equal(app.stats.deliveries, 0); assert.deepEqual(app.stats.queries, []);
  assert.equal(app.cursor.current, ''); assert.equal(app.busy.current, false);
});

test('el polling móvil difiere avisos en HTTP y descarta los que llegan después de reiniciar sesión', async () => {
  const busy = pollingHarness(); busy.receiver.current.pending = true;
  await busy.poll(); assert.equal(busy.stats.requests, 0);
  busy.receiver.current.pending = false;
  const flight = busy.poll(); busy.receiver.current = { ...busy.receiver.current, pending: true, awaitingReply: false };
  busy.complete(); await flight; assert.equal(busy.stats.deliveries, 0); assert.equal(busy.cursor.current, '');
  const restarted = pollingHarness(); const old = restarted.poll();
  restarted.receiver.current = { ...restarted.receiver.current, sessionId: 'sesión-nueva', inputKey: 'nueva-espera' };
  restarted.complete(); await old;
  assert.equal(restarted.stats.deliveries, 0); assert.deepEqual(restarted.stats.queries, []); assert.equal(restarted.cursor.current, '');
});

test('el polling de la espera actual publica la respuesta y avanza el cursor sólo al entregarla', async () => {
  const app = pollingHarness(); const flight = app.poll(); app.complete(); await flight;
  assert.equal(app.stats.deliveries, 1); assert.equal(app.cursor.current, 'notice-1');
  assert.equal(app.stats.queries[0].id, 'query-1'); assert.equal(app.stats.error, '');
  assert.equal(app.busy.current, false);
});
