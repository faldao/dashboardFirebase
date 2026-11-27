import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';
let simulateFlow,createFlow,createStep;
try{({simulateFlow}=await import('../lib/studio/flow-preview.mjs'));({createFlow,createStep}=await import('../lib/studio/flow-model.mjs'));}
catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;const root=new URL('../../../../',import.meta.url),original=new URL('lib/studio/flow-preview.mjs',root);const source=(await fs.readFile(new URL('../lib/studio/flow-preview.mjs',import.meta.url),'utf8')).replace(/from (["'])(\.[^"']+)\1/gu,(_match,_quote,relative)=>`from ${JSON.stringify(new URL(relative,original).href)}`);({simulateFlow}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64')));({createFlow,createStep}=await import(new URL('lib/studio/flow-model.mjs',root)));}
const SESSION='notification-session';
function fixture(){
 const flow=createFlow(),wait=flow.steps[0],api=createStep('api');wait.message='La consulta quedó pendiente al anfitrión.';wait.waitForReply=true;wait.outputs=[{id:'guest-reply',name:'mensaje_huesped',value:'reply'}];wait.defaultNextStepId=api.id;
 api.operation='consulta-demo';api.inputs=[{id:'history',name:'historial',value:'{{conversation_history}}'},{id:'message',name:'mensaje',value:'{{user_message}}'},{id:'previous',name:'respuesta_anterior',value:'{{assistant_message}}'},{id:'context',name:'contexto',value:'{{contexto}}'}];flow.steps.push(api);
 const event={id:'notification-1',sessionId:SESSION,flowId:flow.id,stepId:wait.id,visitIndex:0,texto:'El anfitrión confirmó que la casa tiene pileta.',contexto:{respuesta_anfitrion:'Tiene pileta.'}};
 const run=(options={})=>simulateFlow({flow,sessionId:SESSION,initialContext:{telefono_conversacion:'+5492221476'},assistantEvents:[event],...options});
 return{flow,wait,api,event,run};
}
test('la notificación se muestra como asistente y mantiene activa la espera sin inventar un huésped',()=>{
 const app=fixture(),result=app.run();
 assert.equal(result.status,'awaiting_input');assert.equal(result.trace.at(-1).awaitingInput,'reply');assert.equal(result.trace.at(-1).stepId,app.wait.id);
 assert.deepEqual(result.variables.conversation_history,[{role:'assistant',content:app.wait.message},{role:'assistant',content:app.event.texto}]);
 assert.equal(result.variables.user_message,'');assert.deepEqual(result.variables.user_message_history,[]);assert.equal(result.variables.session_id,SESSION);
 assert.equal(result.variables.assistant_message,app.event.texto);assert.equal(result.variables.contexto.telefono_conversacion,'+5492221476');assert.equal(result.variables.contexto.respuesta_anfitrion,'Tiene pileta.');
 assert.equal(result.trace.filter(entry=>entry.type==='event').length,1);
});
test('al responder el huésped la próxima API recibe notificación, contexto y orden visibles reales',()=>{
 const app=fixture();const result=app.run({stepInputHistory:{[app.wait.id]:['Gracias, ¿y la cochera?']}}),request=result.trace.at(-1);
 assert.equal(request.awaitingInput,'api');assert.equal(request.inputs.mensaje,'Gracias, ¿y la cochera?');assert.equal(request.inputs.respuesta_anterior,app.event.texto);
 assert.deepEqual(request.inputs.historial,[{role:'assistant',content:app.wait.message},{role:'assistant',content:app.event.texto},{role:'user',content:'Gracias, ¿y la cochera?'}]);
 assert.equal(request.inputs.contexto.respuesta_anfitrion,'Tiene pileta.');
 const notice=result.trace.findIndex(entry=>entry.type==='event'),guest=result.trace.findIndex(entry=>entry.reply==='Gracias, ¿y la cochera?');assert.ok(notice<guest);
});
test('replay deduplica IDs y descarta otras sesiones o anclas sin tocar datos del sistema',()=>{
 const app=fixture(),events=[{...app.event,sessionId:'otra-sesion',id:'foreign'},{...app.event,stepId:'other',id:'wrong-step'},app.event,{...app.event,texto:'Duplicada',contexto:{respuesta_anfitrion:'No debe pisar'}}];
 const before=structuredClone(events),first=app.run({assistantEvents:events}),second=app.run({assistantEvents:events});
 assert.deepEqual(first,second);assert.deepEqual(events,before);assert.equal(first.trace.filter(entry=>entry.type==='event').length,1);assert.equal(first.variables.contexto.respuesta_anfitrion,'Tiene pileta.');
 assert.equal(first.variables.session_id,SESSION);assert.equal(first.variables.user_message,'');
});
test('reiniciar no reproduce eventos de la sesión anterior y un evento inválido no entra al historial',()=>{
 const app=fixture();assert.equal(app.run({sessionId:'nueva-sesion'}).trace.some(entry=>entry.type==='event'),false);
 assert.equal(app.run({assistantEvents:[]}).trace.some(entry=>entry.type==='event'),false);
 assert.equal(app.run({assistantEvents:[{...app.event,texto:''},{...app.event,id:'bad',contexto:[]}]}).trace.some(entry=>entry.type==='event'),false);
});
test('el contexto de una notificación nunca sustituye variables de sesión ni el mensaje del huésped',()=>{
 const app=fixture();const result=app.run({assistantEvents:[{...app.event,contexto:{session_id:'forged',user_message:'fake guest'}}],stepInputHistory:{[app.wait.id]:['Mensaje real']}});
 assert.equal(result.variables.session_id,SESSION);assert.equal(result.variables.user_message,'Mensaje real');assert.deepEqual(result.variables.user_message_history,['Mensaje real']);
 assert.equal(result.variables.conversation_history.at(-1).content,'Mensaje real');
});
