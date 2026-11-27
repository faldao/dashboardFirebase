import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';
let builder,adapt;
try{builder=await import('../lib/studio/simple-conversation-flows.mjs');({adaptSimpleSnapshotRuntime:adapt}=await import('../lib/studio/mobile-runtime-compatibility.mjs'));}
catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;const root=new URL('../../../../',import.meta.url);const load=async name=>{const original=new URL(`lib/studio/${name}`,root);const source=(await fs.readFile(new URL(`../lib/studio/${name}`,import.meta.url),'utf8')).replace(/from (["'])(\.[^"']+)\1/gu,(_match,_quote,relative)=>`from ${JSON.stringify(new URL(relative,original).href)}`);return import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));};builder=await load('simple-conversation-flows.mjs');({adaptSimpleSnapshotRuntime:adapt}=await load('mobile-runtime-compatibility.mjs'));}

test('runtime v3 conserva su resumen y la allowlist original, y pide nuevo enlace al operador para asistencia',()=>{
 const snapshot={...builder.createSimpleConversationWorkspace({version:3}),id:'old-private'},before=structuredClone(snapshot),result=adapt(snapshot);
 assert.equal(result.changed,true);assert.ok(result.warnings.some(warning=>warning.includes('Generá un enlace nuevo')));assert.deepEqual(snapshot,before);
 const future=result.snapshot.flows.find(flow=>flow.id===builder.FUTURE_RESERVATION_FLOW_ID),route=future.steps[0].conditions.find(item=>item.value==='consultar');
 assert.equal(route.nextStepId,`flow:${builder.FUTURE_RESERVATION_DESTINATIONS[0].id}`);
 assert.deepEqual(result.snapshot.flows.flatMap(flow=>flow.apis),snapshot.flows.flatMap(flow=>flow.apis));
 const guest=result.snapshot.flows.find(flow=>flow.id===builder.IN_HOUSE_GUEST_FLOW_ID);
 assert.equal(guest,snapshot.flows.find(flow=>flow.id===builder.IN_HOUSE_GUEST_FLOW_ID));
 assert.equal(result.snapshot.flows.some(flow=>flow.id===builder.CONSULTAS_FLOW_ID),false);
});
test('Futura y destinos personalizados v3 quedan intactos sin agregar APIs fuera de su allowlist',()=>{
 for(const id of [builder.FUTURE_RESERVATION_FLOW_ID,builder.FUTURE_RESERVATION_DESTINATIONS[0].id]){const snapshot=builder.createSimpleConversationWorkspace({version:3});const custom=snapshot.flows.find(flow=>flow.id===id);custom.name='Mi diseño';const before=structuredClone(snapshot),result=adapt(snapshot);assert.equal(result.changed,false);assert.deepEqual(snapshot,before);assert.equal(result.snapshot,snapshot);assert.equal(result.snapshot.flows.find(flow=>flow.id===id),custom);assert.ok(result.warnings.length);}
});
test('v1/v2 y v5 no requieren compatibilidad runtime',()=>{for(const version of [1,2,5]){const snapshot=builder.createSimpleConversationWorkspace({version});assert.equal(adapt(snapshot).snapshot,snapshot);}});

test('v4 adapta nueva reserva sólo en memoria, conserva las APIs previas y deja intacto el snapshot privado',async()=>{
 const {NEW_RESERVATION_FLOW_ID}=await import('../lib/studio/new-reservation-flows.mjs');
 const snapshot={...builder.createSimpleConversationWorkspace({version:4}),id:'private-v4',createdAt:10,expiresAt:20};
 const initial=snapshot.flows.find(flow=>flow.id===builder.INITIAL_CONVERSATION_FLOW_ID);
 initial.versions=[{number:1,snapshot:{steps:structuredClone(initial.steps)}}];
 initial.productionVersion=1;
 const before=structuredClone(snapshot),result=adapt(snapshot);
 assert.equal(result.changed,true);assert.deepEqual(result.warnings,[]);assert.deepEqual(snapshot,before);
 assert.equal(result.snapshot.id,snapshot.id);assert.equal(result.snapshot.createdAt,10);assert.equal(result.snapshot.expiresAt,20);
 assert.equal(result.snapshot.flows.length,snapshot.flows.length+4);
 const patched=result.snapshot.flows.find(flow=>flow.id===initial.id);
 assert.equal(patched.steps.flatMap(step=>step.conditions||[]).find(item=>item.value==='nueva_reserva').nextStepId,`flow:${NEW_RESERVATION_FLOW_ID}`);
 assert.equal(patched.versions,initial.versions);assert.equal(patched.productionVersion,1);assert.equal(patched.apis,initial.apis);
 for(const flow of snapshot.flows.filter(flow=>flow!==initial))assert.equal(result.snapshot.flows.find(item=>item.id===flow.id),flow);
 assert.equal(adapt(result.snapshot).snapshot,result.snapshot);
});

test('snapshot v4 anterior corrige Inicio sólo en memoria y conserva APIs, historial de versiones y el documento original',()=>{
 const snapshot=builder.createSimpleConversationWorkspace();
 const legacy=builder.createSimpleConversationWorkspace({version:3}).flows.find(flow=>flow.id===builder.INITIAL_CONVERSATION_FLOW_ID);
 snapshot.flows=snapshot.flows.map(flow=>flow.id===legacy.id?{...flow,steps:legacy.steps}:flow);
 const before=structuredClone(snapshot),result=adapt(snapshot);
 assert.equal(result.changed,true);assert.deepEqual(result.warnings,[]);assert.deepEqual(snapshot,before);
 const patched=result.snapshot.flows.find(flow=>flow.id===legacy.id);
 assert.equal(patched.steps.find(step=>step.name==='Conversar sobre el alcance y esperar').message,'{{respuesta}}');
 assert.deepEqual(result.snapshot.flows.flatMap(flow=>flow.apis),snapshot.flows.flatMap(flow=>flow.apis));
 assert.equal(adapt(result.snapshot).snapshot,result.snapshot);
});

test('snapshot actual con mensaje propio conserva su diseño sin pedir revisión de la ruta ya corregida',()=>{
 const snapshot=builder.createSimpleConversationWorkspace();
 snapshot.flows.find(flow=>flow.id===builder.INITIAL_CONVERSATION_FLOW_ID).steps[3].message='Mi paso pendiente personalizado';
 const result=adapt(snapshot);
 assert.equal(result.changed,false);assert.equal(result.snapshot,snapshot);assert.deepEqual(result.warnings,[]);
});

test('snapshot antiguo personalizado adapta sólo asistencia y sufijo conocido conservando Consultas canónico',()=>{
 const snapshot=builder.createSimpleConversationWorkspace(),old=builder.createSimpleConversationWorkspace({version:3});
 const initial=snapshot.flows.find(flow=>flow.id===builder.INITIAL_CONVERSATION_FLOW_ID);
 initial.name='Osvaldobot personalizado';initial.steps=structuredClone(old.flows[0].steps);initial.steps[1].color='#123456';
 initial.steps[3].message='Prefijo propio\n\nEsta derivación queda pendiente en la versión de prueba.';
 initial.apis[0].request.timeoutMs=17000;initial.versions=[{number:1,snapshot:{steps:structuredClone(initial.steps)}}];
 snapshot.flows=snapshot.flows.map(flow=>flow.id===builder.IN_HOUSE_GUEST_FLOW_ID?{...old.flows.find(item=>item.id===flow.id),simpleConversationVersion:4}:flow);
 const consultas=snapshot.flows.find(flow=>flow.id===builder.CONSULTAS_FLOW_ID);
 consultas.prompts=consultas.prompts.map(prompt=>({...prompt,scope:'exclusive'}));
 const before=structuredClone(snapshot),result=adapt(snapshot),patched=result.snapshot.flows.find(flow=>flow.id===initial.id);
 assert.equal(result.changed,true);assert.deepEqual(snapshot,before);assert.deepEqual(result.warnings,[]);
 assert.equal(patched.name,initial.name);assert.deepEqual(patched.apis,initial.apis);assert.deepEqual(patched.versions,initial.versions);
 assert.equal(patched.steps[1].color,'#123456');assert.equal(patched.steps[3].message,'Prefijo propio');
 const route=patched.steps[1].conditions.find(item=>item.value==='asistencia_estadia');assert.equal(route.nextStepId,`flow:${builder.USER_DATA_FLOW_ID}`);
 assert.deepEqual(patched.steps[1].conditions.filter(item=>item.value!=='asistencia_estadia'),initial.steps[1].conditions.filter(item=>item.value!=='asistencia_estadia'));
 assert.equal(result.snapshot.flows.find(flow=>flow.id===consultas.id),consultas);
 assert.equal(adapt(result.snapshot).snapshot,result.snapshot);
});

test('Huésped alojado con diseño propio se preserva sin reemplazar pasos ni APIs',()=>{
 const snapshot=builder.createSimpleConversationWorkspace({version:3});const guest=snapshot.flows.find(flow=>flow.id===builder.IN_HOUSE_GUEST_FLOW_ID);
 guest.steps[0].message='Atención personalizada de mi equipo';const before=structuredClone(snapshot),result=adapt(snapshot);
 assert.deepEqual(snapshot,before);assert.equal(result.snapshot.flows.find(flow=>flow.id===guest.id),guest);
});

test('an installed old search snapshot gains the private marker in memory even when example keys were projected away',async()=>{
 const {NEW_RESERVATION_FLOW_ID}=await import('../lib/studio/new-reservation-flows.mjs');
 const snapshot={...builder.createSimpleConversationWorkspace(),id:'private-before-probes'};
 const search=snapshot.flows.find(flow=>flow.id===NEW_RESERVATION_FLOW_ID);
 search.apis[0].request.body=search.apis[0].request.body.replace(',\n  "interpretar_cambios": {{nr_request.interpretar_cambios}}','');
 search.steps=search.steps.map(step=>step.apiMode==='http'?{...step,httpInputs:step.httpInputs.filter(input=>input.name!=='nr_request.interpretar_cambios')}:step);
 search.newReservationVersion=1;search.name='Mi búsqueda guardada';
 search.versions=[{number:1,snapshot:structuredClone(search)}];search.productionVersion=1;
 for(const flow of snapshot.flows)delete flow.exampleKey;
 const before=structuredClone(snapshot),result=adapt(snapshot),next=result.snapshot.flows.find(flow=>flow.id===search.id);
 assert.equal(result.changed,true);assert.deepEqual(snapshot,before);assert.deepEqual(result.warnings,[]);
 assert.equal(result.snapshot.id,snapshot.id);assert.equal(next.name,search.name);assert.equal(next.versions,search.versions);assert.equal(next.productionVersion,1);
 assert.ok(next.apis[0].request.body.includes('interpretar_cambios'));
 assert.equal(next.apis[0].request.url,search.apis[0].request.url);assert.equal(next.prompts,search.prompts);
 for(const flow of snapshot.flows.filter(item=>item!==search))assert.equal(result.snapshot.flows.find(item=>item.id===flow.id),flow);
 assert.equal(adapt(result.snapshot).snapshot,result.snapshot);
});

test('mobile load and execute accept the same legacy H1 request when another reservation stage has its own design',async()=>{
 const {createMobileTestStore}=await import('../lib/studio/mobile-tests.mjs');
 const {createStudioHttpHandler}=await import('../api/studio-http.mjs');
 const {adaptNewReservationSimulationDefinitions,NEW_RESERVATION_FLOW_ID,NEW_RESERVATION_PROPERTY_FLOW_ID}=await import('../lib/studio/new-reservation-flows.mjs');
 const {prepareHttpRequest}=await import('../lib/studio/http-api.mjs');
 const workspace=builder.createSimpleConversationWorkspace();
 const search=workspace.flows.find(flow=>flow.id===NEW_RESERVATION_FLOW_ID);
 search.apis[0].request.body=search.apis[0].request.body.replace(',\n  "interpretar_cambios": {{nr_request.interpretar_cambios}}','');
 search.steps=search.steps.map(step=>step.apiMode==='http'?{...step,httpInputs:step.httpInputs.filter(input=>input.name!=='nr_request.interpretar_cambios')}:step);
 workspace.flows.find(flow=>flow.id===NEW_RESERVATION_PROPERTY_FLOW_ID).exampleKey='operator-property-design';
 const rows=new Map(),collection={doc:id=>({create:async value=>rows.set(id,structuredClone(value)),get:async()=>({exists:rows.has(id),data:()=>rows.get(id)})})};
 const store=createMobileTestStore(collection,Buffer.alloc(32,49)),saved=await store.create(workspace,'owner'),before=structuredClone(rows.get(saved.id));
 let executions=0;
 const handler=createStudioHttpHandler({services:async()=>({auth:{verifyIdToken:async token=>({uid:token,firebase:{sign_in_provider:'password'}})},uids:new Set(['owner']),mobileTests:store,
  credentials:{get:async()=>({type:'bearer',origin:'https://viproomertest5.vercel.app',token:'fixture'})},allowedOrigins:new Set(['https://viproomertest5.vercel.app'])}),
  execute:async(config,{variables})=>{executions++;const body=JSON.parse(prepareHttpRequest(config,variables).body);assert.equal(body.simulation,true);assert.equal(Object.hasOwn(body,'interpretar_cambios'),false);return{ok:true,status:200,body:{respuesta_ia:'¿Para qué fechas?',datos:{}}};}});
 const call=(body,token='owner')=>handler({method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body},{setHeader(){},status(code){this.code=code;return this;},json(body){return{code:this.code,body};}});
 const loaded=await call({action:'mobile_load',id:saved.id});assert.equal(loaded.code,200);
 const snapshot=adapt(loaded.body.snapshot).snapshot;
 const client=adaptNewReservationSimulationDefinitions({flow:snapshot.flows.find(flow=>flow.id===snapshot.flowId),flows:snapshot.flows});
 const config=client.flows.find(flow=>flow.id===search.id).apis[0].request;
 const variables={session_id:`studio_${saved.id}_455c03a1-b646-4765-becf-6bc6ecef6df1`,nr_request:{user_message:'quiero consultarte disponibilidad',datos:{}},assistant_message:'', 'nr_request.interpretar_cambios':false};
 const executed=await call({action:'mobile_execute',id:saved.id,config,variables});
 assert.equal(executed.code,200,JSON.stringify(executed.body));assert.equal(executions,1);assert.deepEqual(rows.get(saved.id),before);
 assert.equal((await call({action:'mobile_execute',id:saved.id,config:{...config,url:'https://viproomertest5.vercel.app/api/otro'},variables})).code,400);
 assert.equal((await call({action:'mobile_execute',id:saved.id,config,variables:{...variables,session_id:'real_session'}})).code,400);
 assert.equal((await call({action:'mobile_execute',id:saved.id,config,variables},'stranger')).code,403);assert.equal(executions,1);
});
