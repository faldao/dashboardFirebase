import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimpleConversationWorkspace, adaptConsultasTopicFlows, CONSULTAS_FLOW_ID, INITIAL_CONVERSATION_FLOW_ID, FUTURE_RESERVATION_FLOW_ID } from '../lib/studio/simple-conversation-flows.mjs';
import { adaptSimpleSnapshotRuntime } from '../lib/studio/mobile-runtime-compatibility.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';

test('fuera de alcance entrega el mismo mensaje a Inicio con sesión y reserva conservadas', () => {
  const workspace=createSimpleConversationWorkspace(), flow=workspace.flows.find(item=>item.id===CONSULTAS_FLOW_ID);
  const initial=workspace.flows.find(item=>item.id===INITIAL_CONVERSATION_FLOW_ID);
  const receive=structuredClone(initial.steps[0]);receive.defaultNextStepId=`flow:${CONSULTAS_FLOW_ID}`;
  const source={id:'source',startStepId:receive.id,steps:[receive]};
  const result=simulateFlow({flow:source,flows:[source,...workspace.flows],genericApis:workspace.genericApis,sessionId:'same-session',
    stepInputHistory:{[`source:${receive.id}`]:['¿A qué hora es la carrera?'],[`${flow.id}:${flow.startStepId}`]:[{status:200,ok:true,body:{id_sesion:'same-session',intencion:'cambiar_intencion',respuesta:'',contexto:{reserva:{unidad_id:'266012'},motivo_cambio_intencion:'fuera_de_alcance'}}}]}});
  const last=result.trace.at(-1);
  assert.equal(last.flowId,INITIAL_CONVERSATION_FLOW_ID);
  assert.equal(last.awaitingInput,'http');
  assert.equal(last.inputs.id_sesion,'same-session');
  assert.equal(last.inputs.mensaje_huesped,'¿A qué hora es la carrera?');
  assert.equal(last.inputs.contexto.reserva.unidad_id,'266012');
  assert.equal(result.trace.some(item=>item.message?.trim()),false);
});
test('otra tarea conserva la derivación a Reserva futura',()=>{
  const workspace=createSimpleConversationWorkspace(),flow=workspace.flows.find(item=>item.id===CONSULTAS_FLOW_ID);
  const result=simulateFlow({flow,flows:workspace.flows,genericApis:workspace.genericApis,sessionId:'same-session',
    stepInputHistory:{[`${flow.id}:${flow.startStepId}`]:[{status:200,ok:true,body:{id_sesion:'same-session',intencion:'cambiar_intencion',respuesta:'',contexto:{motivo_cambio_intencion:'otra_tarea'}}}]}});
  assert.equal(result.trace.at(-1).flowId,FUTURE_RESERVATION_FLOW_ID);
});
test('snapshot previo se adapta sólo en memoria y conserva API, versiones y personalizaciones',()=>{
  const workspace=createSimpleConversationWorkspace(),flow=workspace.flows.find(item=>item.id===CONSULTAS_FLOW_ID);
  flow.steps[0].conditions=flow.steps[0].conditions.filter(item=>item.variable!=='contexto.motivo_cambio_intencion');
  flow.name='Consultas personalizadas';flow.versions=[{number:1,snapshot:{marker:'immutable'}}];
  const before=structuredClone(workspace),adapted=adaptSimpleSnapshotRuntime(workspace);
  assert.equal(adapted.changed,true);assert.deepEqual(workspace,before);
  const current=adapted.snapshot.flows.find(item=>item.id===flow.id);
  assert.deepEqual(current.apis,flow.apis);assert.deepEqual(current.versions,flow.versions);assert.equal(current.name,flow.name);
  assert.equal(adaptSimpleSnapshotRuntime(adapted.snapshot).snapshot,adapted.snapshot);
  current.steps[0].conditions.find(item=>item.variable==='contexto.motivo_cambio_intencion').nextStepId='flow:custom';
  assert.equal(adaptConsultasTopicFlows(adapted.snapshot.flows).changed,false);
});
