import {getApp,getApps} from 'firebase/app';
import {getAuth} from 'firebase/auth';
export async function requestAgentRuntime(action,payload={},signal){
  const app=getApps().find(item=>item.name==='studio-http-operator')||getApp(),user=getAuth(app).currentUser;
  if(!user||user.isAnonymous)throw Error('Ingresá con tu cuenta de operador.');
  const token=await user.getIdToken();
  let response;try{response=await fetch('/api/agent-runtime',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({action,...payload}),cache:'no-store',redirect:'error',signal:signal||AbortSignal.timeout(58000)});}catch(error){if(signal?.aborted)throw error;throw Error('No pudimos confirmar la respuesta. Reintentá el mismo mensaje o reiniciá la prueba.');}
  const result=await response.json().catch(()=>null);if(!response.ok||!result)throw Object.assign(new Error(result?.error||'La prueba del agente no está disponible.'),{status:response.status,code:result?.code});return result;
}
