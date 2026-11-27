import test from 'node:test';import assert from 'node:assert/strict';
import {createAgentApiExecutor} from '../lib/studio/agent-api-execution.mjs';
import {signAgentContext,verifyAgentContext,AGENT_CONTEXT_HEADER} from '../lib/studio/agent-context-ticket.mjs';
import {createHttpApiConfig,prepareHttpRequest} from '../lib/studio/http-api.mjs';
const runtimeId='97383208-3a65-47d4-a34e-f919d7bc9c39',secret='synthetic-agent-backend-secret-at-least-32-characters';
test('the internal transport pins prompts and simulation without modifying the saved endpoint',async()=>{
  const config={...createHttpApiConfig(),method:'POST',url:'https://viproomertest5.vercel.app/api/chatExtractWithRespuestaIAHandler1',bodyFormat:'json',body:'{"session_id":"{{session_id}}","user_message":"{{message}}"}'},original=structuredClone(config);
  const execute=createAgentApiExecutor({runtimeId,simulation:true,backendToken:secret,allowedOrigins:new Set(['https://viproomertest5.vercel.app']),credentials:{get:async()=>{throw Error('none expected');}},execute:async(transport,options)=>{
    assert.equal(transport.url,'https://viproomertest5.vercel.app/api/agentExecute.mjs');const prepared=prepareHttpRequest(transport,options.variables);const body=JSON.parse(prepared.body);assert.equal(body.simulation,true);assert.equal(body.user_message,'Hola {{literal}}');
    assert.equal(verifyAgentContext(prepared.headers[AGENT_CONTEXT_HEADER],body,secret).runtimeId,runtimeId);
    return{ok:true,status:200,body:{respuesta:'Bien'},request:{privateTicket:'never return this'}};
  }});
  const result=await execute(config,{session_id:'studio_'+runtimeId,message:'Hola {{literal}}'},{sessionId:'studio_'+runtimeId});
  assert.deepEqual(config,original);assert.equal(result.status,200);assert.equal(result.request,undefined);
});
test('a signed prompt context rejects body changes, forged tickets and expiry',()=>{
  const body={session_id:'one'},ticket=signAgentContext({runtimeId,path:'/api/entryPoint',body,now:1000},secret);
  assert.throws(()=>verifyAgentContext(ticket,{session_id:'two'},secret,{now:1100}));assert.throws(()=>verifyAgentContext(ticket,body,'different-secret-which-is-long-enough',{now:1100}));assert.throws(()=>verifyAgentContext(ticket,body,secret,{now:122000}));
});
test('the agent simulator blocks external side effects and mismatched session IDs',async()=>{
  let calls=0;const execute=createAgentApiExecutor({runtimeId,simulation:true,backendToken:secret,credentials:{},execute:async()=>{calls++;}});
  await assert.rejects(execute({...createHttpApiConfig(),url:'https://external.example.com'},{},{sessionId:'one'}),/entorno de prueba aislado/u);
  await assert.rejects(execute({...createHttpApiConfig(),url:'https://viproomertest5.vercel.app/api/entryPoint',method:'POST',bodyFormat:'json',body:'{"session_id":"other"}'},{},{sessionId:'one'}),/identificador/u);assert.equal(calls,0);
  for(const body of [{session_id:'other',id_sesion:'one'},{session_id:'one',id_sesion:'other'},{id_sesion:'one'}])await assert.rejects(execute({...createHttpApiConfig(),url:'https://viproomertest5.vercel.app/api/chatExtractWithRespuestaIAHandler1',method:'POST',bodyFormat:'json',body:JSON.stringify(body)},{},{sessionId:'one'}),/identificador/u);
  assert.equal(calls,0);
});
