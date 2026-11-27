import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimpleConversationWorkspace, RESERVATION_SEARCH_FLOW_ID, FUTURE_RESERVATION_FLOW_ID, CONSULTAS_FLOW_ID } from '../lib/studio/simple-conversation-flows.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';
import { prepareMobileTest, prepareMobileExecution } from '../lib/studio/mobile-tests.mjs';
import { prepareHttpRequest } from '../lib/studio/http-api.mjs';

const SESSION='studio_397af827-46dc-4124-908d-b1ad6330ce31_84d0d760-1fca-4538-98a4-55358ca50159';
const reservations=[2,3,8].map(number=>({id:`reservation_${number}`,propiedad_id:'lodge',propiedad_nombre:'Lodge de prueba',fecha_ingreso:'2026-11-24',fecha_salida:'2026-11-26',cantidad_personas:number,unidades:[{id:`unit_${number}`,nombre:`Casa ${number}`}]}));
const context={nombre_titular:'Titular de prueba',contactos_confirmados:true,reservas:reservations};
const individual=[
 {pedido_indice:0,pregunta:'¿Cuáles son las fechas de las tres reservas?',decision:'responder',estado:'respondida',respuesta:'Las tres: del 24 al 26 de noviembre.',fuente:{tipo:'reserva'},reservas_refs:reservations.map(row=>row.id)},
 {pedido_indice:1,pregunta:'¿Hay cuna en Casa 8?',decision:'consultar_anfitrion',estado:'esperando_anfitrion',respuesta:'',fuente:{tipo:'ninguna'},reserva_ref:'reservation_8',alcance:{unit_id:'unit_8'}},
];

test('Studio carries all confirmed reservations through search, Futura and Consultas without a singleton projection',()=>{
 const snapshot={...prepareMobileTest(createSimpleConversationWorkspace()),id:'397af827-46dc-4124-908d-b1ad6330ce31'};
 const flow=id=>snapshot.flows.find(row=>row.id===id), search=flow(RESERVATION_SEARCH_FLOW_ID), future=flow(FUTURE_RESERVATION_FLOW_ID);
 const history={};
 const reply=(intention,nextContext)=>({status:200,ok:true,body:{id_sesion:SESSION,intencion:intention,respuesta:'',contexto:structuredClone(nextContext),historial_conversacion:[]}});
 history[`${search.id}:${search.startStepId}`]=[reply('reserva_identificada',context)];
 const run=()=>simulateFlow({flow:search,flows:snapshot.flows,genericApis:snapshot.genericApis,sessionId:SESSION,stepInputHistory:history});
 let next=run().trace.at(-1);
 assert.equal(next.flowId,FUTURE_RESERVATION_FLOW_ID);assert.equal(next.awaitingInput,'http');
 assert.deepEqual(next.inputs.contexto.reservas,reservations);assert.equal(next.inputs.contexto.reserva,undefined);
 history[`${future.id}:${future.startStepId}`]=[reply('consultar',context)];
 next=run().trace.at(-1);
 assert.equal(next.flowId,CONSULTAS_FLOW_ID);assert.equal(next.awaitingInput,'http');
 assert.deepEqual(next.inputs.contexto.reservas,reservations);assert.equal(next.inputs.contexto.reserva,undefined);
 const consultas=flow(CONSULTAS_FLOW_ID),step=consultas.steps.find(row=>row.id===next.stepId),request=consultas.apis.find(row=>row.id===step.operation).request;
 const prepared=prepareMobileExecution(snapshot,request,next.inputs),http=prepareHttpRequest(prepared.config,prepared.variables);
 assert.deepEqual(JSON.parse(http.body).contexto.reservas,reservations);
 assert.equal(JSON.parse(http.body).contexto.reserva,undefined);
});

test('Studio preserves the complete ordered individual results on the next conversational turn',()=>{
 const snapshot={...prepareMobileTest(createSimpleConversationWorkspace()),id:'397af827-46dc-4124-908d-b1ad6330ce31'};
 const consultas=snapshot.flows.find(row=>row.id===CONSULTAS_FLOW_ID);
 const values={...context,respuestas_individuales:individual};
 const history={
  [`${consultas.id}:${consultas.startStepId}`]:[{status:200,ok:true,body:{id_sesion:SESSION,intencion:'respondida',respuesta:'Las tres reservas son del 24 al 26. La cuna en Casa 8 queda pendiente.',contexto:values,historial_conversacion:[]}}],
 };
 let result=simulateFlow({flow:consultas,flows:snapshot.flows,genericApis:snapshot.genericApis,sessionId:SESSION,stepInputHistory:history});
 const waiting=result.trace.at(-1);assert.equal(waiting.awaitingInput,'reply');
 history[`${consultas.id}:${waiting.stepId}`]=['¿Y el estacionamiento?'];
 result=simulateFlow({flow:consultas,flows:snapshot.flows,genericApis:snapshot.genericApis,sessionId:SESSION,stepInputHistory:history});
 const next=result.trace.at(-1);assert.equal(next.awaitingInput,'http');
 assert.deepEqual(next.inputs.contexto.reservas,reservations);
 assert.deepEqual(next.inputs.contexto.respuestas_individuales,individual);
 assert.equal(next.inputs.mensaje_huesped,'¿Y el estacionamiento?');
});
