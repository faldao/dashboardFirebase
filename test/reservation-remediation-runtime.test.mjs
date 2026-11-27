import test from 'node:test';
import assert from 'node:assert/strict';
import {createSimpleConversationWorkspace,adaptReservationRemediationFlows,MODIFICAR_RESERVA_FLOW_ID,FUTURE_RESERVATION_FLOW_ID,RESERVATION_SEARCH_FLOW_ID} from '../lib/studio/simple-conversation-flows.mjs';
import {createMobileTestStore} from '../lib/studio/mobile-tests.mjs';
import {createStudioHttpHandler} from '../api/studio-http.mjs';
const legacyWorkspace=()=>{
 const now=createSimpleConversationWorkspace(),old=createSimpleConversationWorkspace({version:3});
 return{...now,flows:now.flows.map(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID?{...old.flows.find(item=>item.id===flow.id),simpleConversationVersion:4}:flow.id===FUTURE_RESERVATION_FLOW_ID?{...flow,steps:flow.steps.map(step=>({...step,conditions:(step.conditions||[]).filter(item=>item.value!=='cambiar_reserva')}))}:flow)};
};
test('adaptación reemplaza sólo stub reconocido, añade cambio de referente y conserva versiones/documento',()=>{
 const old=legacyWorkspace(),before=structuredClone(old);old.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID).versions=[{number:1,snapshot:before.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID)}];
 const result=adaptReservationRemediationFlows(old.flows);assert.equal(result.changed,true);assert.deepEqual(old.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID).steps,before.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID).steps);
 const future=result.flows.find(flow=>flow.id===FUTURE_RESERVATION_FLOW_ID);assert.equal(future.steps[0].conditions.find(item=>item.value==='cambiar_reserva').nextStepId,`flow:${RESERVATION_SEARCH_FLOW_ID}`);
 const change=result.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID);assert.ok(change.apis[0].request.url.endsWith('/api/modificarReserva'));assert.equal(adaptReservationRemediationFlows(result.flows).changed,false);
});
test('diseño propio y copias v3 conservan pasos y APIs',()=>{
 const old=legacyWorkspace(),custom=old.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID);custom.steps[0].message='Mi procedimiento personalizado';const result=adaptReservationRemediationFlows(old.flows);assert.equal(result.flows.find(flow=>flow.id===custom.id),custom);assert.ok(result.warnings.length);
 const version3=createSimpleConversationWorkspace({version:3});assert.equal(adaptReservationRemediationFlows(version3.flows).flows,version3.flows);
});

test('snapshot heredado sin exampleKey se adapta sólo si conserva íntegro el paso de aplicación',()=>{
 const old=legacyWorkspace(),flow=old.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID);delete flow.exampleKey;
 const result=adaptReservationRemediationFlows(old.flows);assert.ok(result.flows.find(item=>item.id===flow.id).apis[0].request.url.endsWith('/api/modificarReserva'));
 for(const mutate of [step=>{step.message+=' Mi procedimiento';},step=>{step.defaultNextStepId='flow:otro';},step=>{step.color='#be185d';},step=>{step.conditions=[{variable:'intencion',value:'otra',nextStepId:'flow:otro'}];}]){
  const custom=structuredClone(old);mutate(custom.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID).steps[0]);const result=adaptReservationRemediationFlows(custom.flows);assert.equal(result.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID),custom.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID));assert.ok(result.warnings.length);
 }
});
test('servidor valida nueva API únicamente desde snapshot reconocido, con propietario y sesión correctos',async()=>{
 const rows=new Map(),collection={doc:id=>({create:async value=>rows.set(id,structuredClone(value)),get:async()=>({exists:rows.has(id),data:()=>rows.get(id)})})};
 const store=createMobileTestStore(collection,Buffer.alloc(32,45)),saved=await store.create(legacyWorkspace(),'owner');const before=structuredClone(rows.get(saved.id));let executions=0;
 const handler=createStudioHttpHandler({services:async()=>({auth:{verifyIdToken:async token=>({uid:token,firebase:{sign_in_provider:'password'}})},uids:new Set(['owner']),mobileTests:store,credentials:{get:async()=>({type:'bearer',origin:'https://viproomertest5.vercel.app',token:'fakefixture'})},allowedOrigins:new Set(['https://viproomertest5.vercel.app'])}),execute:async config=>{executions++;assert.ok(config.url.endsWith('/api/modificarReserva'));return{ok:true,status:200,body:{intencion:'continuar'}};}});
 const call=(body,token='owner')=>handler({method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body},{setHeader(){},status(code){this.code=code;return this;},json(body){return{code:this.code,body};}});
 const loaded=await call({action:'mobile_load',id:saved.id});assert.equal(loaded.code,200);const config=loaded.body.snapshot.flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID).apis[0].request;
 const variables={id_sesion:`studio_${saved.id}_455c03a1-b646-4765-becf-6bc6ecef6df1`,mensaje_huesped:'Quiero cambiar las fechas',respuesta_anterior:'',historial_conversacion:[],contexto:{}};
 assert.equal((await call({action:'mobile_execute',id:saved.id,config,variables})).code,200);assert.equal(executions,1);assert.deepEqual(rows.get(saved.id),before);
 assert.equal((await call({action:'mobile_execute',id:saved.id,config:{...config,url:'https://viproomertest5.vercel.app/api/otro'},variables})).code,400);
 assert.equal((await call({action:'mobile_execute',id:saved.id,config,variables:{...variables,id_sesion:'real_other'}})).code,400);
 assert.equal((await call({action:'mobile_load',id:saved.id},'stranger')).code,403);assert.equal(executions,1);
});
