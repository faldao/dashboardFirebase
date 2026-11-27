import {simulateFlow,isHttpStepResult} from './flow-preview.mjs';
import {getFlowHttpApi,isHttpApiStep} from './flow-http.mjs';
import {validateFlow} from './flow-model.mjs';
import {isNewReservationStep} from './new-reservation-logic.mjs';
import {adaptNewReservationSimulationDefinitions} from './new-reservation-flows.mjs';

export class AgentRuntimeError extends Error{constructor(status,code,message){super(message);this.status=status;this.code=code;}}
const fail=(code,message)=>{throw new AgentRuntimeError(409,code,message);};
const active=flow=>flow.active!==false&&flow.deleted!==true&&flow._studio?.deleted!==true&&flow.status!=='inactive'&&!flow.archivadoEnResguardo;
export function agentEntryFlow(workspace){
  const flows=(workspace?.flows||[]).filter(active);
  const preferred=workspace?.entryFlowId||workspace?.flowId;
  if(preferred)return flows.find(flow=>flow.id===preferred)||null;
  return flows.find(flow=>flow.exampleKey==='inicio-conversacion-simple-v1')||flows.find(flow=>/inicio.*conversaci[oó]n/iu.test(flow.name||''))||flows[0]||null;
}
export function validateAgentRuntimeWorkspace(workspace){
  if(!workspace||!Array.isArray(workspace.flows)||!Array.isArray(workspace.genericApis)||!Array.isArray(workspace.prompts))return['El agente necesita flujos, APIs y su catálogo de prompts.'];
  const entry=agentEntryFlow(workspace);if(!entry)return['Creá un flujo antes de implementar el agente.'];
  const flows=workspace.flows.filter(active),errors=flows.flatMap(flow=>validateFlow(flow,flows,workspace.genericApis));
  for(const flow of flows)for(const step of flow.steps||[]){
    if(step.type==='api'&&!isHttpApiStep(step)&&!isNewReservationStep(step))errors.push(`«${flow.name} / ${step.name}» necesita una API HTTP ejecutable.`);
  }
  return [...new Set(errors)];
}
const entryKey=entry=>entry.assistantEventId?`notification:${entry.assistantEventId}`:`${entry.flowId}:${entry.stepId}:${entry.visitIndex}`;
const copy=value=>structuredClone(value);
const nrId=value=>typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/u.test(value);
const nrText=(value,max=240)=>typeof value==='string'&&value.trim()&&value.length<=max&&!/[\x00-\x1f\x7f<>]/u.test(value);
const exactKeys=(value,required,optional=[])=>value&&typeof value==='object'&&!Array.isArray(value)&&required.every(key=>Object.hasOwn(value,key))&&Object.keys(value).every(key=>required.includes(key)||optional.includes(key));
const nrRate=value=>typeof value==='number'&&Number.isFinite(value)&&value>0||typeof value==='string'&&value.length<=100&&/^\d+(?:[.,]\d{1,4})?$/u.test(value);
function nrDate(value){if(typeof value!=='string'||!/^\d{2}\/\d{2}\/\d{4}$/u.test(value))return NaN;const[d,m,y]=value.split('/').map(Number),date=Date.UTC(y,m-1,d),check=new Date(date);return check.getUTCFullYear()===y&&check.getUTCMonth()===m-1&&check.getUTCDate()===d?date:NaN;}
/** A commercial case carries only the selected public identity and search.
 * Contact authority always comes from the signed WhatsApp event downstream. */
export function validateAgentNewReservationHandoff(value){
  if(value===undefined)return undefined;
  const invalid=()=>{throw new AgentRuntimeError(400,'INVALID_AGENT_HANDOFF','El cierre comercial del agente no es válido.');};
  if(!exactKeys(value,['reason','newReservation'])||value.reason!=='pending_management')invalid();
  const nr=value.newReservation;
  if(!exactKeys(nr,['stage','data','propertyId','unitId','properties','units'])||nr.stage!=='commercial'||!nrId(nr.propertyId)||!nrId(nr.unitId)||
    !exactKeys(nr.data,['nombre','checkin','checkout','zona','personas'])||!nrText(nr.data.nombre)||!nrText(nr.data.zona)||!Number.isSafeInteger(nr.data.personas)||nr.data.personas<1||nr.data.personas>1000||
    !Number.isFinite(nrDate(nr.data.checkin))||!(nrDate(nr.data.checkout)>nrDate(nr.data.checkin))||!Array.isArray(nr.properties)||nr.properties.length!==1||!Array.isArray(nr.units)||nr.units.length!==1)invalid();
  const property=nr.properties[0],unit=nr.units[0];
  if(!exactKeys(property,['id','nombre'])||property.id!==nr.propertyId||!nrText(property.nombre,200)||!exactKeys(unit,['id','nombre'],['totalRate','product_id','roomTypeId'])||unit.id!==nr.unitId||!nrText(unit.nombre,200)||
    Object.hasOwn(unit,'totalRate')&&!nrRate(unit.totalRate)||['product_id','roomTypeId'].some(key=>Object.hasOwn(unit,key)&&!nrId(unit[key])))invalid();
  return{reason:'pending_management',newReservation:{stage:'commercial',data:{nombre:nr.data.nombre,checkin:nr.data.checkin,checkout:nr.data.checkout,zona:nr.data.zona,personas:nr.data.personas},
    propertyId:nr.propertyId,unitId:nr.unitId,properties:[{id:property.id,nombre:property.nombre}],units:[{id:unit.id,nombre:unit.nombre,...Object.fromEntries(['totalRate','product_id','roomTypeId'].filter(key=>Object.hasOwn(unit,key)).map(key=>[key,unit[key]]))}]}};
}
export function agentCommercialHandoff(variables={}){
  const nr=variables.nueva_reserva,commercial=variables.gestion_comercial;
  if(nr?.stage!=='commercial')return undefined;
  const property=nr.properties?.find(item=>item.id===nr.propertyId)||commercial?.propiedad;
  const unit=nr.units?.find(item=>item.id===nr.unitId)||commercial?.departamento;
  return validateAgentNewReservationHandoff({reason:'pending_management',newReservation:{stage:'commercial',data:nr.data,propertyId:nr.propertyId,unitId:nr.unitId,
    properties:[{id:property?.id,nombre:property?.nombre}],units:[{id:unit?.id,nombre:unit?.nombre,...(nrRate(unit?.totalRate)?{totalRate:unit.totalRate}:{}),
      ...Object.fromEntries(['product_id','roomTypeId'].filter(key=>nrId(unit?.[key])).map(key=>[key,unit[key]]))}]}});
}

/** Replays the same flow interpreter used by Studio. Each completed HTTP visit
 * is checkpointed, and an uncertain in-flight visit cannot execute twice. */
export async function runAgentFlowTurn({workspace,sessionId,state:previous={},message,interaction,eventId,execute,checkpoint=async()=>{},initialContext={},deadlineAt,clock=Date.now}){
  const errors=validateAgentRuntimeWorkspace(workspace);if(errors.length)fail('INVALID_AGENT_FLOW',errors.slice(0,3).join(' '));
  const selected=agentEntryFlow(workspace),adapted=adaptNewReservationSimulationDefinitions({flow:selected,flows:workspace.flows});
  const state=copy({...previous,fixtures:previous.fixtures||{},emitted:previous.emitted||[],processing:previous.processing||null});
  if(state.lastTurn?.eventId===eventId)return{state,messages:copy(state.lastTurn.messages),status:state.lastTurn.status,...(state.lastTurn.handoff?{handoff:validateAgentNewReservationHandoff(state.lastTurn.handoff)}:{})};
  const emitted=new Set(state.emitted);
  if(message!==undefined&&(typeof message!=='string'||!message.trim()||message.length>4096))fail('INVALID_MESSAGE','Escribí un mensaje de hasta 4096 caracteres.');
  if(state.processing&&state.processing.eventId!==eventId)fail('AGENT_TURN_PENDING','La conversación tiene un turno pendiente. Revisá su estado antes de continuar.');
  state.processing??={eventId,acceptedInput:false,calling:null,messages:[]};
  const messages=state.processing.messages;
  const flush=async()=>{state.emitted=[...emitted];await checkpoint(copy(state));};
  const collect=trace=>{
    for(const entry of trace){const key=entryKey(entry);if(emitted.has(key)||!entry.message&&!entry.imageUrl&&!entry.attachments?.length)continue;
      const attachments=Array.isArray(entry.attachments)?copy(entry.attachments):[];
      const replacement=attachments.find(item=>item?.replaceText===true&&typeof item.text==='string');
      messages.push({key,text:replacement?replacement.text:entry.message||'',...(entry.imageUrl?{imageUrl:entry.imageUrl}:{}),...(attachments.length?{attachments}: {})});emitted.add(key);
    }
  };
  for(let iteration=0;iteration<60;iteration++){
    const result=simulateFlow({flow:adapted.flow,flows:adapted.flows,genericApis:workspace.genericApis,stepInputHistory:state.fixtures,sessionId,initialContext});
    const current=result.trace.at(-1);collect(result.trace);
    if(['error','limit'].includes(result.status))fail('AGENT_FLOW_STOPPED',current?.error||'El flujo alcanzó su límite. Revisá las conexiones.');
    if(result.status==='finished'){
      state.lastTurn={eventId,messages:copy(messages),status:'finished'};state.processing=null;await flush();return{state,messages,status:'finished'};
    }
    if(current?.awaitingInput==='reply'){
      if(message===undefined||state.processing.acceptedInput){const handoff=agentCommercialHandoff(result.variables);state.lastTurn={eventId,messages:copy(messages),status:'awaiting_input',...(handoff?{handoff}: {})};state.processing=null;await flush();return{state,messages,status:'awaiting_input',...(handoff?{handoff}: {})};}
      const key=`${current.flowId}:${current.stepId}`,values=state.fixtures[key]||[];
      if(values.length!==current.visitIndex)fail('AGENT_REPLAY_CONFLICT','La revisión de la conversación cambió.');
      state.fixtures[key]=[...values,interaction?{text:message,interaction:copy(interaction)}:message];state.processing.acceptedInput=true;await flush();continue;
    }
    if(current?.awaitingInput==='http'){
      if(deadlineAt&&deadlineAt-clock()<12000)throw new AgentRuntimeError(503,'AGENT_TURN_YIELD','El agente necesita continuar la consulta. Reintentá el mismo mensaje.');
      const key=`${current.flowId}:${current.stepId}`,visit=`${key}:${current.visitIndex}`;
      if(state.processing.calling===visit)fail('AGENT_HTTP_UNCERTAIN','No se pudo confirmar la última API. Revisá la conversación antes de repetirla.');
      const flow=adapted.flows.find(item=>item.id===current.flowId)||adapted.flow,step=flow.steps.find(item=>item.id===current.stepId),api=getFlowHttpApi(flow,step.operation,workspace.genericApis);
      state.processing.calling=visit;await flush();
      const response=await execute(copy(api.request),copy(current.inputs||{}),{sessionId,eventId,flowId:flow.id,stepId:step.id,visitIndex:current.visitIndex});
      if(!isHttpStepResult(response))fail('INVALID_AGENT_API_RESPONSE','La API del agente devolvió una respuesta inválida.');
      const values=state.fixtures[key]||[];if(values.length!==current.visitIndex)fail('AGENT_REPLAY_CONFLICT','La revisión de la conversación cambió.');
      state.fixtures[key]=[...values,{ok:response.ok!==false,status:response.status,body:response.body,durationMs:response.durationMs||0,...(response.error?{error:response.error}:{})}];
      state.processing.calling=null;await flush();continue;
    }
    fail('UNSUPPORTED_AGENT_STEP','Este paso necesita una API HTTP configurada.');
  }
  fail('AGENT_STAGE_LIMIT','El flujo ejecutó demasiados pasos sin esperar una respuesta.');
}
