import assert from 'node:assert/strict';
import test from 'node:test';
import {createStudioHttpHandler} from '../api/studio-http.mjs';
import {createMobileTestStore} from '../lib/studio/mobile-tests.mjs';
import {createInitialMobileWorkspace} from '../lib/studio/mobile-default.mjs';
import {prepareHttpRequest} from '../lib/studio/http-api.mjs';
import {allowsTemporarySimulatorAccess,TEMPORARY_SIMULATOR_ACCESS} from '../lib/studio/simulator-test-access.mjs';

const OWNER='authorized-operator';
const ACCESS=TEMPORARY_SIMULATOR_ACCESS;
const START=Date.parse(ACCESS.startsAt),END=Date.parse(ACCESS.expiresAt);
const SNAPSHOT=ACCESS.snapshotId;
const OTHER='02190433-baf6-4cc5-98b4-8b92750741a4';
const SESSION=`studio_${SNAPSHOT}_455c03a1-b646-4765-becf-6bc6ecef6df1`;
const custom={uid:OWNER,firebase:{sign_in_provider:'custom'}};

function call(handler,body,token='custom'){
 const headers={'content-type':'application/json'};
 if(token!==null)headers.authorization=`Bearer ${token}`;
 return handler({method:'POST',body,headers},{setHeader(){},status(code){this.code=code;return this;},json(body){return{code:this.code,body};}});
}

async function fixture({at=START+1000,storedOwner=OWNER,access=ACCESS}={}){
 let time=at,executions=0,provisions=0,credentialLists=0,servicesCalls=0;
 const records=new Map();
 const collection={doc:id=>({create:async value=>{if(records.has(id))throw Object.assign(new Error(),{code:6});records.set(id,structuredClone(value));},get:async()=>({exists:records.has(id),data:()=>records.get(id)})})};
 const store=createMobileTestStore(collection,Buffer.alloc(32,61),{now:()=>time,createDefault:createInitialMobileWorkspace});
 await store.create(createInitialMobileWorkspace(),storedOwner,SNAPSHOT);
 const loaded=await store.load(SNAPSHOT,storedOwner);
 const config=loaded.flows.find(flow=>flow.id===loaded.flowId).apis[0].request;
 const auth={verifyIdToken:async(token,checkRevoked)=>{
  assert.equal(checkRevoked,true,'revocation checks are mandatory even during the exception');
  if(token==='revoked')throw Object.assign(new Error(),{code:'auth/id-token-revoked'});
  if(token==='invalid')throw Object.assign(new Error(),{code:'auth/invalid-id-token'});
  if(token==='custom')return structuredClone(custom);
  if(token==='intruder')return{uid:'other-operator',firebase:{sign_in_provider:'custom'}};
  if(token==='anonymous')return{uid:OWNER,firebase:{sign_in_provider:'anonymous'}};
  if(['password','google.com'].includes(token))return{uid:OWNER,firebase:{sign_in_provider:token}};
  throw Object.assign(new Error(),{code:'auth/invalid-id-token'});
 }};
 const handler=createStudioHttpHandler({clock:()=>time,simulatorTestAccess:access,
  services:async()=>{servicesCalls++;return{auth,uids:new Set([OWNER]),mobileTests:store,allowedOrigins:new Set(['https://viproomertest5.vercel.app']),
   credentials:{get:async()=>{throw new Error('This fixture must not expose a credential');},list:async()=>{credentialLists++;return[];}},ensureManagedCredential:async()=>{provisions++;}};},
  execute:async(request,options)=>{executions++;const body=JSON.parse(prepareHttpRequest(request,options.variables).body);assert.equal(body.simulation,true);assert.equal(body.session_id,SESSION);return{ok:true,status:200,durationMs:1,body:{session_id:body.session_id}};},
 });
 return{handler,store,config,records,setTime:value=>{time=value;},get executions(){return executions;},get provisions(){return provisions;},get credentialLists(){return credentialLists;},get servicesCalls(){return servicesCalls;},load:{action:'mobile_load',id:SNAPSHOT},execute:{action:'mobile_execute',id:SNAPSHOT,config,variables:{session_id:SESSION,user_message:'Hola, soy Mariela'}}};
}

test('custom autorizado carga y ejecuta solamente el snapshot privado, conservando simulation y sesión',async()=>{
 const app=await fixture();
 const loaded=await call(app.handler,app.load);
 assert.equal(loaded.code,200);assert.equal(loaded.body.snapshot.id,SNAPSHOT);
 const executed=await call(app.handler,app.execute);
 assert.equal(executed.code,200);assert.equal(executed.body.result.body.session_id,SESSION);
 assert.equal(app.executions,1);assert.equal(app.provisions,1);assert.equal(app.credentialLists,0);
});

test('ventana de servidor incluye el inicio y excluye exactamente el vencimiento',async()=>{
 const app=await fixture();
 for(const[time,status]of [[START-1,403],[START,200],[END-1,200],[END,403],[END+1,403]]){
  app.setTime(time);assert.equal((await call(app.handler,app.load)).code,status,String(time));
 }
 assert.equal(app.executions,0);
});

test('el cuerpo de la solicitud no extiende ni sustituye la ventana vencida del servidor',async()=>{
 const app=await fixture();app.setTime(END);
 const payload={...app.load,expiresAt:'2099-01-01T00:00:00.000Z',startsAt:'2026-01-01T00:00:00.000Z',now:START,clock:START,simulatorTestAccess:{...ACCESS,expiresAt:'2099-01-01T00:00:00.000Z'}};
 assert.equal((await call(app.handler,payload)).code,403);assert.equal(app.provisions,0);
});

for(const[token,status]of [[null,401],['invalid',401],['revoked',401],['anonymous',403],['intruder',403]]){
 test(`la excepción mantiene controles de token y UID: ${token??'sin token'}`,async()=>{
  const app=await fixture();assert.equal((await call(app.handler,app.load,token)).code,status);
  assert.equal(app.executions,0);assert.equal(app.provisions,0);
  if(token===null)assert.equal(app.servicesCalls,0);
 });
}

test('un custom no obtiene acceso a otras acciones, aunque use el mismo snapshot',async()=>{
 const app=await fixture();
 for(const action of ['setup','list','create','test','mobile_create','mobile_consultas_reply','resguardo_crear','resguardo_listar','resguardo_cargar']){
  assert.equal((await call(app.handler,{...app.execute,action})).code,403,action);
 }
 assert.equal(app.executions,0);assert.equal(app.provisions,0);assert.equal(app.credentialLists,0);
});

test('simular host admite consulta y respuesta privada, mantiene prohibidas FAQ compartidas y vence igual',()=>{
 const poll={id:SNAPSHOT,action:'mobile_consultas_poll'},reply={id:SNAPSHOT,action:'mobile_consultas_reply',alcance:'reserva'};
 assert.equal(allowsTemporarySimulatorAccess(custom,poll,START+1000,ACCESS),true);assert.equal(allowsTemporarySimulatorAccess(custom,reply,START+1000,ACCESS),true);
 for(const alcance of ['unit','property','general',undefined])assert.equal(allowsTemporarySimulatorAccess(custom,{...reply,alcance},START+1000,ACCESS),false);
 for(const payload of [poll,reply]){assert.equal(allowsTemporarySimulatorAccess(custom,payload,END,ACCESS),false);assert.equal(allowsTemporarySimulatorAccess(custom,{...payload,id:OTHER},START+1000,ACCESS),false);}
});

test('custom no carga ni ejecuta default, simple, otro ID o un ID ausente',async()=>{
 const app=await fixture();
 for(const id of ['default','simple',OTHER,undefined])for(const action of ['mobile_load','mobile_execute']){
  assert.equal((await call(app.handler,{...app.execute,id,action})).code,403,`${action}:${id}`);
 }
 assert.equal(app.executions,0);assert.equal(app.provisions,0);
});

test('la excepción no evita la verificación del propietario dentro del depósito real',async()=>{
 const app=await fixture({storedOwner:'someone-else'});
 assert.equal((await call(app.handler,app.load)).code,404);
 assert.equal((await call(app.handler,app.execute)).code,404);
 assert.equal(app.executions,0);
});

test('custom no ejecuta una configuración API ajena al snapshot inmutable',async()=>{
 const app=await fixture();
 const result=await call(app.handler,{...app.execute,config:{...app.config,url:'https://viproomertest5.vercel.app/api/changeReservation'}});
 assert.equal(result.code,400);assert.match(result.body.error,/no pertenece/u);assert.equal(app.executions,0);
});

test('custom no ejecuta la API con una sesión real o de otro snapshot',async()=>{
 const app=await fixture();
 for(const session_id of ['real-session',`studio_${OTHER}_455c03a1-b646-4765-becf-6bc6ecef6df1`]){
  const result=await call(app.handler,{...app.execute,variables:{...app.execute.variables,session_id}});
  assert.equal(result.code,400);assert.equal(app.executions,0);
 }
});

for(const provider of ['password','google.com']){
 test(`${provider} conserva acceso habitual incluso fuera de la ventana temporal`,async()=>{
  const app=await fixture();app.setTime(END+1000);
  assert.equal((await call(app.handler,{action:'list'},provider)).code,200);
  assert.equal((await call(app.handler,app.load,provider)).code,200);
  assert.equal((await call(app.handler,app.execute,provider)).code,200);
  assert.equal(app.credentialLists,1);assert.equal(app.executions,1);
 });
}

test('la excepción falla cerrada ante configuración inválida o una ventana superior a24 horas',()=>{
 const payload={action:'mobile_load',id:SNAPSHOT};
 for(const access of [null,{}, {...ACCESS,startsAt:'invalid'}, {...ACCESS,expiresAt:ACCESS.startsAt}, {...ACCESS,expiresAt:new Date(END+1).toISOString()}]){
  assert.equal(allowsTemporarySimulatorAccess(custom,payload,START+1000,access),false);
 }
 assert.equal(allowsTemporarySimulatorAccess(custom,payload,NaN,ACCESS),false);
 assert.equal(allowsTemporarySimulatorAccess(custom,payload,Infinity,ACCESS),false);
});
