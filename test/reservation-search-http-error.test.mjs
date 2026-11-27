import test from 'node:test';
import assert from 'node:assert/strict';
import {createSimpleConversationWorkspace,RESERVATION_SEARCH_FLOW_ID} from '../lib/studio/simple-conversation-flows.mjs';
import {simulateFlow} from '../lib/studio/flow-preview.mjs';

test('un error HTTP de Buscar conserva el contexto visible y toma la salida de error',()=>{
  const workspace=createSimpleConversationWorkspace(),fixtures={},sessionId='sesion_error_lectura';
  const context={nombre_usuario:'Ale',nombre_titular:'Ale Ludueña',telefono:'+5492221476',correo:'ale@example.com'};
  const run=()=>simulateFlow({flow:workspace.flows[0],flows:workspace.flows,sessionId,stepInputHistory:fixtures});
  const save=(entry,value)=>{(fixtures[`${entry.flowId}:${entry.stepId}`]||=[]).push(value);};
  save(run().trace.at(-1),'tengo una reserva');
  for(let count=0;count<3;count++){
    const entry=run().trace.at(-1);assert.equal(entry.awaitingInput,'http');
    save(entry,entry.flowId===RESERVATION_SEARCH_FLOW_ID?{status:503,ok:false,body:{error:'Consulta no disponible'}}:{status:200,ok:true,body:{id_sesion:sessionId,intencion:count===0?'identificar_reserva':'datos_confirmados',respuesta:'',contexto:context,historial_conversacion:[]}});
  }
  const result=run();assert.equal(result.status,'awaiting_input');assert.equal(result.trace.at(-1).flowId,RESERVATION_SEARCH_FLOW_ID);
  assert.match(result.trace.at(-1).message,/Conservé los datos/iu);assert.deepEqual(result.variables.contexto,context);assert.equal(result.variables.id_sesion,sessionId);assert.deepEqual(result.trace.at(-2).outputs,{});
});
