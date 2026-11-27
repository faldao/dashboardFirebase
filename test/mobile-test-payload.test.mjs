import assert from "node:assert/strict";
import test from "node:test";
import { mobileSimulationSessionId, mobileTestPayload } from "../lib/studio/mobile-test-payload.mjs";
import { createFlow, createStep, validateFlow } from "../lib/studio/flow-model.mjs";
import { createHttpApiConfig } from "../lib/studio/http-api.mjs";
import { ensureGuestAssistanceWorkspace } from "../lib/studio/guest-assistance-flows.mjs";
import {createSimpleConversationWorkspace,CONSULTAS_FLOW_ID} from '../lib/studio/simple-conversation-flows.mjs';
import {prepareMobileTest} from '../lib/studio/mobile-tests.mjs';

test("la sesión móvil usa el ID real de la prueba y un UUID nuevo en cada conversación", () => {
  const id = "6bb33c65-9ae3-40ee-a060-1ee9ca2b2cc6";
  const first = mobileSimulationSessionId(id);
  const second = mobileSimulationSessionId(id);
  assert.match(first, new RegExp(`^studio_${id}_[a-f0-9-]{36}$`));
  assert.equal(first.length, 80);
  assert.notEqual(first, second);
  for (const invalid of ["default", "", "../snapshot", null]) assert.throws(() => mobileSimulationSessionId(invalid));
});

test('un enlace creado desde Studio conserva la protección de contexto ante errores HTTP de Consultas',()=>{
  const workspace=createSimpleConversationWorkspace();
  const payload=mobileTestPayload({flowId:workspace.flowId,flows:workspace.flows,genericApis:workspace.genericApis});
  const snapshot=prepareMobileTest(payload);
  const api=snapshot.flows.find(flow=>flow.id===CONSULTAS_FLOW_ID).steps.find(step=>step.type==='api');
  assert.equal(api.preserveOutputsOnError,true);
});

test("envía únicamente el grafo de prueba y sus APIs, sin versiones, fixtures ni valores iniciales", () => {
  const first = createFlow(); const second = createFlow(); const unrelated = createFlow();
  first.steps[0] = { ...first.steps[0], waitForReply: true, defaultNextStepId: `flow:${second.id}`, testValues: { private: "step-fixture" } };
  const request = { ...createStep("api"), apiMode: "http", operation: "used", defaultNextStepId: second.steps[0].id };
  second.steps = [request, { ...second.steps[0], message: "Respuesta", defaultNextStepId: `flow:${first.id}` }];
  second.startStepId = request.id;
  first.versions = [{ number: 1, snapshot: { message: "old-personal-value" } }];
  first.fixtures = { message: "personal-fixture" }; first.testValues = { id: "personal-test-value" };
  first.variables = [{ id: "v", name: "nombre", type: "text", scope: "session", stepId: "", value: "personal-variable", initialValue: "personal-initial-value" }];
  const api = { id: "used", name: "Usada", scope: "generic", request: { ...createHttpApiConfig(), url: "https://example.test/used" }, testValues: { secret: "api-fixture" } };
  const unused = { ...api, id: "unused" };
  const flows = [first, second, unrelated]; const before = structuredClone(flows);
  const payload = mobileTestPayload({ flowId: first.id, flows, genericApis: [api, unused] });
  assert.deepEqual(payload.flows.map((flow) => flow.id).sort(), [first.id, second.id].sort());
  assert.deepEqual(payload.genericApis.map((entry) => entry.id), ["used"]);
  assert.deepEqual(payload.flows.find((flow) => flow.id === first.id).variables[0], { id: "v", name: "nombre", type: "text", scope: "session", stepId: "" });
  for (const secret of ["old-personal-value", "personal-fixture", "personal-test-value", "personal-variable", "personal-initial-value", "api-fixture", "step-fixture"]) {
    assert.equal(JSON.stringify(payload).includes(secret), false);
  }
  assert.deepEqual(flows, before);
});

test("la copia de la familia de asistencia conserva condiciones, tipos, variables y destinos válidos", () => {
  const result = ensureGuestAssistanceWorkspace({ flows: [], genericApis: [] });
  const payload = mobileTestPayload({ flowId: result.hubFlowId, flows: result.workspace.flows, genericApis: result.workspace.genericApis });
  assert.equal(payload.flows.length, 10);
  assert.equal(payload.genericApis.length, 7);
  for (const flow of payload.flows) assert.deepEqual(validateFlow(flow, payload.flows, payload.genericApis), [], flow.name);
});

test("un enlace o paso que no existe se informa antes de guardar la prueba", () => {
  const flow = createFlow(); flow.steps[0].defaultNextStepId = "flow:missing";
  assert.throws(() => mobileTestPayload({ flowId: flow.id, flows: [flow] }), /otro flujo/);
  flow.steps[0].defaultNextStepId = "missing-step";
  assert.throws(() => mobileTestPayload({ flowId: flow.id, flows: [flow] }), /paso de destino/);
});
