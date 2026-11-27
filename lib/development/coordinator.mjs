import { randomBytes } from 'node:crypto';
import { fail, instruction, invalidate, redact, assertDeployable } from './model.mjs';
import { checkCommandResult } from './commands.mjs';
const stamp=()=>new Date().toISOString();
const AGENT_INSTRUCTIONS='Trabajás sobre el repositorio de Agent Studio en el directorio indicado. Leé AGENTS.md e instrucciones locales. Conservá los cambios actuales. Modificá archivos reales y ejecutá las comprobaciones disponibles. No publiques, no hagas push, no accedas a servicios productivos ni busques secretos. Las versiones y despliegues los gestiona el servidor de Agent Studio. Comunicá en español argentino los resultados y bloqueos.';
export function createDevelopmentCoordinator({store,queue,agents,sandbox,workspace,commands,git,deploy,config}) {
  const safe=value=>redact(value,[config.apiKey,config.executorApiKey,config.githubToken,config.deployToken,config.sandboxToken]);
  async function enqueue(taskId,operationId,tick,delaySeconds=0) {return queue.send({taskId,operationId,tick},{delaySeconds});}
  async function inventory(task) {return workspace.inventory(task);}
  function applyInventory(task,value) {invalidate(task,value.tree);task.changedFiles=value.files;task.diff={text:value.diff,truncated:value.truncated,revision:value.tree};}
  async function recoveredItems(task) {
    let cursor=task.itemsCursor,more=true,requests=0;
    const recovery=task.connection?.itemRecovery||{},changes=new Map();
    const pending=new Map((recovery.pending||[]).map(item=>[item.id,item]));
    const previousPending=new Set(pending.keys());
    const terminal=new Set([...(recovery.terminalIds||[]),...task.messages.filter(message=>['completed','failed'].includes(message.status)).map(message=>message.id)]);
    const remember=(item,after)=>{
      if(typeof item?.id!=='string'||!item.id)return;
      const completed=['completed','failed'].includes(item.status);
      // A stale partial snapshot cannot overwrite an already terminal item.
      if(!completed&&(terminal.has(item.id)||['completed','failed'].includes(changes.get(item.id)?.status)))return;
      changes.set(item.id,item);
      if(completed){pending.delete(item.id);terminal.add(item.id);}
      else if(['in_progress','incomplete'].includes(item.status)) {
        const previous=pending.get(item.id);
        if(after!==undefined||previous)pending.set(item.id,{id:item.id,after:after??previous?.after??null,status:item.status});
      }
    };
    // Creation-order cursor discovers new items; it is not a final-content marker.
    for(let page=0;page<5&&more;page++) {
      const items=await agents.listItems(task.agent.sessionId,{after:cursor,limit:100,order:'asc'});
      requests++;
      let previous=cursor??null;
      for(const item of items.data||[]) {
        remember(item,previous);
        if(typeof item?.id==='string'&&item.id){cursor=item.id;previous=item.id;}
      }
      more=Boolean(items.has_more);if(items.last_id)cursor=items.last_id;
    }
    // Revisit recent items, including ones seen by an older controller version.
    const tail=await agents.listItems(task.agent.sessionId,{limit:100,order:'desc'});
    requests++;
    const recent=[...(tail.data||[])].reverse();
    let previous=null;
    if(tail.has_more&&recent[0]?.id) {
      const older=await agents.listItems(task.agent.sessionId,{after:recent[0].id,limit:1,order:'desc'});
      requests++;
      previous=older.data?.[0]?.id;
    }
    for(const item of recent){remember(item,previous);if(item?.id)previous=item.id;}
    // The SDK has no retrieveItem. An item's predecessor is a stable exclusive
    // cursor: one ascending result re-fetches it even after it leaves the tail.
    let refreshIds=recovery.sessionStatus!==task.agent?.status||!recovery.refreshIds?.length?[...pending.keys()]:recovery.refreshIds.filter(id=>pending.has(id));
    for(const id of pending.keys())if(!previousPending.has(id)&&!refreshIds.includes(id))refreshIds.push(id);
    const selected=refreshIds.slice(0,Math.max(0,7-requests));
    for(const id of selected) {
      const item=pending.get(id);
      if(!item)continue;
      const result=await agents.listItems(task.agent.sessionId,{...(item.after?{after:item.after}:{}),limit:1,order:'asc'});
      if(result.data?.[0]?.id===item.id){remember(result.data[0],item.after);refreshIds=refreshIds.filter(value=>value!==id);}
    }
    refreshIds=refreshIds.filter(id=>pending.has(id));
    // incomplete can be a terminal/truncated outcome, so keep refreshing it
    // without waiting forever. In-progress output and an unfinished refresh pass
    // must settle before releasing the mutex. A status transition starts a fresh
    // pass so items read before terminal publication are checked once afterwards.
    const activePending=[...pending.values()].some(item=>item.status==='in_progress');
    const awaitingSettlement=pending.size>0&&['in_progress','requires_action'].includes(task.agent?.status);
    return {cursor,changes:[...changes.values()],more:more||refreshIds.length>0||awaitingSettlement||activePending,pending:[...pending.values()],refreshIds,sessionStatus:task.agent?.status,terminalIds:[...terminal].slice(-500)};
  }
  function applyItems(task,{cursor,changes,pending,refreshIds,sessionStatus,terminalIds}) {
    task.itemsCursor=cursor;
    task.connection={...task.connection,itemRecovery:{pending,refreshIds,sessionStatus,terminalIds}};
    const indexes=new Map(task.messages.map((message,index)=>[message.id,index]));
    for(const item of changes) {
      if(item.role==='user')continue;
      const index=indexes.get(item.id),previous=index===undefined?null:task.messages[index];
      const text=(Array.isArray(item.content)?item.content:[]).filter(c=>['output_text','input_text','text'].includes(c.type)&&typeof c.text==='string').map(c=>c.text).join('\n');
      let message;
      if(text||previous?.role==='assistant'&&item.status==='completed')message={id:item.id,role:item.role||'assistant',text:safe(text),...(item.status?{status:item.status}:{}),...(item.phase?{phase:item.phase}:{})};
      else if(item.type?.includes('command')||item.type?.includes('tool'))message={id:item.id,role:'tool',text:safe(item.command||item.name||item.type),result:safe(item.output||item.status||''),...(item.status?{status:item.status}:{})};
      if(!message)continue;
      if(previous&&previous.role===message.role&&previous.text===message.text&&previous.result===message.result&&previous.status===message.status&&previous.phase===message.phase)continue;
      message={...previous,...message,createdAt:previous?.createdAt||stamp()};
      if(index===undefined){indexes.set(item.id,task.messages.length);task.messages.push(message);}else task.messages[index]=message;
    }
  }
  const coordinator={
    async submit(owner,input) {
      if(input.action==='instruct')instruction(input.instruction);
      const result=await store.begin(input.taskId,owner,input);
      if(!['completed','failed','cancelled'].includes(result.operation.state))await enqueue(input.taskId,input.operationId,result.operation.tick);
      return result;
    },
    async wake(task,{force=false}={}) {
      if(!task.operation)return;
      const op=await store.getOperation(task.id,task.operation);
      if(!op||['completed','failed','cancelled'].includes(op.state)||op.lease?.until>Date.now())return;
      if(!force&&Date.now()-Date.parse(op.updatedAt||op.createdAt)<45000)return;
      // A browser returning after queue retention expired can wake the persisted
      // operation. Task leases still serialize duplicate deliveries.
      await queue.send({taskId:task.id,operationId:op.id,tick:op.tick},{key:`recover:${task.id}:${op.id}:${Math.floor(Date.now()/45000)}`});
    },
    async cancel(owner,id) {
      const task=await store.load(id,owner);
      if(!task.operation)return task;
      // Cancel under the worker lease, never from a delayed browser request.
      const current=await store.update(id,owner,current=>{if(current.operation!==task.operation)fail(409,'El turno cambió.');current.cancelRequested=true;current.state='stopping';},'agent.cancel_requested');
      await coordinator.wake(current,{force:true});return current;
    },
    async run(payload) {
      if(payload.kind==='idle')return coordinator.idle(payload);
      const claim=await store.claim(payload.taskId,payload.operationId);if(!claim)return;
      let {task,operation:op,token}=claim;
      let delay=1,done=false;
      const save=async fn=>{const r=await store.checkpoint(task.id,op.id,fn,{leaseToken:token,release:false});task=r.task;op=r.operation;};
      const phase=async next=>save((_task,operation)=>{operation.phase=next;});
      try {
        if(task.repository!==config.repository||task.project&&task.project!==config.projectId)fail(409,'La configuración cambió de proyecto o repositorio. No se modificaron otros recursos.','project_scope_changed');
        if(!task.project)await save(t=>{t.project=config.projectId;});
        if(Date.now()-Date.parse(op.createdAt)>config.turnTimeoutMs && !op.timeoutRequested) {
          await save((t,o)=>{t.cancelRequested=true;t.state='stopping';o.timeoutRequested=true;});
        }
        if(task.cancelRequested && !op.cancellationSent) {
          let cancelReceipt=null,cancelCommand=null;
          if(op.phase==='install_wait')cancelReceipt=`${op.id}-install`;
          if(op.phase==='check_wait')cancelReceipt=`${op.id}-check-${op.checkIndex}`;
          if(cancelReceipt)await commands.cancel(task,cancelReceipt);
          if(['checkout_wait','executor_install_wait'].includes(op.phase)&&op.command){cancelCommand=op.command;await sandbox.stopCommand(workspace.name(task),cancelCommand);}
          if(['preview_wait','preview_stop_wait','idle_preview_stop_wait'].includes(op.phase)&&task.preview?.process){cancelCommand=task.preview.process;await sandbox.stopCommand(workspace.name(task),cancelCommand);}
          if(task.agent?.sessionId)await agents.cancelSession(task.agent.sessionId);
          await save((_t,o)=>{o.cancelReceipt=cancelReceipt;o.cancelCommand=cancelCommand;o.cancellationSent=true;o.phase='cancel_wait';});
        }
        if(op.phase==='start') {
          if(op.action==='idle_pause')await phase('idle_pause');
          else if(['deploy_preview','publish'].includes(op.action)) {assertDeployable(task,op.input.sha);await phase('deploy');}
          else if(!task.baseSha) {
            const base=await git.initialize(task);await save((t,o)=>{Object.assign(t,base);t.currentSha=base.baseSha;o.phase='sandbox';});
          } else await phase(!task.sandbox?.name?'sandbox':!task.checkoutReady?'checkout':'resume');
        } else if(op.phase==='sandbox') {
          const name=`studio-${task.id}`;let value;
          try{value=await sandbox.attach(name);}catch(error){if(!['PROVIDER_RESOURCE_NOT_FOUND_OR_UNAVAILABLE'].includes(error.code))throw error;}
          if(!value)value=await sandbox.create({name,snapshotId:config.snapshotId||undefined});
          if(value.status!=='running')value=await sandbox.resume(name);
          await save((t,o)=>{t.sandbox={...value,id:value.name};o.phase='checkout';});
        } else if(op.phase==='checkout') {
          const command=await sandbox.checkoutPublicRepository(workspace.name(task),{repository:config.repository,baseSha:task.baseSha,branch:task.branch});
          await save((t,o)=>{o.command=command;o.phase='checkout_wait';});
        } else if(op.phase==='checkout_wait') {
          const r=await sandbox.retrieveCommand(workspace.name(task),{...op.command,includeOutput:true});
          if(r.exitCode===null)delay=3;
          else {if(r.exitCode!==0)fail(502,'Falló la preparación del checkout. Se conservó el entorno.');await save((t,o)=>{t.checkoutReady=true;o.phase='install';});}
        } else if(op.phase==='install') {
          // Honor this repository's actual package manager and immutable lockfile.
          const scripts=await workspace.scripts(task), files=await workspace.files(task),paths=new Set(files.map(f=>f.path));
          let command,args;
          if(paths.has('package-lock.json')){command='npm';args=['ci'];}
          else if(paths.has('pnpm-lock.yaml')){command='pnpm';args=['install','--frozen-lockfile'];}
          else if(paths.has('yarn.lock')){command='yarn';args=['install','--immutable'];}
          else fail(409,'El repositorio necesita un lockfile para instalar dependencias de forma reproducible.');
          await commands.start(task,`${op.id}-install`,command,args);
          await save((t,o)=>{t.commands={install:[command,...args].join(' '),development:scripts.dev||null};o.phase='install_wait';});
        } else if(op.phase==='install_wait') {
          const r=await commands.poll(task,`${op.id}-install`);
          await save(t=>{t.install={...r};});
          if(['pending','running'].includes(r.state))delay=3;
          else if(r.state!=='passed')fail(409,'La instalación falló. Conservamos los archivos y el log.');
          else await phase(task.agent.sessionId?'executor_install':'session_intent');
        } else if(op.phase==='resume') {
          let value=await sandbox.attach(workspace.name(task));
          const restarted=value.status!=='running';if(restarted)value=await sandbox.resume(workspace.name(task));
          await save((t,o)=>{t.sandbox={...value,id:value.name};if(restarted){t.executor=null;t.preview={status:'stopped',reason:'El entorno se reanudó; la vista previa debe reiniciarse.'};}o.phase=op.action==='instruct'?(!t.agent.sessionId?'session_intent':restarted?'executor_install':'executor_check'):'execute';});
        } else if(op.phase==='session_intent') {
          // Persist intent before calling the provider. A lost response is reconciled by metadata.
          await phase('session_create');
        } else if(op.phase==='session_create') {
          const recovered=await agents.findSessionByTask(task.id,{metadataKey:'studioTask'});
          if(recovered.ambiguous)fail(409,'OpenAI informó más de una sesión para esta tarea.');
          let session=recovered.session;
          if(!session) {
            if(task.sessionCreationStarted)await phase('session_reconcile');
            else {await save((t,o)=>{t.sessionCreationStarted=stamp();o.phase='session_reconcile';});session=await agents.createSession({instructions:AGENT_INSTRUCTIONS,metadata:{studioTask:task.id,repository:config.repository}});}
          }
          if(session)await save((t,o)=>{t.agent={sessionId:session.id,environmentId:session.environment.id,status:session.status};t.connection={session};o.phase='executor_install';});
        } else if(op.phase==='session_reconcile') {
          const recovered=await agents.findSessionByTask(task.id,{metadataKey:'studioTask'}),session=recovered.session;
          if(recovered.ambiguous)fail(409,'Hay varias sesiones para esta tarea. No creamos otra.');
          if(!session){if(Date.now()-Date.parse(task.sessionCreationStarted)>120000)fail(409,'OpenAI no confirmó el identificador de la sesión. No se creará otra automáticamente; revisá el acceso y el historial de sesiones.','session_creation_uncertain');delay=5;}
          else await save((t,o)=>{t.agent={sessionId:session.id,environmentId:session.environment.id,status:session.status};t.connection={session};o.phase='executor_install';});
        } else if(op.phase==='executor_install') {
          const p=await sandbox.installExecutor(workspace.name(task));await save((_t,o)=>{o.command=p;o.phase='executor_install_wait';});
        } else if(op.phase==='executor_install_wait') {
          const r=await sandbox.retrieveCommand(workspace.name(task),{...op.command,includeOutput:true});
          if(r.exitCode===null)delay=3;
          else {if(r.exitCode!==0)fail(502,'No se pudo instalar el executor oficial de Agents API.');await phase('executor_start');}
        } else if(op.phase==='executor_start') {
          const session=await agents.retrieveSession(task.agent.sessionId),p=await sandbox.startExecutor(workspace.name(task),session);
          await save((t,o)=>{t.connection={session};t.executor=p;o.phase='executor_check';});
        } else if(op.phase==='executor_check') {
          const environment=await agents.environmentStatus(task.agent.environmentId);
          if(environment.status!=='connected') {
            if(!task.executor)await phase('executor_start');
            else {const p=await sandbox.executorHealth(workspace.name(task),task.executor);if(p.exitCode!==null)await phase('executor_start');else delay=3;}
          } else await phase('execute');
        } else if(op.phase==='execute') {
          if(op.action==='instruct') {
            const turns=await agents.listTurns(task.agent.sessionId,{limit:100,order:'desc'});
            await save((_t,o)=>{o.baselineTurns=(turns.data||[]).filter(r=>r.subagent_id==null).map(r=>r.id);o.phase='send_input';});
          } else if(op.action==='file_write') {
            await workspace.write(task,op.input);const value=await inventory(task);await save(t=>applyInventory(t,value));done=true;
          } else if(op.action==='checks') {
            const scripts=await workspace.scripts(task),value=await inventory(task);
            const checks=[['types','Tipos',scripts.typecheck?'typecheck':scripts['check:types']?'check:types':null],['lint','Lint',scripts.lint?'lint':null],['tests','Tests',scripts.test?'test':null],['build','Build',scripts.build?'build':null],['workspace','Tests de workspace (opcional)',scripts['test:workspace']?'test:workspace':null]].map(([id,name,script])=>({id,name,command:script?`npm run ${script}`:null,script,state:script?'queued':'not_configured',required:id==='workspace'?false:Boolean(script)||['tests','build'].includes(id),revision:value.tree}));
            await save((t,o)=>{applyInventory(t,value);t.verifiedRevision=null;t.checks=checks;t.state='checking';o.checkIndex=0;o.phase='check_start';});
          } else if(op.action==='preview')await phase('preview_start');
          else if(op.action==='commit')await phase('commit');
          else fail(400,'Operación no disponible.');
        } else if(op.phase==='send_input') {
          await agents.sendInput(task.agent.sessionId,instruction(op.input.instruction),{idempotencyKey:op.id});
          await save((t,o)=>{if(!t.messages.some(m=>m.id===op.id))t.messages.push({id:op.id,role:'user',text:op.input.instruction,createdAt:stamp()});t.state='running';t.agent.status='in_progress';o.phase='turn';o.startedTurnAt=Date.now();});
        } else if(op.phase==='cancel_wait'&&op.cancelReceipt) {
          const r=await commands.poll(task,op.cancelReceipt);
          if(['pending','running'].includes(r.state))delay=3;else await save((_t,o)=>{o.cancelReceipt=null;});
        } else if(op.phase==='cancel_wait'&&op.cancelCommand) {
          const r=await sandbox.retrieveCommand(workspace.name(task),op.cancelCommand);
          if(r.exitCode===null)delay=3;else await save((_t,o)=>{o.cancelCommand=null;});
        } else if(op.phase==='cancel_wait'&&!task.agent.sessionId) {
          if(task.sandbox?.name)await sandbox.pause(workspace.name(task));done=true;
        } else if(op.phase==='turn'||op.phase==='cancel_wait') {
          const session=await agents.retrieveSession(task.agent.sessionId),items=await recoveredItems(task),turns=await agents.listTurns(task.agent.sessionId,{limit:100,order:'desc'});
          const roots=(turns.data||[]).filter(r=>r.subagent_id==null),root=op.rootTurnId?roots.find(r=>r.id===op.rootTurnId):roots.find(r=>!(op.baselineTurns||[]).includes(r.id));
          if(root&&!op.rootTurnId)await save((_t,o)=>{o.rootTurnId=root.id;});
          const required=(session.required_actions||[]).filter(a=>!(op.resolvedActionIds||[]).includes(a.request_id||a.call_id||a.environment_id));let responded=false;
          await save(t=>{applyItems(t,items);t.agent.status=session.status;t.connection={...t.connection,requiredActions:required};t.pendingInput=session.status==='requires_action'&&required.length?{type:'provider_action',actions:required.map(a=>({id:a.request_id||a.call_id||a.environment_id,type:a.type})),message:safe(required.map(a=>a.request?.message||`${a.type}: ${a.name||'respondé para continuar'}`).join('\n'))}:null;if(t.pendingInput)t.state='waiting';});
          if(task.pendingResponse && required.length) {
            const action=required.find(a=>(a.type==='function_call'||a.type==='mcp_approval_request')&&(a.request_id||a.call_id)===task.pendingResponse.actionId);
            if(action){await agents.respondToAction(session.id,action,task.pendingResponse.text,{idempotencyKey:task.pendingResponse.id});await save((t,o)=>{t.messages.push({id:t.pendingResponse.id,role:'user',text:t.pendingResponse.text,createdAt:stamp()});o.resolvedActionIds=[...(o.resolvedActionIds||[]),t.pendingResponse.actionId];t.pendingResponse=null;t.pendingInput=null;t.state='running';});responded=true;}
            else await save(t=>{t.pendingResponse=null;t.error={code:'provider_action_changed',message:'La solicitud del proveedor cambió antes de recibir la respuesta. Revisá la acción actual.'};});
          }
          if(responded)delay=1;
          else if(session.status==='in_progress'||items.more||(!root&&op.phase!=='cancel_wait')||root&&['queued','in_progress','waiting'].includes(root.status))delay=3;
          else if(session.status==='failed'||session.status==='budget_reached')fail(502,`El agente quedó en estado ${session.status}. Sus archivos se conservaron.`);
          else if(session.status==='requires_action') {await save(t=>{t.state=required.length?'waiting':'running';});delay=3;}
          else {
            const status=await sandbox.attach(workspace.name(task));
            if(status.status==='running'){const value=await inventory(task);await save(t=>applyInventory(t,value));}
            else await save(t=>{t.sandbox={...t.sandbox,...status};t.verifiedRevision=null;t.revision=null;t.preview={...t.preview,status:'stopped',reason:'El entorno está suspendido. Se retomarán sus archivos al continuar.'};});
            if(root?.status==='failed')fail(502,'El turno del agente falló. Los archivos se conservaron.','agent_turn_failed');done=true;
          }
        } else if(op.phase==='check_start') {
          const index=op.checkIndex,check=task.checks[index];
          if(!check){const value=await inventory(task);await save(t=>{applyInventory(t,value);if(t.checks.some(c=>c.required)&&t.checks.every(c=>!c.required||c.state==='passed')&&t.checks.every(c=>c.revision===t.revision))t.verifiedRevision=t.revision;});done=true;}
          else if(!check.command)await save((_t,o)=>{o.checkIndex++;});
          else {await commands.start(task,`${op.id}-check-${index}`,'npm',['run',check.script]);await save((t,o)=>{t.checks[index].state='running';o.phase='check_wait';});}
        } else if(op.phase==='check_wait') {
          const r=checkCommandResult(task.checks[op.checkIndex],await commands.poll(task,`${op.id}-check-${op.checkIndex}`));
          await save((t,o)=>{Object.assign(t.checks[o.checkIndex],r);if(!['pending','running'].includes(r.state)){o.checkIndex++;o.phase='check_start';}});delay=3;
        } else if(op.phase==='preview_start') {
          if(task.preview?.process) {
            const current=await sandbox.retrieveCommand(workspace.name(task),task.preview.process);
            if(current.exitCode===null){await sandbox.stopCommand(workspace.name(task),task.preview.process);await save((t,o)=>{t.preview.status='stopping';o.phase='preview_stop_wait';});}
            else await phase('preview_launch');
          } else await phase('preview_launch');
        } else if(op.phase==='preview_stop_wait') {
          const current=await sandbox.retrieveCommand(workspace.name(task),task.preview.process);if(current.exitCode===null)delay=2;else await phase('preview_launch');
        } else if(op.phase==='preview_launch') {
          const token=randomBytes(32).toString('hex'),expiresAt=Date.now()+Math.min(config.timeoutMs,1800000);
          const p=await sandbox.startDevServer(workspace.name(task),{command:'node',args:['tools/development-preview.mjs'],accessToken:token,expiresAt,allowedFrameOrigin:config.adminOrigin});
          await save((t,o)=>{t.connection={...t.connection,previewToken:token};t.preview={status:'starting',url:`${p.url.replace(/\/$/,'')}/?studio_preview=${token}`,canEmbed:true,expiresAt,process:p,revision:t.revision};o.phase='preview_wait';});
        } else if(op.phase==='preview_wait') {
          const p=await sandbox.retrieveCommand(workspace.name(task),task.preview.process);
          if(p.exitCode!==null) {const r=await sandbox.retrieveCommand(workspace.name(task),{...task.preview.process,includeOutput:true});const log=redact(r.stderr||r.stdout||'Comprobá Java 21 y los emuladores de Firebase.',[task.connection?.previewToken]);fail(409,`La vista previa no pudo iniciar. ${safe(log).slice(-1800)}`,'preview_process_failed');}
          const health=await sandbox.devServerHealth(workspace.name(task),{port:config.previewPort});
          if(health.ready){await save(t=>{t.preview.status='ready';});done=true;}else delay=4;
        } else if(op.phase==='commit') {
          const value=await inventory(task);if(value.tree!==task.revision){await save(t=>applyInventory(t,value));fail(409,'El código cambió. Revisalo y volvé a guardar.');}
          const version=await git.save(task,parentSha=>workspace.exportChanges({...task,currentSha:parentSha}),op.input.message,op.id,{containsCommit:sha=>workspace.containsCommit(task,sha)});
          await save((t,o)=>{t.currentSha=version.sha;t.savedRevision=version.revision;if(!t.versions.some(v=>v.sha===version.sha))t.versions.push(version);o.savedSha=version.sha;o.phase='commit_sync';});
        } else if(op.phase==='commit_sync') {await workspace.synchronizeCommit(task,op.savedSha);done=true;}
        else if(op.phase==='deploy') {
          const d=await deploy.create(task,{sha:op.input.sha,target:op.action==='publish'?'production':'preview',confirm:op.input.confirm,operationId:op.id});
          await save((t,o)=>{if(!t.deployments.some(v=>v.id===d.id))t.deployments.push(d);o.deploymentId=d.id;o.phase='deploy_wait';t.state='deploying';});
        } else if(op.phase==='deploy_wait') {
          const d=await deploy.retrieve(op.deploymentId,op.input.sha);await save(t=>{t.deployments=t.deployments.map(v=>v.id===d.id?d:v);});
          if(d.state==='READY')done=true;else if(['ERROR','CANCELED'].includes(d.state))fail(502,'El despliegue no quedó listo. Revisá el estado informado por Vercel.');else delay=5;
        } else if(op.phase==='idle_pause') {
          const valueBefore=await inventory(task);
          if(valueBefore.tree!==task.savedRevision) {
            await save(t=>applyInventory(t,valueBefore));
            const version=await git.save(task,parentSha=>workspace.exportChanges({...task,currentSha:parentSha}),'Resguardo automático antes de suspender el entorno',op.id,{containsCommit:sha=>workspace.containsCommit(task,sha)});
            await save(t=>{t.currentSha=version.sha;t.savedRevision=version.revision;if(!t.versions.some(v=>v.sha===version.sha))t.versions.push(version);});
            await workspace.synchronizeCommit(task,version.sha);
          }
          if(task.preview?.process) {
            const current=await sandbox.retrieveCommand(workspace.name(task),task.preview.process);
            if(current.exitCode===null)await sandbox.stopCommand(workspace.name(task),task.preview.process);
          }
          await save((t,o)=>{if(t.preview?.process)t.preview.status='stopping';o.phase='idle_preview_stop_wait';});
        } else if(op.phase==='idle_preview_stop_wait') {
          const current=task.preview?.process?await sandbox.retrieveCommand(workspace.name(task),task.preview.process):null;
          if(current?.exitCode===null)delay=2;
          else {
            const value=await sandbox.pause(workspace.name(task));
            await save(t=>{t.sandbox={...t.sandbox,...value};t.executor=null;if(t.preview)t.preview={...t.preview,status:'stopped',reason:'El entorno se suspendió por inactividad. Iniciá otra vez la vista previa.'};});done=true;
          }
        } else fail(409,'La fase guardada no está disponible.');
        const result=await store.checkpoint(task.id,op.id,(t,o)=>{
          o.tick++;if(done){o.state=t.cancelRequested?'cancelled':'completed';t.operation=null;t.state=t.cancelRequested?'cancelled':t.pendingInput?'waiting':'completed';t.cancelRequested=false;t.lastActivityAt=stamp();}else o.state='queued';
          if(done&&o.state!=='cancelled'&&op.action==='checks'&&t.checks.some(c=>c.required&&c.state!=='passed')){t.state='error';t.error={code:'checks_failed',message:'Las verificaciones obligatorias no se aprobaron. Revisá los resultados y continuá con el agente para corregirlas.'};}
        },{leaseToken:token});
        if(done&&op.action!=='idle_pause')await queue.send({kind:'idle',taskId:task.id,activity:result.task.lastActivityAt},{delaySeconds:config.idleSeconds,key:`idle:${task.id}:${result.task.cursor}`});
        else if(done)return;
        else await enqueue(task.id,op.id,result.operation.tick,delay);
      } catch(error) {
        if(error.code==='lease_busy')throw error;
        const current=await store.getOperation(task.id,op.id);
        // A queue send after a committed checkpoint can fail. Let its original
        // delivery retry rather than overwriting a completed step with "failed".
        if(current?.lease?.token!==token)throw error;
        if(error.code==='EXPLICIT_APPROVAL_REQUIRED') {
          const result=await store.checkpoint(task.id,op.id,(t,o)=>{o.tick++;o.state='queued';t.state='waiting';t.pendingResponse=null;t.error={code:error.code,message:safe(error.message)};},{leaseToken:token});await enqueue(task.id,op.id,result.operation.tick,3);return;
        }
        if(['turn','cancel_wait','send_input','check_wait','install_wait','checkout_wait','executor_install_wait','preview_wait','preview_stop_wait','idle_preview_stop_wait'].includes(op.phase) && !['session_creation_uncertain','agent_turn_failed','preview_process_failed'].includes(error.code)) {
          const result=await store.checkpoint(task.id,op.id,(t,o)=>{o.tick++;o.state='queued';t.state=t.cancelRequested?'stopping':'reconnecting';t.error={code:'provider_reconnecting',message:'Estamos recuperando el estado del proveedor. El código sigue bloqueado para evitar ediciones simultáneas.'};},{leaseToken:token});
          await enqueue(task.id,op.id,result.operation.tick,10);return;
        }
        await store.checkpoint(task.id,op.id,(t,o)=>{o.state='failed';o.error={code:error.code||'provider_error',message:safe(error.message||'Falló la operación del proveedor.')};t.state='error';t.error=o.error;t.operation=null;if(t.preview?.status==='starting')t.preview={...t.preview,status:'error',reason:o.error.message};},{leaseToken:token});
      }
    },
    async idle({taskId,activity}) {
      const task=await store.load(taskId);
      if(task.operation || task.lastActivityAt!==activity || task.pendingInput || Date.now()-Date.parse(activity)<config.idleSeconds*1000)return;
      if(task.agent.sessionId){const session=await agents.retrieveSession(task.agent.sessionId);if(session.status==='in_progress')return;}
      // New instructions and pause compete for the SAME durable task mutex.
      const opId=randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
      let locked;try{locked=await store.begin(task.id,task.owner,{action:'idle_pause',operationId:opId,expectedRevision:task.revision});}catch(error){if(error.status===409)return;throw error;}
      await enqueue(task.id,opId,locked.operation.tick);
    },
  };
  return coordinator;
}
