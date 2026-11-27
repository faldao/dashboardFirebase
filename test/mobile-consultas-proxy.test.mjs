import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudioHttpHandler} from '../api/studio-http.mjs';
import {prepareMobileConsultasRequest} from '../lib/studio/mobile-consultas-request.mjs';
import {createSimpleConversationWorkspace} from '../lib/studio/simple-conversation-flows.mjs';
import {prepareMobileTest} from '../lib/studio/mobile-tests.mjs';
const ID='397af827-46dc-4124-908d-b1ad6330ce31';
const SESSION=`studio_${ID}_84d0d760-1fca-4538-98a4-55358ca50159`;
const ORIGIN='https://viproomertest5.vercel.app';
const snapshot={...prepareMobileTest(createSimpleConversationWorkspace()),id:ID};
const payload=extra=>({action:'mobile_consultas_poll',id:ID,id_sesion:SESSION,...extra});
const call=async(handler,body,token='operator')=>handler({method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body},
  {setHeader(){},status(code){this.code=code;return this;},json(data){return{status:this.code,data};}});

test('proxy de novedades vincula snapshot, sesión y endpoint fijo sin usar URL, número ni token del navegador',()=>{
  const config=prepareMobileConsultasRequest(snapshot,payload({desde:'notificacion_1',url:'https://intruso.example/api',token:'fake',telefono:'+12345678'}));
  assert.equal(config.url,`${ORIGIN}/api/consultasNovedades`);assert.equal(config.credentialId,'ca5e57db-2e79-4cfb-a51b-d6ca17e96363');
  assert.deepEqual(JSON.parse(config.body),{id_sesion:SESSION,desde:'notificacion_1'});
  for(const id_sesion of ['uuid',SESSION.replace(ID,'397af827-46dc-4124-908d-b1ad6330ce32'),SESSION+'x'])assert.throws(()=>prepareMobileConsultasRequest(snapshot,payload({id_sesion})),{status:400});
  const v3={...prepareMobileTest(createSimpleConversationWorkspace({version:3})),id:ID};
  assert.throws(()=>prepareMobileConsultasRequest(v3,payload()),{status:400});
});

test('respuesta del anfitrión de prueba admite cuatro alcances y únicamente query simple válida',()=>{
  for(const alcance of ['general','property','unit','reserva']){
    const config=prepareMobileConsultasRequest(snapshot,payload({action:'mobile_consultas_reply',id_consulta:'consulta_simple_abc',respuesta:' Respuesta de prueba. ',alcance,simulation:false}));
    assert.equal(config.url,`${ORIGIN}/api/consultasRespuestaPrueba`);
    assert.deepEqual(JSON.parse(config.body),{id_sesion:SESSION,id_consulta:'consulta_simple_abc',respuesta:'Respuesta de prueba.',alcance});
  }
  for(const extra of [{id_consulta:'legacy_query'},{respuesta:''},{respuesta:'x'.repeat(4001)},{alcance:'production'}])assert.throws(()=>prepareMobileConsultasRequest(snapshot,payload({action:'mobile_consultas_reply',id_consulta:'consulta_simple_abc',respuesta:'Una respuesta',alcance:'unit',...extra})),{status:400});
});

test('acciones nuevas requieren operador y propiedad privada del snapshot antes de ejecutar con credencial del servidor',async()=>{
  const calls=[];
  const handler=createStudioHttpHandler({services:async()=>({auth:{verifyIdToken:async token=>({uid:token,firebase:{sign_in_provider:'password'}})},uids:new Set(['operator']),allowedOrigins:new Set([ORIGIN]),
    mobileTests:{load:async(id,uid)=>{assert.equal(id,ID);assert.equal(uid,'operator');return snapshot;}},
    credentials:{get:async(id,type)=>{assert.equal(type,'bearer');return{type,origin:ORIGIN,token:'server_only_secret'};}}}),
    execute:async(config,options)=>{calls.push({config,options});return{ok:true,status:200,body:{id_sesion:SESSION,notificaciones:[],pendientes:[]}};}});
  assert.equal((await call(handler,payload(),'other')).status,403);assert.equal(calls.length,0);
  const result=await call(handler,payload());assert.equal(result.status,200);assert.deepEqual(result.data.result.notificaciones,[]);
  assert.equal(calls.length,1);assert.equal(calls[0].options.credential.token,'server_only_secret');assert.doesNotMatch(JSON.stringify(result),/server_only_secret/u);
});

test('un snapshot de otro operador falla sin tocar el backend de consultas',async()=>{
  let executed=0;
  const handler=createStudioHttpHandler({services:async()=>({auth:{verifyIdToken:async()=>({uid:'operator',firebase:{sign_in_provider:'password'}})},uids:new Set(['operator']),
    mobileTests:{load:async()=>{const {StudioHttpError}=await import('../lib/studio/http-api-secrets.mjs');throw new StudioHttpError(404,'Prueba no disponible.');}},credentials:{get:async()=>assert.fail('No debe leer secretos')}}),execute:async()=>{executed++;}});
  assert.equal((await call(handler,payload())).status,404);assert.equal(executed,0);
});
