import test from 'node:test';
import assert from 'node:assert/strict';
import {crearConversacionSimple} from '../../ViproomerChatbotBackend/lib/conversacion-simple/service.mjs';
import {crearBusquedaReservaSimple} from '../../ViproomerChatbotBackend/lib/conversacion-simple/buscar-service.mjs';
import {createSimpleConversationWorkspace,RESERVATION_SEARCH_FLOW_ID} from '../lib/studio/simple-conversation-flows.mjs';
import {prepareMobileTest,prepareMobileExecution} from '../lib/studio/mobile-tests.mjs';
import {prepareHttpRequest} from '../lib/studio/http-api.mjs';
import {simulateFlow} from '../lib/studio/flow-preview.mjs';
import {SIMPLE_TEST_PHONE} from '../lib/studio/simulation-context.mjs';

const SNAPSHOT='54a4c66b-ae10-4cf5-a63b-601f4120cf20';
const SESSION=`studio_${SNAPSHOT}_b09bc66d-a789-46c3-8ab3-96028059c089`;
const reservation={id:'106_42',property_id:'106',property_name:'Casa de prueba',wubook_reservation_id:'42',guest_name:'Ale Ludueña',arrival_date:'2026-11-26',departure_date:'2026-11-29',room_document_ids:[],guest_count:4,requires_import:true,source:'wubook'};

function model(id,input){
  const message=input.mensaje_huesped;
  if(id==='INICIO_CONVERSACION_SILENCIOSO')return{intencion:/reserva/u.test(message)?'identificar_reserva':'sin_definir',datos:/soy Ale/u.test(message)?{nombre_usuario:'Ale Ludueña'}:{}};
  if(id==='INICIO_CONVERSACION_CONVERSACIONAL')return{respuesta:input.intencion==='sin_definir'?'Hola, Ale. ¿En qué puedo ayudarte?':''};
  if(id==='DATOS_USUARIO_SILENCIOSO')return{intencion:input.confirmacion_pendiente&&message==='sí'?'datos_confirmados':'continuar',datos:message==='está a mi nombre'?{nombre_titular:input.contexto.nombre_usuario}:message==='ale@example.com'?{correo:'ale@example.com'}:{}};
  if(id==='DATOS_USUARIO_CONVERSACIONAL')return{respuesta:input.pregunta_confirmacion||(!input.contexto.nombre_titular?'¿La reserva está a tu nombre, Ale?':'¿Qué correo preferís usar?')};
  if(id==='BUSQUEDA_RESERVA_SILENCIOSO')return{intencion:message==='volver atrás'?'volver_atras':message==='cambiemos de consulta'?'cambiar_intencion':'continuar',datos:message==='para el 26'?{fecha_ingreso:'26'}:{},confirmar_fecha:input.pendientes.fecha&&message==='sí',confirmar_reserva:input.pendientes.reserva&&message==='sí',confirmar_contactos:input.pendientes.contactos&&message==='sí',seleccion_telefono:message==='prefiero los datos que te di'?'actual':null,seleccion_correo:message==='prefiero los datos que te di'?'actual':null,evidencia:message};
  assert.equal(id,'BUSQUEDA_RESERVA_CONVERSACIONAL');
  return{respuesta:input.pregunta||input.resultado.texto_base};
}

function app({differentContacts=false}={}){
  const snapshot={...prepareMobileTest(createSimpleConversationWorkspace({version:2})),id:SNAPSHOT},fixtures={},states=new Map(),calls=[],llms=[],searches=[],reads=[];
  const sesiones={cargar:async id=>states.has(id)?structuredClone(states.get(id)):null,guardar:async(id,next,revision,create)=>{if((!states.has(id)&&!create)||(states.get(id)?.revision||0)!==revision)return false;states.set(id,structuredClone(next));return true;}};
  const llamarIA=async(id,input)=>{llms.push({id,input:structuredClone(input)});return model(id,input);};
  const simple=crearConversacionSimple({sesiones,llamarIA});
  const buscar=crearBusquedaReservaSimple({sesiones,llamarIA,clock:()=>Date.UTC(2026,10,20,15),buscarReservas:async input=>{searches.push(input);assert.equal(input.property,undefined);return{ok:true,status:'unique',count:1,candidates:[reservation],reservation,requires_channel_code:false};},leerReserva:async input=>{reads.push(input);assert.equal(input.read_only,true);assert.equal(input.guest,undefined);return{ok:true,session_id:SESSION,status:'ready',read_only:true,write_performed:false,reservation:{...reservation,units:[{id:'u1',name:'Departamento 109',code:'109'}]},guest:{phone:SIMPLE_TEST_PHONE,email:'ale@example.com'},wubook_guest:{phone:differentContacts?'+5491112345678':SIMPLE_TEST_PHONE,email:differentContacts?'otro@example.com':'ale@example.com'}};}});
  const run=()=>simulateFlow({flow:snapshot.flows.find(f=>f.id===snapshot.flowId),flows:snapshot.flows,genericApis:snapshot.genericApis,stepInputHistory:fixtures,sessionId:SESSION,initialContext:{telefono_conversacion:SIMPLE_TEST_PHONE}});
  const save=(entry,value)=>{(fixtures[`${entry.flowId}:${entry.stepId}`]||=[]).push(value);};
  return{calls,llms,searches,reads,states,run,send(message){const entry=run().trace.at(-1);assert.equal(entry.awaitingInput,'reply');save(entry,message);},async drive(){for(let index=0;index<12;index++){const result=run(),entry=result.trace.at(-1);if(entry.awaitingInput!=='http')return result;const flow=snapshot.flows.find(f=>f.id===entry.flowId),step=flow.steps.find(s=>s.id===entry.stepId),request=flow.apis.find(a=>a.id===step.operation).request;const prepared=prepareMobileExecution(snapshot,request,entry.inputs),materialized=prepareHttpRequest(prepared.config,prepared.variables),body=JSON.parse(materialized.body),path=new URL(materialized.url).pathname;
      assert.deepEqual(Object.keys(body),['id_sesion','mensaje_huesped','respuesta_anterior','historial_conversacion','contexto']);assert.equal(body.id_sesion,SESSION);
      const before=llms.length;const output=path==='/api/buscarReserva'?await buscar(body):await simple(path==='/api/inicioConversacion'?'inicio':'datos',body);assert.equal(llms.length-before,2);
      calls.push({path,body,output});save(entry,{ok:true,status:200,body:output});}assert.fail('Bucle sin esperar al huésped');}};
}

async function identifyGuest(subject,{offerEmail=false}={}){let result;for(const message of ['Hola, soy Ale Ludueña','tengo una reserva',...(offerEmail?['ale@example.com']:[]),'está a mi nombre']){subject.send(message);result=await subject.drive();}assert.equal(result.trace.at(-1).flowId,RESERVATION_SEARCH_FLOW_ID);assert.match(result.trace.at(-1).message,/fecha/iu);assert.equal(subject.searches.length,0);assert.equal(result.variables.contexto.nombre_titular,'Ale Ludueña');assert.notEqual(result.variables.contexto.contactos_confirmados,true);if(!offerEmail)assert.equal(result.variables.contexto.correo,undefined);return result;}

test('tres flujos conectados buscan en todas, leen detalle sin escribir y conservan historia y contactos',async()=>{
  const subject=app();await identifyGuest(subject);
  subject.send('para el 26');let result=await subject.drive();assert.match(result.trace.at(-1).message,/26.*noviembre.*2026/iu);assert.equal(subject.searches.length,0);
  subject.send('sí');result=await subject.drive();
  assert.equal(result.status,'awaiting_input');assert.match(result.trace.at(-1).message,/reserva.*Ale Ludueña/iu);assert.match(result.trace.at(-1).message,/Departamento 109/u);assert.match(result.trace.at(-1).message,/personas: 4/u);assert.equal(result.variables.contexto.reserva.cantidad_personas,4);
  subject.send('sí');result=await subject.drive();
  assert.equal(result.status,'awaiting_input');assert.match(result.trace.at(-1).message,/contacto futuro/iu);assert.equal(result.variables.contexto.contactos_confirmados,false);
  subject.send('sí');result=await subject.drive();
  assert.equal(result.status,'finished');assert.equal(result.variables.intencion,'reserva_identificada');assert.equal(result.variables.id_sesion,SESSION);assert.equal(subject.searches.length,1);assert.equal(subject.reads.length,1);
  assert.equal(result.variables.contexto.reserva.propiedad_nombre,'Casa de prueba');assert.equal(result.variables.contexto.reserva.unidades[0].id,'u1');assert.equal(result.variables.contexto.telefono,SIMPLE_TEST_PHONE);assert.equal(result.variables.contexto.correo,'ale@example.com');assert.equal(result.variables.contexto.contactos_confirmados,true);
  assert.deepEqual(subject.states.get(SESSION).historial_conversacion,result.variables.conversation_history);
  assert.equal(result.variables.conversation_history.some(t=>/búsqueda.*pendiente/iu.test(t.content)),false);
  assert.equal(subject.calls.filter(c=>c.path==='/api/buscarReserva').length,5);assert.equal(subject.llms.length,subject.calls.length*2);
});

test('si los contactos difieren, una respuesta ambigua no avanza y la elección no vuelve a consultar APIs',async()=>{
  const subject=app({differentContacts:true});await identifyGuest(subject,{offerEmail:true});subject.send('para el 26');await subject.drive();subject.send('sí');let result=await subject.drive();assert.match(result.trace.at(-1).message,/Departamento 109/u);subject.send('sí');result=await subject.drive();assert.equal(result.status,'awaiting_input');assert.equal(result.variables.intencion,'continuar');assert.match(result.trace.at(-1).message,/contacto futuro/iu);
  subject.send('sí');result=await subject.drive();assert.equal(result.variables.intencion,'continuar');assert.equal(result.variables.contexto.contactos_confirmados,false);
  subject.send('prefiero los datos que te di');result=await subject.drive();assert.match(result.trace.at(-1).message,/Confirmás/iu);subject.send('sí');result=await subject.drive();
  assert.equal(result.status,'finished');assert.equal(result.variables.intencion,'reserva_identificada');assert.equal(subject.searches.length,1);assert.equal(subject.reads.length,1);assert.equal(result.variables.contexto.telefono,SIMPLE_TEST_PHONE);assert.equal(result.variables.contexto.correo,'ale@example.com');
});
