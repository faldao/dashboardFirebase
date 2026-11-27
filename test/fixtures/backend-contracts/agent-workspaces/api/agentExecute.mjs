import {verifyAgentContext,endpointName,AGENT_CONTEXT_HEADER} from '../lib/studio/agent-context-ticket.mjs';
import {withAgentPromptContext} from '../lib/studio/agent-prompt-context.mjs';
const loaders={
  entryPoint:()=>import('./entryPoint.js'),chatExtractWithRespuestaIAHandler0:()=>import('./chatExtractWithRespuestaIAHandler0.js'),
  chatExtractWithRespuestaIAHandler1:()=>import('./chatExtractWithRespuestaIAHandler1.js'),chatExtractWithRespuestaIAHandler2:()=>import('./chatExtractWithRespuestaIAHandler2.js'),chatExtractWithRespuestaIAHandler3:()=>import('./chatExtractWithRespuestaIAHandler3.js'),
  inicioConversacion:()=>import('./inicioConversacion.js'),datosUsuario:()=>import('./datosUsuario.js'),buscarReserva:()=>import('./buscarReserva.js'),reservaFutura:()=>import('./reservaFutura.js'),consultas:()=>import('./consultas.js'),modificarReserva:()=>import('./modificarReserva.js'),
  identifyReservation:()=>import('./identifyReservation.js'),reservationGuest:()=>import('./reservationGuest.js'),guestAssistance:()=>import('./guestAssistance.js'),consultasNovedades:()=>import('./consultasNovedades.js'),consultasRespuestaPrueba:()=>import('./consultasRespuestaPrueba.js'),
};
async function loadContext(runtimeId,secret){
  const origin=process.env.STUDIO_AGENT_RUNTIME_ORIGIN||'https://dashboard-firebase-wine.vercel.app';
  if(new URL(origin).protocol!=='https:')throw Error('Runtime no configurado.');
  const response=await fetch(new URL('/api/agent-runtime',origin),{method:'POST',headers:{Authorization:`Bearer ${secret}`,'Content-Type':'application/json'},body:JSON.stringify({action:'context',runtimeId}),redirect:'error',signal:AbortSignal.timeout(9000),cache:'no-store'});
  if(!response.ok)throw Error('No se pudo recuperar la versión fija del agente.');
  const value=await response.json();if(!Array.isArray(value.prompts))throw Error('Contexto no disponible.');return value;
}
export function createAgentExecute({secret=()=>process.env.RESERVATION_IDENTIFICATION_TOKEN,context=loadContext,handlers=loaders,now=Date.now}={}){
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    if(req.method!=='POST')return res.status(405).json({error:'Método no permitido.'});
    let ticket;try{ticket=verifyAgentContext(req.headers?.[AGENT_CONTEXT_HEADER],req.body,secret(),{now:now()});}catch{return res.status(401).json({error:'Contexto de agente no autorizado.'});}
    try{const fixed=await context(ticket.runtimeId,secret()),name=endpointName(ticket.path),handler=await handlers[name]?.();if(typeof handler?.default!=='function')throw Error('Endpoint no disponible.');
      return await withAgentPromptContext(fixed,()=>handler.default({...req,url:ticket.path},res));
    }catch{if(!res.headersSent)return res.status(503).json({error:'No se pudo ejecutar la versión del agente. Revisá los prompts y la configuración de esta versión.'});}
  };
}
export default createAgentExecute();
