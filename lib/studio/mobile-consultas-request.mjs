import {createHttpApiConfig} from './http-api.mjs';
import {StudioHttpError} from './http-api-secrets.mjs';
import {validateMobileConsultasSession} from './mobile-tests.mjs';

const ORIGIN='https://viproomertest5.vercel.app';
const CREDENTIAL='ca5e57db-2e79-4cfb-a51b-d6ca17e96363';
const fail=()=>{throw new StudioHttpError(400,'Revisá la sesión y los datos de la consulta de prueba.');};

// The browser can select a saved test and its session, never an endpoint or recipient.
export function prepareMobileConsultasRequest(snapshot,payload){
  const id_sesion=validateMobileConsultasSession(snapshot,payload.id_sesion);
  let pathname,body;
  if(payload.action==='mobile_consultas_poll'){
    if(payload.desde!=null&&(typeof payload.desde!=='string'||payload.desde.length>160||/[\r\n]/u.test(payload.desde)))fail();
    pathname='consultasNovedades';body={id_sesion,...(payload.desde?{desde:payload.desde}:{})};
  }else if(payload.action==='mobile_consultas_reply'){
    if(typeof payload.id_consulta!=='string'||!/^consulta_simple_[A-Za-z0-9_-]{1,120}$/u.test(payload.id_consulta)||typeof payload.respuesta!=='string'||!payload.respuesta.trim()||payload.respuesta.length>4000||!['general','property','unit','reserva'].includes(payload.alcance))fail();
    pathname='consultasRespuestaPrueba';
    body={id_sesion,id_consulta:payload.id_consulta,respuesta:payload.respuesta.trim(),alcance:payload.alcance};
  }else fail();
  return {...createHttpApiConfig(),url:`${ORIGIN}/api/${pathname}`,method:'POST',authType:'bearer',credentialId:CREDENTIAL,
    bodyFormat:'json',body:JSON.stringify(body),timeoutMs:20000};
}
