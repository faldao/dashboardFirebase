import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createSimpleConversationWorkspace, INITIAL_CONVERSATION_FLOW_ID } from '../lib/studio/simple-conversation-flows.mjs';
import { createNewReservationFamily, adaptNewReservationFlows, ensureNewReservationWorkspace,
  adaptNewReservationProbeFlows, adaptNewReservationSimulationDefinitions,
  NEW_RESERVATION_FLOW_ID, NEW_RESERVATION_MIGRATION, NEW_RESERVATION_PROBE_MIGRATION } from '../lib/studio/new-reservation-flows.mjs';
import { validateFlow } from '../lib/studio/flow-model.mjs';
import { getFlowVersion, publishFlowVersion, restoreFlowVersionAsDraft } from '../lib/studio/flow-versions.mjs';
import { resolveHttpStepInputs } from '../lib/studio/flow-http.mjs';
import { getVariable } from '../lib/studio/flow-variables.mjs';
import { prepareHttpRequest } from '../lib/studio/http-api.mjs';

const initial = workspace => workspace.flows.find(flow => flow.id === INITIAL_CONVERSATION_FLOW_ID);
const newRoute = flow => flow.steps.flatMap(step => step.conditions || []).find(condition => condition.variable === 'intencion' && condition.value === 'nueva_reserva');
const legacy = () => createSimpleConversationWorkspace({ version: 4 });
const marker = 'nr_request.interpretar_cambios';
const legacySearch = () => {
  const flow = structuredClone(createNewReservationFamily()[0]);
  flow.newReservationVersion = 1;
  flow.apis[0].request.body = flow.apis[0].request.body.replace(',\n  "interpretar_cambios": {{nr_request.interpretar_cambios}}', '');
  flow.steps = flow.steps.map(step => step.apiMode === 'http' ? { ...step, httpInputs: step.httpInputs.filter(input => input.name !== marker) } : step);
  return flow;
};

test('latest añade cuatro flujos válidos y sólo los tres endpoints existentes de búsqueda y selección', () => {
  const old = legacy(), current = createSimpleConversationWorkspace(), family = createNewReservationFamily();
  assert.deepEqual(family, createNewReservationFamily());
  assert.equal(current.flows.length, old.flows.length + 4);
  assert.equal(newRoute(initial(current)).nextStepId, `flow:${NEW_RESERVATION_FLOW_ID}`);
  for (const flow of current.flows) assert.deepEqual(validateFlow(flow, current.flows, current.genericApis), []);
  assert.deepEqual(family.flatMap(flow => flow.apis.map(api => new URL(api.request.url).pathname)), [
    '/api/chatExtractWithRespuestaIAHandler1', '/api/chatExtractWithRespuestaIAHandler2', '/api/chatExtractWithRespuestaIAHandler3',
  ]);
  assert.equal(family.at(-1).apis.length, 0);
  assert.doesNotMatch(JSON.stringify(family), /testProcesadorReserva|stripeWebhook|wubookCrearReserva|enviar_sms|generar_link_pago/u);
});

test('migrar Inicio conserva producción, archiva el borrador modificado y deja los demás flujos y recursos intactos', () => {
  const old = legacy(), source = initial(old);
  const published = publishFlowVersion({ ...source, name: 'Mi recepción', status: 'production' }, { now: 10 });
  const draft = { ...published, steps: published.steps.map(step => step.id === published.startStepId ? { ...step, color: '#1a2b3c' } : step) };
  const workspace = { ...old, flows: old.flows.map(flow => flow.id === source.id ? draft : flow),
    genericApis: [{ id: 'external-owned-api', name: 'Mi API' }], studioMigrations: { previous: { appliedAt: 1 } }, customMetadata: { keep: true } };
  const before = structuredClone(workspace), result = ensureNewReservationWorkspace(workspace, { now: 20 });
  assert.equal(result.changed, true); assert.equal(result.linked, true); assert.deepEqual(result.warnings, []);
  assert.deepEqual(workspace, before);
  const migrated = initial(result.workspace);
  assert.equal(migrated.name, draft.name); assert.equal(migrated.status, 'production');
  assert.equal(migrated.productionVersion, 1); assert.equal(migrated.versions.length, 2);
  assert.deepEqual(getFlowVersion(migrated, 1), getFlowVersion(published, 1));
  assert.equal(migrated.versions[1].savedAt, 20);
  assert.deepEqual(migrated.versions[1].snapshot.steps, draft.steps);
  assert.equal(migrated.steps.find(step => step.id === migrated.startStepId).color, '#1a2b3c');
  assert.equal(migrated.apis, draft.apis);
  assert.equal(newRoute(migrated).nextStepId, `flow:${NEW_RESERVATION_FLOW_ID}`);
  for (const flow of workspace.flows.filter(flow => flow !== draft)) assert.equal(result.workspace.flows.find(item => item.id === flow.id), flow);
  assert.equal(result.workspace.genericApis, workspace.genericApis);
  assert.equal(result.workspace.customMetadata, workspace.customMetadata);
  assert.equal(result.workspace.studioMigrations.previous, workspace.studioMigrations.previous);
  assert.deepEqual(result.workspace.studioMigrations[NEW_RESERVATION_MIGRATION], { appliedAt: 20, flowIds: createNewReservationFamily().map(flow => flow.id) });
  for (const flow of result.workspace.flows) assert.deepEqual(validateFlow(flow, result.workspace.flows, []), []);
});

test('un Inicio ya respaldado no duplica su versión y el recibo respeta una restauración posterior del operador', () => {
  const old = legacy(), published = publishFlowVersion(initial(old), { now: 3 });
  const workspace = { ...old, flows: old.flows.map(flow => flow.id === published.id ? published : flow) };
  const result = ensureNewReservationWorkspace(workspace, { now: 4 });
  const migrated = initial(result.workspace);
  assert.deepEqual(migrated.versions, published.versions);
  assert.equal(migrated.productionVersion, published.productionVersion);
  const repeated = ensureNewReservationWorkspace(result.workspace, { now: 5 });
  assert.equal(repeated.changed, false); assert.equal(repeated.workspace, result.workspace);
  const restored = restoreFlowVersionAsDraft(migrated, 1);
  const restoredWorkspace = { ...result.workspace, flows: result.workspace.flows.map(flow => flow.id === restored.id ? restored : flow) };
  const afterRestore = ensureNewReservationWorkspace(restoredWorkspace, { now: 6 });
  assert.equal(afterRestore.changed, false); assert.equal(afterRestore.workspace, restoredWorkspace);
  assert.equal(newRoute(initial(afterRestore.workspace)).nextStepId, newRoute(published).nextStepId);
  assert.deepEqual(initial(afterRestore.workspace).versions, migrated.versions);
});

test('un destino de nueva reserva personalizado se conserva y la instalación pide enlazarlo expresamente', () => {
  const workspace = legacy(), source = initial(workspace), route = newRoute(source);
  const custom = { ...source, steps: source.steps.map(step => step.id === route.nextStepId
    ? { ...step, name: 'Mi atención comercial', message: 'Mi atención personalizada' } : step) };
  workspace.flows = workspace.flows.map(flow => flow.id === custom.id ? custom : flow);
  const before = structuredClone(workspace), result = ensureNewReservationWorkspace(workspace, { now: 7 });
  assert.equal(result.changed, true); assert.equal(result.linked, false); assert.ok(result.warnings.length);
  assert.equal(initial(result.workspace), custom); assert.deepEqual(workspace, before);
  assert.equal(newRoute(initial(result.workspace)).nextStepId, route.nextStepId);
  assert.equal(result.workspace.flows.length, workspace.flows.length + 4);
  for (const flow of result.workspace.flows) assert.deepEqual(validateFlow(flow, result.workspace.flows, []), []);
  assert.equal(ensureNewReservationWorkspace(result.workspace).workspace, result.workspace);
});

test('identificadores ocupados, instalación parcial o duplicada preservan todos los diseños y no registran migración', () => {
  const family = createNewReservationFamily();
  const existingGroups = [[family[0]], [{ ...family[0], name: 'Mi otro diseño', exampleKey: 'operator-owned' }], [...family, family[0]]];
  for (const existing of existingGroups) {
    const workspace = legacy(); workspace.flows.push(...existing);
    const before = structuredClone(workspace), result = ensureNewReservationWorkspace(workspace, { now: 8 });
    assert.equal(result.changed, false); assert.equal(result.workspace, workspace); assert.ok(result.warnings.length);
    assert.deepEqual(workspace, before);
    assert.equal(workspace.studioMigrations?.[NEW_RESERVATION_MIGRATION], undefined);
  }
});

test('una familia instalada conserva ediciones del operador y las versiones anteriores sin reinstalarla', () => {
  const workspace = createSimpleConversationWorkspace(), target = workspace.flows.find(flow => flow.id === NEW_RESERVATION_FLOW_ID);
  const customized = { ...target, name: 'Mi nueva reserva', description: 'Diseño del operador', versions: [{ number: 1, snapshot: { saved: true } }] };
  workspace.flows = workspace.flows.map(flow => flow.id === target.id ? customized : flow);
  const before = structuredClone(workspace), result = adaptNewReservationFlows(workspace.flows);
  assert.equal(result.changed, false); assert.equal(result.flows, workspace.flows); assert.deepEqual(result.warnings, []);
  assert.equal(result.flows.find(flow => flow.id === target.id), customized); assert.deepEqual(workspace, before);
});

test('H1 transports a typed private probe marker with a false fallback and keeps every existing route', () => {
  const family = createNewReservationFamily(), search = family[0], api = search.apis[0];
  const step = search.steps.find(item => item.apiMode === 'http');
  for (const probe of [undefined, true]) {
    const values = { session_id: 'test-session', assistant_message: 'Respuesta visible.', nr_request: {
      datos: { nombre: 'Ale', checkin: '12/12/2026', checkout: '16/12/2026', zona: 'Centro', personas: 2 },
      user_message: 'Prefiero otras fechas.', ...(probe ? { interpretar_cambios: true } : {}),
    } };
    const inputs = resolveHttpStepInputs(step, api, name => getVariable(values, name));
    const body = JSON.parse(prepareHttpRequest(api.request, inputs).body);
    assert.equal(body.interpretar_cambios, probe === true);
    assert.equal(body.user_message, values.nr_request.user_message);
    assert.deepEqual(body.datos, values.nr_request.datos);
  }
  for (const flow of family.slice(0, 3)) for (const step of flow.steps.filter(item => item.apiMode === 'local')) {
    assert.ok(step.conditions.some(condition => condition.value === 'call_search'));
    assert.ok(step.conditions.some(condition => condition.value === 'call_property'));
    assert.ok(step.conditions.some(condition => condition.value === 'call_unit'));
  }
  assert.ok(family.slice(1).every(flow => flow.apis.every(item => !item.request.body.includes('interpretar_cambios'))));
});

test('the narrow adapter preserves operator settings and immutable versions while upgrading the old search request', () => {
  const old = legacySearch();
  old.name = 'Diseño del operador'; old.steps[0].color = '#123456'; old.apis[0].request.timeoutMs = 17000;
  const published = publishFlowVersion(old, { now: 10 });
  published.publishedSnapshot = { keep: 'immutable' };
  const family = createNewReservationFamily().map(flow => flow.id === old.id ? published : flow), before = structuredClone(family);
  const result = adaptNewReservationProbeFlows(family), next = result.flows[0];
  assert.equal(result.changed, true); assert.deepEqual(family, before);
  assert.equal(next.name, old.name); assert.equal(next.steps[0].color, '#123456'); assert.equal(next.apis[0].request.timeoutMs, 17000);
  assert.equal(next.versions, published.versions); assert.equal(next.publishedSnapshot, published.publishedSnapshot); assert.equal(next.productionVersion, 1);
  assert.deepEqual(getFlowVersion(next, 1), getFlowVersion(published, 1));
  assert.equal(next.prompts, published.prompts);
  assert.equal(next.apis[0].request.url, published.apis[0].request.url);
  assert.ok(next.apis[0].request.body.includes('interpretar_cambios'));
  assert.equal(adaptNewReservationProbeFlows(result.flows).flows, result.flows);
  for (const flow of family.slice(1)) assert.equal(result.flows.find(item => item.id === flow.id), flow);
});

test('a v1 migration receipt permits the probe upgrade without activating or rewriting production', () => {
  const workspace = createSimpleConversationWorkspace(), old = legacySearch();
  const published = publishFlowVersion(old, { now: 1 });
  const draft = { ...published, steps: published.steps.map((step, index) => index === 0 ? { ...step, color: '#abcdef' } : step) };
  workspace.flows = workspace.flows.map(flow => flow.id === old.id ? draft : flow);
  workspace.studioMigrations = { [NEW_RESERVATION_MIGRATION]: { appliedAt: 1, flowIds: createNewReservationFamily().map(flow => flow.id) } };
  const before = structuredClone(workspace), result = ensureNewReservationWorkspace(workspace, { now: 3 });
  assert.equal(result.changed, true); assert.deepEqual(workspace, before);
  const next = result.workspace.flows.find(flow => flow.id === old.id);
  assert.equal(next.productionVersion, 1); assert.equal(next.versions.length, 2);
  assert.deepEqual(getFlowVersion(next, 1), getFlowVersion(published, 1));
  assert.deepEqual(next.versions[1].snapshot.apis, old.apis);
  assert.deepEqual(result.workspace.studioMigrations[NEW_RESERVATION_PROBE_MIGRATION], { appliedAt: 3, flowIds: [NEW_RESERVATION_FLOW_ID] });
  assert.equal(ensureNewReservationWorkspace(result.workspace).workspace, result.workspace);
  const restored = restoreFlowVersionAsDraft(next, 1);
  const restoredWorkspace = { ...result.workspace, flows: result.workspace.flows.map(flow => flow.id === restored.id ? restored : flow) };
  assert.equal(ensureNewReservationWorkspace(restoredWorkspace).workspace, restoredWorkspace);
  assert.ok(!restored.apis[0].request.body.includes('interpretar_cambios'));
});

test('custom H1 request bodies and custom marker bindings are preserved for explicit review', () => {
  for (const change of [flow => { flow.apis[0].request.body += ' '; }, flow => {
    flow.steps.find(step => step.apiMode === 'http').httpInputs.push({ name: marker, value: '{{operator_flag}}', fallbackValue: true });
  }]) {
    const flow = legacySearch(); change(flow); const flows = [flow], before = structuredClone(flows);
    const result = adaptNewReservationProbeFlows(flows);
    assert.equal(result.changed, false); assert.equal(result.flows, flows); assert.ok(result.warnings.length); assert.deepEqual(flows, before);
  }
});

test('preview uses its selected historical definition for both execution and request lookup without mutating the saved version', () => {
  const published = publishFlowVersion(legacySearch(), { now: 1 });
  const version = getFlowVersion(published, 1), before = structuredClone(version);
  assert.equal(version.exampleKey, undefined);
  const current = createNewReservationFamily(), result = adaptNewReservationSimulationDefinitions({ flow: version, flows: current });
  assert.deepEqual(version, before);
  assert.ok(result.flow.apis[0].request.body.includes('interpretar_cambios'));
  assert.equal(result.flows.find(flow => flow.id === version.id), result.flow);
  assert.equal(result.flow.steps[0].id, version.steps[0].id);
  assert.ok(result.flow.steps.find(step => step.apiMode === 'http').httpInputs.some(input => input.name === marker));
  assert.equal(current[0].apis[0].request.body, createNewReservationFamily()[0].apis[0].request.body);
});

test('the actual simulation hook resolves a legacy saved request through the same adapted definition used by its executor', async () => {
  const modulePath = new URL('../src/studio/useFlowSimulation.js', import.meta.url), bridge = `reservationHook_${globalThis.crypto.randomUUID()}`;
  const react = 'data:text/javascript;base64,' + Buffer.from(['useState', 'useRef', 'useMemo', 'useEffect'].map(name =>
    `export const ${name} = (...args) => globalThis[${JSON.stringify(bridge)}].${name}(...args);`).join('\n')).toString('base64');
  const source = (await fs.readFile(modulePath, 'utf8')).replace('from "react"', `from ${JSON.stringify(react)}`)
    .replace(/from (["'])(\.[^"']+)\1/gu, (_match, _quote, relative) => `from ${JSON.stringify(new URL(relative, modulePath).href)}`);
  const { useFlowSimulation } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const workspace = createSimpleConversationWorkspace(), flow = legacySearch(), slots = [];
  const flows = workspace.flows.map(item => item.id === flow.id ? flow : item), before = structuredClone(flow);
  let cursor = 0;
  globalThis[bridge] = {
    useState(initial) { const index = cursor++; if (!Object.hasOwn(slots, index)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
    useRef(initial) { const index = cursor++; return slots[index] ||= { current: initial }; },
    useMemo(factory) { cursor++; return factory(); }, useEffect() { cursor++; },
  };
  const options = { flow, flows, genericApis: workspace.genericApis, backendAccess: true, initialMode: 'mock', createSessionId: () => 'private-probe-session' };
  const render = () => { cursor = 0; return useFlowSimulation(options); };
  try {
    let hook = render(); assert.deepEqual(hook.errors, []); assert.equal(hook.awaitingReply, true);
    hook.recordInput('Quiero buscar alojamiento.'); hook = render();
    assert.equal(hook.current.awaitingInput, 'http'); assert.ok(hook.request.body.includes('interpretar_cambios'));
    assert.equal(hook.current.inputs[marker], false);
    assert.equal(hook.request, hook.currentFlow.apis.find(api => api.id === hook.currentStep.operation).request);
    assert.deepEqual(flow, before);
  } finally { delete globalThis[bridge]; }
});
