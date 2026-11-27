import test from 'node:test';
import assert from 'node:assert/strict';
import {createFlow,createStep} from '../lib/studio/flow-model.mjs';
import {createHttpApiConfig} from '../lib/studio/http-api.mjs';
import {runAgentFlowTurn,validateAgentRuntimeWorkspace,agentEntryFlow,validateAgentNewReservationHandoff,agentCommercialHandoff} from '../lib/studio/agent-flow-runtime.mjs';
function setup(label='A'){
  const flow=createFlow(),first=flow.steps[0],call=createStep('api'),reply=createStep();flow.name='Agente '+label;
  const api={id:crypto.randomUUID(),name:'API '+label,scope:'generic',request:{...createHttpApiConfig(),method:'POST',url:'https://example.com/'+label,bodyFormat:'json',body:'{"message":"{{texto}}"}'}};
  flow.steps=[{...first,message:'Hola '+label,waitForReply:true,outputs:[{id:'input',name:'texto',value:'reply'}],defaultNextStepId:call.id},
    {...call,apiMode:'http',operation:api.id,responseVariable:'resultado',statusVariable:'estado_http',defaultNextStepId:reply.id},
    {...reply,message:'{{resultado.respuesta}}',waitForReply:true,outputs:[{id:'again',name:'texto',value:'reply'}],defaultNextStepId:call.id}];
  return{flows:[flow],genericApis:[api],prompts:[{id:'PROMPT',texto:{contenido:label}}]};
}
test('two agent workspaces execute their own APIs and messages, without sharing state',async()=>{
  const observed=[];const execute=async(config,inputs)=>{observed.push([config.url,inputs.texto]);return{status:200,body:{respuesta:config.url.endsWith('A')?'Respuesta A':'Respuesta B'}};};
  const [a,b]=await Promise.all(['A','B'].map(label=>runAgentFlowTurn({workspace:setup(label),sessionId:'session-'+label,eventId:'event-'+label,message:'Consulta '+label,execute})));
  assert.deepEqual(observed.sort(),[['https://example.com/A','Consulta A'],['https://example.com/B','Consulta B']]);
  assert.deepEqual(a.messages.map(m=>m.text),['Hola A','Respuesta A']);assert.deepEqual(b.messages.map(m=>m.text),['Hola B','Respuesta B']);
});
test('a duplicate completed event returns the original outbox without calling APIs again',async()=>{
  const workspace=setup();let calls=0;const execute=async()=>{calls++;return{status:200,body:{respuesta:'Confirmado'}};};
  const first=await runAgentFlowTurn({workspace,sessionId:'one',eventId:'inbound-1',message:'Hola',execute});
  const duplicate=await runAgentFlowTurn({workspace,sessionId:'one',eventId:'inbound-1',message:'Hola',state:first.state,execute});
  assert.equal(calls,1);assert.deepEqual(duplicate.messages,first.messages);
});
test('an uncertain POST is not executed a second time on recovery',async()=>{
  const workspace=setup();let saved,calls=0;
  await assert.rejects(runAgentFlowTurn({workspace,sessionId:'one',eventId:'inbound',message:'Consulta',checkpoint:async state=>{saved=state;},execute:async()=>{calls++;throw Error('network outcome unknown');}}));
  assert.ok(saved.processing.calling);
  await assert.rejects(runAgentFlowTurn({workspace,sessionId:'one',eventId:'inbound',message:'Consulta',state:saved,execute:async()=>{calls++;}}),error=>error.code==='AGENT_HTTP_UNCERTAIN');assert.equal(calls,1);
});
test('a checkpoint after a completed API recovers the reply without repeating the API',async()=>{
  const workspace=setup();let saved,calls=0,crashed=false;
  await assert.rejects(runAgentFlowTurn({workspace,sessionId:'one',eventId:'inbound',message:'Consulta',checkpoint:async state=>{saved=state;if(!crashed&&Object.values(state.fixtures).some(entries=>entries.some(item=>item?.status===200))){crashed=true;throw Error('process stopped');}},execute:async()=>{calls++;return{status:200,body:{respuesta:'Respuesta recuperada'}};}}));
  const recovered=await runAgentFlowTurn({workspace,sessionId:'one',eventId:'inbound',message:'Consulta',state:saved,execute:async()=>{calls++;}});
  assert.equal(calls,1);assert.ok(recovered.messages.some(item=>item.text==='Respuesta recuperada'));
});
test('inactive archived imports are excluded, and an invalid selected entry is blocked',()=>{
  const workspace=setup();workspace.flows.unshift({id:'old',name:'Archivo',steps:[],status:'inactive',archivadoEnResguardo:'backup'});
  assert.deepEqual(validateAgentRuntimeWorkspace(workspace),[]);assert.notEqual(agentEntryFlow(workspace).id,'old');
  workspace.entryFlowId='old';assert.ok(validateAgentRuntimeWorkspace(workspace).length);
});
test('a time-budget yield resumes the pending event before starting its next API',async()=>{
  const workspace=setup();let saved,calls=0;
  await assert.rejects(runAgentFlowTurn({workspace,sessionId:'one',eventId:'same',message:'Consulta',deadlineAt:10000,clock:()=>1000,checkpoint:async state=>{saved=state;},execute:async()=>{calls++;}}),error=>error.code==='AGENT_TURN_YIELD');
  assert.equal(saved.processing.calling,null);assert.equal(saved.processing.acceptedInput,true);assert.equal(calls,0);
  const completed=await runAgentFlowTurn({workspace,sessionId:'one',eventId:'same',message:'Consulta',state:saved,execute:async()=>{calls++;return{status:200,body:{respuesta:'Respuesta continuada'}};}});
  assert.equal(calls,1);assert.ok(completed.messages.some(item=>item.text==='Respuesta continuada'));
});

const commercial=()=>({stage:'commercial',data:{nombre:'Prueba Comercial',checkin:'12/12/2026',checkout:'14/12/2026',zona:'Centro',personas:2},propertyId:'100',unitId:'12511',
  properties:[{id:'100',nombre:'Urbana 440',descripcion:'Detalle público'},{id:'101',nombre:'Otra propiedad'}],units:[{id:'12511',nombre:'Studio 103',totalRate:'87.00',product_id:'p1',roomTypeId:'r1'},{id:'12512',nombre:'Otra unidad'}]});
test('commercial await-reply exports only selected public NR and keeps its duplicate outbox handoff',async()=>{
  const workspace=setup(),api=workspace.genericApis[0];api.outputs=[{id:crypto.randomUUID(),source:'body',path:'nueva_reserva',name:'nueva_reserva',type:'json',missing:'clear'}];let calls=0;
  const result=await runAgentFlowTurn({workspace,sessionId:'commercial',eventId:'decision',message:'Sí, quiero continuar',execute:async()=>{calls++;return{status:200,body:{respuesta:'Gestión comercial',nueva_reserva:commercial()}};}});
  assert.equal(result.handoff.reason,'pending_management');assert.deepEqual(result.handoff.newReservation.properties,[{id:'100',nombre:'Urbana 440'}]);assert.equal(result.handoff.newReservation.units.length,1);
  assert.equal(result.handoff.newReservation.units[0].totalRate,'87.00');assert.doesNotMatch(JSON.stringify(result.handoff),/Otra propiedad|Otra unidad|Detalle público/u);
  assert.deepEqual(result.state.lastTurn.handoff,result.handoff);
  const duplicate=await runAgentFlowTurn({workspace,sessionId:'commercial',eventId:'decision',message:'Sí, quiero continuar',state:result.state,execute:async()=>{calls++;}});
  assert.equal(calls,1);assert.deepEqual(duplicate.handoff,result.handoff);
});
test('commercial envelope rejects private or arbitrary extras, invalid dates and another selected identity',()=>{
  const valid=agentCommercialHandoff({nueva_reserva:commercial()});assert.deepEqual(validateAgentNewReservationHandoff(valid),valid);
  for(const change of [value=>{value.newReservation.units[0].api_key='private';},value=>{value.contact={whatsapp:'forged'};},value=>{value.newReservation.unitId='other';},value=>{value.newReservation.data.checkout='11/12/2026';}]){
    const value=structuredClone(valid);change(value);assert.throws(()=>validateAgentNewReservationHandoff(value),error=>error.code==='INVALID_AGENT_HANDOFF');
  }
  assert.equal(agentCommercialHandoff({nueva_reserva:{...commercial(),stage:'unit'}}),undefined);
});
