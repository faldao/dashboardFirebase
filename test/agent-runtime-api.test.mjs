import test from 'node:test';import assert from 'node:assert/strict';
import {createAgentRuntimeHandler} from '../api/agent-runtime.mjs';
import {createAgentRuntimeStore} from '../lib/studio/agent-runtime-store.mjs';
import {fixture,KEY,OWNER,PHONE,input} from './agents-fixture.mjs';
const token='synthetic-internal-runtime-token-longer-than-32-characters';
async function setup(){
  const app=fixture(),runtime=createAgentRuntimeStore(app.database,KEY),agent=await app.store.create(input(),OWNER),seen=[];
  const handler=createAgentRuntimeHandler({services:async()=>({store:app.store,runtime,uids:new Set([OWNER,'owner-two']),auth:{verifyIdToken:async value=>({uid:value==='anonymous'?OWNER:value,firebase:{sign_in_provider:value==='anonymous'?'anonymous':'password'}})},credentials:{},allowedOrigins:new Set()}),env:{RESERVATION_IDENTIFICATION_TOKEN:token},executor:()=>async()=>{throw Error('unexpected API');},runTurn:async options=>{
    seen.push(options);return{state:{done:true},messages:[{key:'answer',text:options.workspace.prompts[0].texto.contenido}],status:'awaiting_input'};
  }});
  async function call(body,bearer=OWNER){const res={setHeader(){},status(value){this.code=value;return this;},json(value){this.body=value;return this;}};await handler({method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+bearer},body},res);return res;}
  return{...app,runtime,agent,seen,call};
}
test('development simulation freezes its own prompt revision while WhatsApp executes the published revision',async()=>{
  const app=await setup();await app.store.implement(app.agent.id,{expectedRevision:1},OWNER);
  const workspace=structuredClone(app.agent.workspace);workspace.prompts[0].texto.contenido='Edited draft only';await app.store.save(app.agent.id,{expectedRevision:1,workspace},OWNER);
  const draft=await app.call({action:'test_start',agentId:app.agent.id});assert.equal(draft.code,200);assert.equal(draft.body.messages[0].text,'Edited draft only');
  const live=await app.call({action:'whatsapp_turn',phoneNumberId:PHONE,from:'5491112345678',eventId:'provider-one',message:'Hola'},token);assert.equal(live.code,200);assert.notEqual(live.body.messages[0].text,'Edited draft only');assert.equal(live.body.revision,1);assert.equal(live.body.simulation,false);
  const duplicate=await app.call({action:'whatsapp_turn',phoneNumberId:PHONE,from:'5491112345678',eventId:'provider-one',message:'Hola'},token);assert.equal(duplicate.body.duplicate,true);assert.equal(app.seen.length,2);
});
test('anonymous, unlisted, cross-agent, cross-owner and browser context requests are denied',async()=>{
  const app=await setup(),draft=await app.call({action:'test_start',agentId:app.agent.id});
  for(const bearer of ['anonymous','unlisted'])assert.equal((await app.call({action:'test_start',agentId:app.agent.id},bearer)).code,403);
  assert.equal((await app.call({action:'context',runtimeId:draft.body.runtimeId})).code,403);
  assert.equal((await app.call({action:'resolve',phoneNumberId:PHONE})).code,403);
  assert.equal((await app.call({action:'test_turn',agentId:app.agent.id,runtimeId:draft.body.runtimeId,eventId:'x',message:'Hola'},'owner-two')).code,404);
  assert.equal((await app.call({action:'test_turn',agentId:crypto.randomUUID(),runtimeId:draft.body.runtimeId,eventId:'x',message:'Hola'})).code,404);
  assert.equal((await app.call({action:'test_start',agentId:app.agent.id},token)).code,403);
});
test('the internal context returns only frozen prompts and identity, never replay fixtures or another draft',async()=>{
  const app=await setup(),draft=await app.call({action:'test_start',agentId:app.agent.id}),context=await app.call({action:'context',runtimeId:draft.body.runtimeId},token);
  assert.equal(context.code,200);assert.deepEqual(Object.keys(context.body).sort(),['agentId','prompts','revision','snapshotId','version']);assert.deepEqual(context.body.prompts,app.agent.workspace.prompts);assert.equal(context.body.state,undefined);
});
