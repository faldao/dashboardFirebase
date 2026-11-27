import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {loadAgentServices} from '../lib/studio/agents-server.mjs';
import {createAgentRuntimeStore} from '../lib/studio/agent-runtime-store.mjs';
import {createCredentialStore,CREDENTIAL_COLLECTION,StudioHttpError} from '../lib/studio/http-api-secrets.mjs';
import {createAgentApiExecutor} from '../lib/studio/agent-api-execution.mjs';
import {runAgentFlowTurn,validateAgentRuntimeWorkspace,AgentRuntimeError} from '../lib/studio/agent-flow-runtime.mjs';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const sha=value=>createHash('sha256').update(value).digest();
const fail=(status,message)=>{throw new StudioHttpError(status,message);};
const constant=(a,b)=>typeof a==='string'&&typeof b==='string'&&b.length>=32&&timingSafeEqual(sha(a),sha(b));
const runtimeStores=new WeakMap();
async function loadServices(){const services=await loadAgentServices();if(!runtimeStores.has(services.database))runtimeStores.set(services.database,createAgentRuntimeStore(services.database,services.key));return{...services,runtime:runtimeStores.get(services.database),credentials:createCredentialStore(services.database.collection(CREDENTIAL_COLLECTION),services.key,services.allowedOrigins)};}
async function payload(req){
  if(!/^application\/json(?:\s*;|$)/iu.test(req.headers?.['content-type']||''))fail(415,'Enviá JSON para ejecutar el agente.');
  if(Number(req.headers?.['content-length'])>24000)fail(413,'El mensaje es demasiado largo.');
  let value=req.body;if(value==null){const parts=[];let size=0;for await(const part of req){const bytes=Buffer.from(part);size+=bytes.length;if(size>24000)fail(413,'El mensaje es demasiado largo.');parts.push(bytes);}value=Buffer.concat(parts);}
  if(Buffer.isBuffer(value))value=value.toString('utf8');if(typeof value==='string'){try{value=JSON.parse(value);}catch{fail(400,'La solicitud no es válida.');}}
  if(!value||typeof value!=='object'||Array.isArray(value)||Buffer.byteLength(JSON.stringify(value))>24000)fail(400,'La solicitud no es válida.');return value;
}
function deterministicId(value){const hex=createHash('sha256').update(value).digest('hex').slice(0,32);return`${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;}
function publicSession(session){return{runtimeId:session.runtimeId,agentId:session.agentId,version:session.version,revision:session.revision,simulation:session.simulation};}
export function createAgentRuntimeHandler({services=loadServices,env=process.env,runTurn=runAgentFlowTurn,executor=createAgentApiExecutor}={}){
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    if(req.method!=='POST')return res.status(405).json({error:'Método no permitido.'});
    try{
      const deadlineAt=Date.now()+50000;
      const supplied=/^Bearer ([^\s]{1,16384})$/u.exec(req.headers?.authorization||'')?.[1];if(!supplied)fail(401,'Ingresá como operador para probar el agente.');
      const input=await payload(req),internal=constant(supplied,env.RESERVATION_IDENTIFICATION_TOKEN),deps=await services();let owner;
      if(internal){if(!['resolve','context','whatsapp_turn'].includes(input.action))fail(403,'Acción interna no autorizada.');}
      else{
        let operator;try{operator=await deps.auth.verifyIdToken(supplied,true);}catch{fail(401,'Tu sesión venció. Volvé a ingresar.');}
        if(!deps.uids.has(operator?.uid)||!['password','google.com'].includes(operator.firebase?.sign_in_provider))fail(403,'Esta cuenta no está habilitada para probar agentes.');
        owner=operator.uid;if(!['test_start','test_turn','list','messages'].includes(input.action))fail(403,'Acción de prueba no autorizada.');
      }
      if(input.action==='resolve'){
        const published=await deps.store.loadPublishedAgent(input.phoneNumberId);
        return res.status(200).json({agent:published?{id:published.agentId,snapshotId:published.snapshotId,version:published.version,revision:published.revision,name:published.name,phoneNumberId:published.phoneNumberId}:null});
      }
      if(input.action==='context'){
        if(!uuid.test(input.runtimeId||''))fail(404,'No se encontró la conversación.');
        const session=typeof deps.runtime.loadContext==='function'?await deps.runtime.loadContext(input.runtimeId):await deps.runtime.load(input.runtimeId);
        return res.status(200).json({agentId:session.agentId,snapshotId:session.snapshotId,version:session.version,revision:session.revision,prompts:session.prompts||session.workspace.prompts});
      }
      if(['list','messages'].includes(input.action)){
        await deps.store.load(input.agentId,owner);
        const result=input.action==='list'?await deps.runtime.list(input.agentId,owner):await deps.runtime.messages(input.runtimeId,input.agentId,owner);
        return res.status(200).json(input.action==='list'?{conversations:result,nextCursor:null}:{messages:result,nextCursor:null});
      }
      let session,eventId;
      if(input.action==='test_start'){
        const agent=await deps.store.load(input.agentId,owner),errors=validateAgentRuntimeWorkspace(agent.workspace);if(errors.length)fail(400,errors.slice(0,3).join(' '));
        const runtimeId=randomUUID();
        await deps.runtime.create({runtimeId,agentId:agent.id,owner,snapshotId:runtimeId,version:agent.draftVersion,revision:agent.draftRevision,workspace:agent.workspace,simulation:true,phoneNumberId:'',from:''});
        session=await deps.runtime.load(runtimeId);eventId='start';
      }else if(input.action==='test_turn'){
        if(!uuid.test(input.runtimeId||''))fail(404,'No se encontró la conversación.');session=await deps.runtime.load(input.runtimeId);
        if(!session.simulation||session.owner!==owner||session.agentId!==input.agentId)fail(404,'No se encontró la prueba para este agente.');eventId=input.eventId;
      }else{
        if(!/^[1-9]\d{6,14}$/u.test(input.from||'')||typeof input.eventId!=='string'||!input.eventId||input.eventId.length>1024)fail(400,'Evento de WhatsApp inválido.');
        const published=await deps.store.loadPublishedAgent(input.phoneNumberId);if(!published)fail(404,'Este número no tiene una versión de agente implementada.');
        const runtimeId=deterministicId(`agent-runtime.v1:${published.agentId}:${published.snapshotId}:${input.phoneNumberId}:${input.from}`);
        await deps.runtime.create({runtimeId,agentId:published.agentId,owner:published.owner,snapshotId:published.snapshotId,version:published.version,revision:published.revision,workspace:published.workspace,simulation:false,phoneNumberId:input.phoneNumberId,from:input.from});
        session=await deps.runtime.load(runtimeId);eventId=input.eventId;
      }
      if(typeof eventId!=='string'||!eventId||eventId.length>1024||input.action!=='test_start'&&(typeof input.message!=='string'||!input.message.trim()||input.message.length>4096))fail(400,'El mensaje de la conversación no es válido.');
      const claim=await deps.runtime.claim(session.runtimeId,eventId);if(claim.duplicate)return res.status(200).json({...publicSession(session),...claim.result,duplicate:true});
      try{
        session=await deps.runtime.load(session.runtimeId);
        const sessionId=session.simulation?`studio_${session.runtimeId}`:session.runtimeId;
        const execute=executor({credentials:deps.credentials,allowedOrigins:deps.allowedOrigins,internalOrigin:deps.internalOrigin,backendToken:env.RESERVATION_IDENTIFICATION_TOKEN,runtimeId:session.runtimeId,simulation:session.simulation,deadlineAt});
        const result=await runTurn({workspace:session.workspace,sessionId,state:session.state||{},message:input.action==='test_start'?undefined:input.message,interaction:input.interaction,eventId,execute,
          initialContext:session.simulation?{}:{telefono_conversacion:`+${session.from}`},deadlineAt,checkpoint:state=>deps.runtime.checkpoint(session.runtimeId,claim.lease,state)});
        const completed=await deps.runtime.complete(session.runtimeId,claim.lease,{...result,userMessage:input.action==='test_start'?'':input.message,eventId});
        return res.status(200).json({...publicSession(session),...completed});
      }catch(error){await deps.runtime.release(session.runtimeId,claim.lease).catch(()=>{});throw error;}
    }catch(error){const safe=error instanceof StudioHttpError||error instanceof AgentRuntimeError,status=safe?error.status:503;return res.status([400,401,403,404,409,413,422,429].includes(status)?status:503).json({error:safe?error.message:'No se pudo ejecutar el agente. Revisá su configuración y volvé a intentar.',...(safe&&typeof error.code==='string'&&/^[A-Z_]{1,60}$/u.test(error.code)?{code:error.code}:{})});}
  };
}
export default createAgentRuntimeHandler();
