import { createStep, createCondition } from './flow-model.mjs';
import { createHttpApiConfig } from './http-api.mjs';
import { canSaveFlowVersion, publishFlowVersion } from './flow-versions.mjs';
import { RESERVATION_IDENTIFICATION_CREDENTIAL_ID } from './reservation-identification-flow.mjs';
import { NEW_RESERVATION_OPERATION } from './new-reservation-logic.mjs';

const id = number => `ed5ab275-48e1-4dd5-9af7-b177d829${number.toString(16).padStart(4, '0')}`;
export const NEW_RESERVATION_FLOW_ID = id(1);
export const NEW_RESERVATION_PROPERTY_FLOW_ID = id(2);
export const NEW_RESERVATION_UNIT_FLOW_ID = id(3);
export const COMMERCIAL_MANAGEMENT_FLOW_ID = id(4);
export const NEW_RESERVATION_MIGRATION = 'nueva-reserva-gestion-comercial-v1';
export const NEW_RESERVATION_PROBE_MIGRATION = 'nueva-reserva-interpretar-cambios-v1';
export const NEW_RESERVATION_VERSION = 2;
const INITIAL_FLOW_ID = '96a887d1-3364-4f09-8d71-c0649e880001';
const CONSULTAS_FLOW_ID = '96a887d1-3364-4f09-8d71-c0649e88000d';
const ORIGIN = 'https://viproomertest5.vercel.app';
const PROBE_VARIABLE = 'nr_request.interpretar_cambios';
const probeBinding = () => ({ name: PROBE_VARIABLE, value: '{{nr_request.interpretar_cambios}}', fallbackValue: false });
const originalSearchBody = '{\n  "session_id": "{{session_id}}",\n  "user_message": "{{nr_request.user_message}}",\n  "respuesta_ia": "{{assistant_message}}",\n  "datos": {{nr_request.datos}}\n}';
const searchBody = originalSearchBody.replace('\n}', ',\n  "interpretar_cambios": {{nr_request.interpretar_cambios}}\n}');

function variables(seed) {
  return [['nueva_reserva','json'],['nr_route','text'],['nr_message','text'],['nr_request','json'],['nr_response','json'],['gestion_comercial','json']]
    .map(([name,type],index) => ({id:id(seed+index),name,type,scope:'session',stepId:''}));
}

function local(number, name, action) {
  return { ...createStep('api'), id:id(number), name, apiMode:'local', operation:NEW_RESERVATION_OPERATION, color:'#7c3aed',
    inputs:[{id:id(number+0x1000),name:'action',value:action}],
    outputs:[['state','nueva_reserva'],['route','nr_route'],['message','nr_message'],['request','nr_request'],['handoff','gestion_comercial']]
      .map(([value,name],index)=>({id:id(number+0x1100+index),name,value})),
  };
}

function handlerApi(number, phase) {
  const handler = {search:1,property:2,unit:3}[phase];
  const property = handler >= 2 ? ',\n  "propiedad_id": "{{nr_request.propiedad_id}}"' : '';
  const unit = handler === 3 ? ',\n  "departamento_id": "{{nr_request.departamento_id}}"' : '';
  return {id:id(number),name:`Nueva reserva · HANDLER${handler}`,scope:'exclusive',
    request:{...createHttpApiConfig(),method:'POST',url:`${ORIGIN}/api/chatExtractWithRespuestaIAHandler${handler}`,
      authType:'bearer',credentialId:RESERVATION_IDENTIFICATION_CREDENTIAL_ID,bodyFormat:'json',timeoutMs:45000,
      body:phase==='search'?searchBody:'{\n  "session_id": "{{session_id}}",\n  "user_message": "{{nr_request.user_message}}",\n  "respuesta_ia": "{{assistant_message}}",\n  "datos": {{nr_request.datos}}'+property+unit+'\n}',
    },outputs:[{id:id(number+0x1200),source:'body',path:'$',name:'nr_response',type:'json',missing:'clear'}]};
}

function conversationFlow(number, name, key, phase) {
  const seed=number*0x100, start=local(seed+1,'Preparar la etapa conservando la búsqueda',phase==='search'?'enter':'resume');
  const interpret=local(seed+2,'Interpretar selección o control del huésped','input');
  const applied=local(seed+3,'Aplicar respuesta y validar el avance','result');
  const failed=local(seed+4,'Conservar borrador ante una dificultad','error');
  const receive={...createStep(),id:id(seed+5),name:'Responder y esperar al huésped',message:'{{nr_message}}',waitForReply:true,
    outputs:[{id:id(seed+0x1500),name:'mensaje_huesped',value:'reply'}],defaultNextStepId:interpret.id};
  const leave={...createStep(),id:id(seed+6),name:'Volver a Inicio conservando el borrador',message:'{{nr_message}}',waitForReply:false,
    defaultNextStepId:`flow:${INITIAL_FLOW_ID}`};
  const end={...createStep(),id:id(seed+7),name:'Finalizar sin crear una reserva',message:'{{nr_message}}',waitForReply:false};
  const request=handlerApi(seed+0x20,phase);
  const call={...createStep('api'),id:id(seed+8),name:`Consultar ${request.name}`,apiMode:'http',operation:request.id,
    httpInputs:[{name:'session_id',value:'{{session_id}}'},{name:'nr_request',value:'{{nr_request}}'},
      {name:'assistant_message',value:'{{assistant_message}}',fallbackValue:''},...(phase==='search'?[probeBinding()]:[])],
    preserveOutputsOnError:true,defaultNextStepId:applied.id,errorNextStepId:failed.id};
  const destinations={call_search:`flow:${NEW_RESERVATION_FLOW_ID}`,call_property:`flow:${NEW_RESERVATION_PROPERTY_FLOW_ID}`,
    call_unit:`flow:${NEW_RESERVATION_UNIT_FLOW_ID}`,wait_search:`flow:${NEW_RESERVATION_FLOW_ID}`,
    wait_properties:`flow:${NEW_RESERVATION_PROPERTY_FLOW_ID}`,wait_property:`flow:${NEW_RESERVATION_PROPERTY_FLOW_ID}`,
    wait_units:`flow:${NEW_RESERVATION_UNIT_FLOW_ID}`,wait_unit:`flow:${NEW_RESERVATION_UNIT_FLOW_ID}`,
    commercial:`flow:${COMMERCIAL_MANAGEMENT_FLOW_ID}`,exit:leave.id,end:end.id};
  destinations[`call_${phase}`]=call.id;
  for(const route of phase==='search'?['wait_search']:phase==='property'?['wait_properties','wait_property']:['wait_units','wait_unit']) destinations[route]=receive.id;
  for(const [index,step]of [start,interpret,applied,failed].entries()){
    step.conditions=Object.entries(destinations).map(([value,nextStepId],offset)=>({...createCondition(),id:id(seed+0x200+index*0x20+offset),variable:'nr_route',value,nextStepId}));
    step.defaultNextStepId=receive.id;
  }
  return{id:id(number),name,exampleKey:key,newReservationVersion:NEW_RESERVATION_VERSION,status:'development',startStepId:start.id,
    description:'Búsqueda nueva con selecciones explícitas y cierre en gestión comercial. Conserva los endpoints y prompts existentes.',
    variables:variables(seed+0x300),prompts:[{id:`HANDLER${{search:1,property:2,unit:3}[phase]}`,scope:'exclusive'},
      ...(phase==='search'?[{id:'HANDLER1_EXTRACTOR',scope:'exclusive'}]:[]),
      {id:`HANDLER${{search:1,property:2,unit:3}[phase]}_CONVERSACIONAL`,scope:'exclusive'}],
    apis:[request],steps:[start,interpret,applied,failed,receive,leave,end,call]};
}

export function createNewReservationFamily() {
  const search=conversationFlow(1,'Nueva reserva','nueva-reserva-v1','search');
  const property=conversationFlow(2,'Elegir propiedad','nueva-reserva-propiedad-v1','property');
  const unit=conversationFlow(3,'Elegir departamento','nueva-reserva-departamento-v1','unit');
  const start=local(0x401,'Preparar expediente de gestión comercial','resume');
  const input=local(0x402,'Conservar gestión o volver a Inicio','input');
  const receive={...createStep(),id:id(0x403),name:'Gestión comercial pendiente',message:'{{nr_message}}',waitForReply:true,
    outputs:[{id:id(0x1403),name:'mensaje_huesped',value:'reply'}],defaultNextStepId:input.id,color:'#2e8058'};
  const leave={...createStep(),id:id(0x404),name:'Volver a Inicio conservando la gestión',message:'{{nr_message}}',waitForReply:false,
    defaultNextStepId:`flow:${INITIAL_FLOW_ID}`};
  const end={...createStep(),id:id(0x405),name:'Finalizar conservando la gestión',message:'{{nr_message}}',waitForReply:false};
  for(const [index,step]of [start,input].entries()){
    step.conditions=[['exit',leave.id],['end',end.id]].map(([value,nextStepId],offset)=>({...createCondition(),id:id(0x420+index*0x10+offset),variable:'nr_route',value,nextStepId}));
    step.defaultNextStepId=receive.id;
  }
  const commercial={id:COMMERCIAL_MANAGEMENT_FLOW_ID,name:'Gestión comercial · Nueva reserva',exampleKey:'nueva-reserva-comercial-v1',newReservationVersion:NEW_RESERVATION_VERSION,
    description:'Expediente con los datos elegidos. No ejecuta cobros, bloqueos ni creación de reservas.',status:'development',startStepId:start.id,
    variables:variables(0x700),apis:[],prompts:[],steps:[start,input,receive,leave,end]};
  return[search,property,unit,commercial];
}

/** Add the private transport marker only to the exact old managed request.
 * Operator routing, endpoint configuration and immutable versions are untouched. */
export function adaptNewReservationProbeFlows(flows) {
  if(!Array.isArray(flows))return{flows,changed:false,warnings:[]};
  const matches=flows.filter(flow=>flow?.id===NEW_RESERVATION_FLOW_ID);
  if(matches.length!==1)return{flows,changed:false,warnings:[]};
  const source=matches[0];
  if(source.exampleKey!=null&&source.exampleKey!=='nueva-reserva-v1'||!source.steps?.some(step=>step.type==='api'&&step.apiMode==='local'&&step.operation===NEW_RESERVATION_OPERATION))return{flows,changed:false,warnings:[]};
  const api=source.apis?.find(item=>item.id===id(0x120));
  if(!api)return{flows,changed:false,warnings:[]};
  const request=api.request;
  const ownBody=request?.body===originalSearchBody||request?.body===searchBody;
  const call=source.steps.find(step=>step.id===id(0x108)&&step.type==='api'&&step.apiMode==='http'&&step.operation===api.id);
  const calls=source.steps.filter(step=>step.type==='api'&&step.apiMode==='http'&&step.operation===api.id);
  const marker=call?.httpInputs?.find(binding=>binding.name===PROBE_VARIABLE);
  const compatibleMarker=!marker||marker.value==='{{nr_request.interpretar_cambios}}'&&marker.fallbackValue===false&&!marker.objectVariables;
  if(api.scope!=='exclusive'||request?.url!==`${ORIGIN}/api/chatExtractWithRespuestaIAHandler1`||request.method!=='POST'||request.bodyFormat!=='json'||!ownBody||!call||calls.length!==1||!compatibleMarker){
    return{flows,changed:false,warnings:['Nueva reserva tiene una solicitud H1 personalizada. Su diseño se conservó; revisá el marcador privado de interpretación de cambios antes de ejecutar el flujo.']};
  }
  if(request.body===searchBody&&marker)return{flows,changed:false,warnings:[]};
  const patched={...source,newReservationVersion:NEW_RESERVATION_VERSION,
    apis:request.body===searchBody?source.apis:source.apis.map(item=>item===api?{...item,request:{...request,body:searchBody}}:item),
    steps:marker?source.steps:source.steps.map(step=>step===call?{...step,httpInputs:[...(step.httpInputs||[]),probeBinding()]}:step)};
  return{flows:flows.map(flow=>flow===source?patched:flow),changed:true,warnings:[]};
}

/** The selected historical version takes precedence over its editable draft. */
export function adaptNewReservationSimulationDefinitions({flow,flows=[]}={}) {
  if(!flow)return{flow,flows,warnings:[]};
  const selected=flows.find(item=>item.id===flow.id);
  const available=selected&&selected!==flow?flows.map(item=>item.id===flow.id?flow:item):selected?flows:[...flows,flow];
  const result=adaptNewReservationProbeFlows(available);
  return{flow:result.flows.find(item=>item.id===flow.id)||flow,flows:result.changed||selected&&selected!==flow?result.flows:flows,warnings:result.warnings};
}

/** Link only the known pending route; preserve operator destinations and partial installations. */
export function adaptNewReservationFlows(flows) {
  const unchanged=warning=>({flows,changed:false,warnings:warning?[warning]:[]});
  if(!Array.isArray(flows))return unchanged();
  if(flows.filter(flow=>flow.id===INITIAL_FLOW_ID).length!==1||!flows.some(flow=>flow.id===CONSULTAS_FLOW_ID))return unchanged();
  const family=createNewReservationFamily(),ids=new Set(family.map(flow=>flow.id));
  const installed=flows.filter(flow=>ids.has(flow.id));
  if(installed.length){
    if(installed.length===family.length&&family.every(target=>installed.filter(flow=>flow.id===target.id&&(flow.exampleKey===target.exampleKey||flow.exampleKey==null&&flow.steps?.some(step=>step.type==='api'&&step.apiMode==='local'&&step.operation===NEW_RESERVATION_OPERATION))).length===1))return adaptNewReservationProbeFlows(flows);
    return unchanged('Nueva reserva tiene identificadores ocupados o una instalación parcial. Conservamos los diseños existentes.');
  }
  const source=flows.find(flow=>flow.id===INITIAL_FLOW_ID);
  let linked=false;
  const steps=source.steps.map(step=>{
    if(step.type!=='api'||!source.apis?.some(api=>api.id===step.operation&&api.request?.url?.endsWith('/api/inicioConversacion')))return step;
    const conditions=(step.conditions||[]).map(condition=>{
      if(condition.variable!=='intencion'||condition.operator!=='equals'||condition.value!=='nueva_reserva')return condition;
      const target=source.steps.find(item=>item.id===condition.nextStepId);
      if(!target||!['Esperar: derivación pendiente','Conversar sobre el alcance y esperar'].includes(target.name))return condition;
      linked=true;return{...condition,nextStepId:`flow:${NEW_RESERVATION_FLOW_ID}`};
    });
    return conditions.some((item,index)=>item!==step.conditions?.[index])?{...step,conditions}:step;
  });
  const referenced=new Set(steps.flatMap(step=>[step.defaultNextStepId,step.errorNextStepId,...(step.conditions||[]).map(condition=>condition.nextStepId)]));
  const connectedSteps=steps.filter(step=>step.id===source.startStepId||referenced.has(step.id)||!['Esperar: derivación pendiente','Conversar sobre el alcance y esperar'].includes(step.name));
  return{flows:[...flows.map(flow=>flow===source&&linked?{...flow,steps:connectedSteps}:flow),...family],changed:true,
    warnings:linked?[]:['Se agregaron los flujos de nueva reserva. Inicio tiene una ruta propia: su destino se conservó.'],linked};
}

export function ensureNewReservationWorkspace(workspace,{now=Date.now()}={}) {
  if(workspace.studioMigrations?.[NEW_RESERVATION_MIGRATION]){
    if(workspace.studioMigrations[NEW_RESERVATION_PROBE_MIGRATION])return{workspace,changed:false,warnings:[]};
    const update=adaptNewReservationProbeFlows(workspace.flows);
    if(!update.changed)return{workspace,changed:false,warnings:update.warnings};
    const flows=update.flows.map(flow=>{
      const previous=workspace.flows.find(item=>item.id===flow.id);
      if(previous===flow||!canSaveFlowVersion(previous))return flow;
      const saved=publishFlowVersion(previous,{now,activate:false});
      return{...flow,...Object.fromEntries(['versions','productionVersion','draftVersion','publishedSnapshot'].filter(key=>Object.hasOwn(saved,key)).map(key=>[key,saved[key]]))};
    });
    return{workspace:{...workspace,flows,studioMigrations:{...workspace.studioMigrations,[NEW_RESERVATION_PROBE_MIGRATION]:{appliedAt:now,flowIds:[NEW_RESERVATION_FLOW_ID]}}},changed:true,warnings:update.warnings};
  }
  const result=adaptNewReservationFlows(workspace.flows);
  if(!result.changed)return{workspace,changed:false,warnings:result.warnings};
  const flows=result.flows.map(flow=>{
    const previous=workspace.flows.find(item=>item.id===flow.id);
    if(!previous||previous===flow||!canSaveFlowVersion(previous))return flow;
    const saved=publishFlowVersion(previous,{now,activate:false});
    return{...flow,...Object.fromEntries(['versions','productionVersion','draftVersion','publishedSnapshot'].filter(key=>Object.hasOwn(saved,key)).map(key=>[key,saved[key]]))};
  });
  return{workspace:{...workspace,flows,studioMigrations:{...workspace.studioMigrations,[NEW_RESERVATION_MIGRATION]:{appliedAt:now,flowIds:createNewReservationFamily().map(flow=>flow.id)}}},
    changed:true,warnings:result.warnings,linked:result.linked};
}
