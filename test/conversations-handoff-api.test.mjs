import test from 'node:test';
import assert from 'node:assert/strict';
import {createConversationsHandler} from '../api/conversations.mjs';
const auth={verifyIdToken:async()=>({uid:'operator-real',firebase:{sign_in_provider:'password'}})};
const services=async()=>({auth,uids:new Set(['operator-real']),backendToken:'existing-integration-test-token'});
const call=(handler,body)=>handler({method:'POST',url:'/',body,headers:{authorization:'Bearer operator-session','content-type':'application/json'}},{setHeader(){},status(code){this.code=code;return this;},json(data){return{status:this.code,data};}});

test('resolver el seguimiento envía sólo el caso y conversación vigentes con identidad de operador validada',async()=>{
  let payload,endpoint;
  const handler=createConversationsHandler({services,fetchImpl:async(url,options)=>{endpoint=url;payload=JSON.parse(options.body);return Response.json({conversation:{id:'chat',botPaused:true,handoff:{id:'a'.repeat(64),status:'resolved'}}});}});
  const result=await call(handler,{action:'handoff_resolve',conversationId:'chat',handoffId:'a'.repeat(64),operatorId:'forged',recipient:'forged-host',pauseAfterSend:true,url:'https://untrusted.invalid'});
  assert.equal(result.status,200);assert.equal(result.data.conversation.botPaused,true);
  assert.equal(endpoint,'https://viproomertest5.vercel.app/api/whatsappConversations.mjs');
  assert.deepEqual(payload,{action:'handoff_resolve',operatorId:'operator-real',conversationId:'chat',handoffId:'a'.repeat(64)});
});
test('una simulación no puede resolver casos ni cambiar el canal real',async()=>{
  let sends=0;const handler=createConversationsHandler({services,fetchImpl:async()=>{sends++;return Response.json({});}});
  const result=await call(handler,{source:'simulations',action:'handoff_resolve',conversationId:'studio-test',handoffId:'a'.repeat(64)});
  assert.equal(result.status,403);assert.equal(sends,0);
});
