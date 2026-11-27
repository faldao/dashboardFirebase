import {executeHttpApi} from './http-api-execution.mjs';
import {prepareHttpRequest,getHttpHeaderCredentialIds} from './http-api.mjs';
import {prepareConversationHttpRequest,materializeConversationJson} from './conversation-http.mjs';
import {signAgentContext,AGENT_CONTEXT_HEADER,AGENT_BACKEND_ORIGIN,endpointName} from './agent-context-ticket.mjs';
import {StudioHttpError} from './http-api-secrets.mjs';
const simpleSessions=new Set(['inicioConversacion','datosUsuario','buscarReserva','reservaFutura','consultas','modificarReserva','consultasNovedades','consultasRespuestaPrueba']);

export function createAgentApiExecutor({credentials,allowedOrigins,internalOrigin,backendToken,runtimeId,simulation,execute=executeHttpApi,now=Date.now,deadlineAt}){
  return async(original,inputs,{sessionId})=>{
    const contextual=prepareConversationHttpRequest(original,inputs,{internalOrigin});
    let config=contextual.config,variables=contextual.variables;
    const resolved=prepareHttpRequest(config,variables,{internalOrigin});
    if(resolved.url.origin===AGENT_BACKEND_ORIGIN){
      const endpoint=endpointName(resolved.url.pathname);
      if(!endpoint||resolved.method!=='POST'||resolved.url.search||config.bodyFormat!=='json')throw new StudioHttpError(400,'Esta API interna todavía no admite una versión de agente aislada.');
      let body;try{body=JSON.parse(resolved.body);}catch{throw new StudioHttpError(400,'La API del agente necesita un cuerpo JSON válido.');}
      const field=simpleSessions.has(endpoint)?'id_sesion':'session_id';
      if(body[field]!==sessionId||['id_sesion','session_id'].some(name=>Object.hasOwn(body,name)&&body[name]!==sessionId))throw new StudioHttpError(400,'La API debe conservar el identificador de esta conversación.');
      if(simulation)body={...body,simulation:true};
      if(!simulation&&Object.hasOwn(body,'simulation'))body={...body,simulation:false};
      const materialized=materializeConversationJson(body,{},'studio_agent_literal_');
      const context=signAgentContext({runtimeId,path:resolved.url.pathname,body,now:now()},backendToken);
      // The saved API definition remains unchanged. Only this server transport
      // dispatches it with the frozen prompt catalog of the current snapshot.
      config={...config,url:AGENT_BACKEND_ORIGIN+'/api/agentExecute.mjs',query:[],headers:[...(config.headers||[]).filter(row=>row.key?.toLowerCase()!==AGENT_CONTEXT_HEADER),{id:'agent-context',enabled:true,key:AGENT_CONTEXT_HEADER,value:context}],body:materialized.body};
      variables={...variables,...materialized.variables};
    }else if(simulation)throw new StudioHttpError(400,'Esta API externa necesita un entorno de prueba aislado. La prueba del agente no ejecuta cambios sobre servicios externos.');
    const [credential,headerCredentials]=await Promise.all([
      config.authType==='none'?undefined:credentials.get(config.credentialId,config.authType),
      Promise.all(getHttpHeaderCredentialIds(config).map(async id=>[id,await credentials.get(id,'apiKey')])).then(values=>new Map(values)),
    ]);
    if(deadlineAt)config={...config,timeoutMs:Math.max(1000,Math.min(Number(config.timeoutMs)||30000,deadlineAt-now()-2000))};
    const result=await execute(config,{variables,allowedOrigins,internalOrigin,credential,headerCredentials});
    // Transport previews can contain signed private context tickets. They are
    // never exposed to the simulator, conversation transcript or flow fixtures.
    return{ok:result.ok,status:result.status,body:result.body,durationMs:result.durationMs,error:result.error};
  };
}
