import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
export const AGENT_CONTEXT_HEADER='x-studio-agent-context';
export const AGENT_BACKEND_ORIGIN='https://viproomertest5.vercel.app';
export const AGENT_ENDPOINTS=new Set(['entryPoint','chatExtractWithRespuestaIAHandler0','chatExtractWithRespuestaIAHandler1','chatExtractWithRespuestaIAHandler2','chatExtractWithRespuestaIAHandler3','inicioConversacion','datosUsuario','buscarReserva','reservaFutura','consultas','modificarReserva','identifyReservation','reservationGuest','guestAssistance','consultasNovedades','consultasRespuestaPrueba']);
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const hash=value=>createHash('sha256').update(value).digest('hex');
const signature=(data,secret)=>createHmac('sha256',secret).update('studio-agent-context.v1:'+data).digest();
export function endpointName(path){const match=/^\/api\/([A-Za-z0-9]+)(?:\.(?:js|mjs))?$/u.exec(path||'');return match&&AGENT_ENDPOINTS.has(match[1])?match[1]:null;}
export function signAgentContext({runtimeId,path,body,now=Date.now()},secret){
  if(!uuid.test(runtimeId||'')||!endpointName(path)||typeof secret!=='string'||secret.length<32)throw Error('El contexto del agente no está configurado.');
  const payload=Buffer.from(JSON.stringify({v:1,runtimeId,path,bodyHash:hash(JSON.stringify(body)),expiresAt:now+120000})).toString('base64url');
  return payload+'.'+signature(payload,secret).toString('base64url');
}
export function verifyAgentContext(ticket,body,secret,{now=Date.now()}={}){
  if(typeof ticket!=='string'||ticket.length>1800||typeof secret!=='string'||secret.length<32)throw Error('Contexto de agente no autorizado.');
  const [payload,raw,extra]=ticket.split('.');if(!payload||!raw||extra)throw Error('Contexto de agente no autorizado.');
  const actual=Buffer.from(raw,'base64url'),expected=signature(payload,secret);if(actual.length!==expected.length||!timingSafeEqual(actual,expected))throw Error('Contexto de agente no autorizado.');
  let value;try{value=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));}catch{throw Error('Contexto de agente no autorizado.');}
  if(value.v!==1||!uuid.test(value.runtimeId||'')||!endpointName(value.path)||!Number.isFinite(value.expiresAt)||value.expiresAt<now||value.expiresAt>now+125000||value.bodyHash!==hash(JSON.stringify(body)))throw Error('Contexto de agente no autorizado.');
  return value;
}
