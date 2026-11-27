import { loadDevelopmentServices, authenticateDevelopment, requireDevelopmentBearer, jsonPayload, sendError } from '../lib/development/server.mjs';
import { publicTask, fail, instruction, assertDeployable, identifier } from '../lib/development/model.mjs';
import { requireConfiguration } from '../lib/development/config.mjs';
import { logDevelopmentFailure } from '../lib/development/safe-error-log.mjs';
const MUTATIONS=new Set(['instruct','preview','checks','commit','deploy_preview','publish','file_write']);
export function createDevelopmentHandler({services=loadDevelopmentServices}={}) {
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    if(req.method!=='POST'){res.setHeader('Allow','POST');return res.status(405).json({error:'Usá POST para administrar tareas de Desarrollo.'});}
    let phase='require_bearer',action,operationId;
    try {
      requireDevelopmentBearer(req);phase='load_services';const s=await services();
      phase='auth';const owner=await authenticateDevelopment(req,s);
      phase='parse';const input=await jsonPayload(req);action=input.action;operationId=input.operationId;phase='validate';
      if(input.action==='diagnostics')return res.status(200).json({configuration:s.configuration});
      if(input.action==='list'){phase='store_list';return res.status(200).json({tasks:await s.store.list(owner)});}
      if(input.action==='create') {
        identifier(input.operationId);instruction(input.instruction);
        if(input.repository && input.repository!==s.config.repository)fail(403,'Sólo se admite el repositorio configurado en el servidor.');
        phase='store_create';let task=await s.store.create(owner,input,s.config);
        if(!s.configuration.configured){phase='store_update';task=await s.store.update(task.id,owner,t=>{t.state='unconfigured';t.error={code:'configuration_missing',message:s.configuration.reasons.join('\n')};});}
        else if(!task.baseSha&&!task.operation){phase='coordinator_submit';task=(await s.coordinator.submit(owner,{action:'instruct',taskId:task.id,instruction:input.instruction,operationId:input.operationId,expectedRevision:task.revision})).task;}
        phase='response';
        return res.status(201).json({task:publicTask(task)});
      }
      phase='store_load';const task=await s.store.load(input.taskId,owner);
      if(input.action==='load') {phase='coordinator_wake';let recoveryWarning=null;try{await s.coordinator.wake(task);}catch{recoveryWarning='La tarea se recuperó, pero la cola de ejecución no está disponible. Revisá la configuración antes de continuar.';}return res.status(200).json({task:{...publicTask(task),...(recoveryWarning?{recoveryWarning}:{})}});}
      if(input.action==='events'){phase='store_events';return res.status(200).json({events:await s.store.events(task.id,owner,input.after),task:publicTask(task)});}
      if(input.action==='cancel'){phase='coordinator_cancel';return res.status(200).json({task:publicTask(await s.coordinator.cancel(owner,task.id))});}
      phase='validate';
      if(task.repository!==s.config.repository||task.project&&task.project!==s.config.projectId)fail(409,'La tarea pertenece a otra configuración de proyecto. Restaurá esa configuración para operar sobre sus archivos o versiones.');
      if(input.action==='versions')return res.status(200).json({versions:task.versions,task:publicTask(task)});
      if(input.action==='diff') {
        if(input.sha){if(!task.versions.some(v=>v.sha===input.sha))fail(404,'La versión no pertenece a esta tarea.');phase='git_diff';const comparison=await s.git.diff(input.sha,task.baseSha);return res.status(200).json({diff:{revision:input.sha,files:(comparison.files||[]).map(f=>({path:f.filename,status:f.status,patch:f.patch||'',binary:!f.patch})),truncated:Boolean(comparison.files?.length>=300)},task:publicTask(task)});}
        return res.status(200).json({diff:task.diff||{text:'',files:[]},task:publicTask(task)});
      }
      if(input.action==='files'||input.action==='file_read') {
        if(task.operation)fail(409,'El agente está trabajando. Esperá o detenelo antes de abrir archivos.');
        if(!task.sandbox?.name || task.sandbox.status!=='running')fail(409,'Iniciá o reanudá la tarea antes de abrir sus archivos.');
        phase='workspace_read';return res.status(200).json(input.action==='files'?{files:await s.workspace.files(task)}:{file:await s.workspace.read(task,input.path)});
      }
      if(MUTATIONS.has(input.action)) {
        if(!Object.hasOwn(input,'expectedRevision'))fail(400,'La operación necesita la revisión de partida.');
        identifier(input.operationId);requireConfiguration(s.config,input.action);
        if(input.action==='instruct'&&task.operation&&task.pendingInput) {
          instruction(input.instruction);
          phase='store_update';const next=await s.store.update(task.id,owner,t=>{if(t.operation!==task.operation||t.revision!==input.expectedRevision)fail(409,'La solicitud de respuesta cambió. Recargá la tarea.');if(t.messages.some(m=>m.id===input.operationId)||t.pendingResponse?.id===input.operationId)return;if(t.pendingResponse)fail(409,'Ya hay una respuesta pendiente.');const action=t.pendingInput?.actions?.find(a=>a.id===input.actionId&&['function_call','mcp_approval_request'].includes(a.type));if(!action?.id)fail(409,'La acción cambió o requiere reconectar el entorno. Revisá la solicitud actual antes de responder.');t.pendingResponse={id:input.operationId,text:input.instruction,actionId:action.id};t.state='running';},'agent.response_queued');
          return res.status(202).json({task:publicTask(next),operation:{id:task.operation,state:'queued'}});
        }
        if(['deploy_preview','publish'].includes(input.action)){assertDeployable(task,input.sha);if(input.action==='publish'&&input.confirm!==true)fail(400,'Confirmá explícitamente el commit que querés publicar.');}
        phase='coordinator_submit';const {task:next,operation}=await s.coordinator.submit(owner,input);
        return res.status(202).json({task:publicTask(next),operation:{id:operation.id,state:operation.state,phase:operation.phase}});
      }
      fail(400,'La acción de Desarrollo no está disponible.');
    }catch(error){logDevelopmentFailure(error,{phase,action,operationId});return sendError(res,error);}
  };
}
export default createDevelopmentHandler();
