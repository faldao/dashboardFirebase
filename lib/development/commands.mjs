import { fail, redact } from './model.mjs';

export function checkCommandResult(check, result) {
  if (check?.id !== 'workspace' || check.script !== 'test:workspace' || check.required !== false || result?.state !== 'failed' || result.exitCode !== 2) return result;
  // npm may add non-JSON lifecycle diagnostics after the runner summary. The
  // last JSON record must still be the exact workspace not-configured contract.
  let summary;
  for (const line of String(result.log ?? '').split(/\r?\n/u).reverse()) {
    if (!line.trim()) continue;
    try { const value = JSON.parse(line); if (value && typeof value === 'object') { summary = value; break; } } catch {}
  }
  if (summary?.type !== 'test_suites' || summary.suite !== 'workspace' || summary.status !== 'not_configured' || summary.exitCode !== 2) return result;
  if (Object.hasOwn(summary, 'suites') && (!Array.isArray(summary.suites) || summary.suites.length !== 1 || summary.suites[0]?.suite !== 'workspace' || summary.suites[0]?.status !== 'not_configured' || summary.suites[0]?.exitCode !== 2)) return result;
  return { ...result, state: 'not_configured', label: 'No configurada', reason: 'workspace_dependencies_missing' };
}

// Durable command receipts live in .git (excluded from saved/deployed source).
// A retry may launch a second tiny observer, but never a second package command.
const START=String.raw`const fs=await import('node:fs'),{spawn}=await import('node:child_process');const[id,cmd,json]=process.argv.slice(1);if(!/^[\w-]+$/.test(id))throw Error('id');fs.mkdirSync('.git/studio-jobs',{recursive:true});const prefix='.git/studio-jobs/'+id;let fd;try{fd=fs.openSync(prefix+'.lock','wx')}catch(e){if(e.code==='EEXIST')process.exit(0);throw e}const receipt=data=>{const tmp=prefix+'.tmp-'+process.pid;fs.writeFileSync(tmp,JSON.stringify(data));fs.renameSync(tmp,prefix+'.json')};const boot=fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();fs.writeFileSync(fd,JSON.stringify({state:'running',pid:process.pid,boot}));fs.closeSync(fd);receipt({state:'running',pid:process.pid,boot});if(fs.existsSync(prefix+'.cancel')){receipt({state:'failed',exitCode:130,boot});process.exit(0)}const log=fs.openSync(prefix+'.log','a');const child=spawn(cmd,JSON.parse(json),{detached:true,stdio:['ignore',log,log],env:{...process.env,CI:'1'}});receipt({state:'running',pid:process.pid,childPid:child.pid,boot});process.on('SIGTERM',()=>{try{if(child.pid)process.kill(-child.pid,'SIGTERM')}catch{} });let finished=false;const done=(code,error)=>{if(finished)return;finished=true;receipt({state:code===0?'passed':'failed',exitCode:code,pid:process.pid,boot,error});fs.closeSync(log)};if(fs.existsSync(prefix+'.cancel')){try{if(child.pid)process.kill(-child.pid,'SIGTERM')}catch{}}child.on('error',()=>done(127,'No se pudo ejecutar el comando'));child.on('close',code=>done(code));`;
const POLL=String.raw`const fs=await import('node:fs');const prefix='.git/studio-jobs/'+process.argv[1];let result;try{result=JSON.parse(fs.readFileSync(prefix+'.json','utf8'));if(result.state==='running'){const receipt=data=>{const tmp=prefix+'.tmp-'+process.pid;fs.writeFileSync(tmp,JSON.stringify(data));fs.renameSync(tmp,prefix+'.json')};const boot=fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();try{if(result.boot!==boot)throw Error();process.kill(result.pid,0)}catch{if(result.boot===boot&&result.childPid){try{process.kill(-result.childPid,'SIGKILL')}catch(e){if(e.code!=='ESRCH')throw e}}result={...result,state:'failed',exitCode:137,error:'El entorno se reinició durante el comando'}}}if(fs.existsSync(prefix+'.log')){const fd=fs.openSync(prefix+'.log','r'),size=fs.fstatSync(fd).size,buf=Buffer.alloc(Math.min(size,48000));fs.readSync(fd,buf,0,buf.length,Math.max(0,size-buf.length));fs.closeSync(fd);result.log=buf.toString();result.truncated=size>48000}}catch(e){if(e.code==='ENOENT'||e.name==='SyntaxError')result={state:'pending'};else throw e}console.log(JSON.stringify(result));`;
export function createCommandService(sandbox,workspace,config) {
  const secrets=[config.apiKey,config.executorApiKey,config.githubToken,config.deployToken,config.sandboxToken];
  return {
    async start(task,id,command,args) {
      if(!/^[\w-]{1,160}$/.test(id)||!['npm','node','pnpm','yarn','bun'].includes(command)||!Array.isArray(args))fail(400,'Comando inválido.');
      const process=await sandbox.runCommand(workspace.name(task),{command:'node',args:['--input-type=module','-e',START,id,command,JSON.stringify(args)],detached:true,timeoutMs:config.timeoutMs});
      return {id,process,command:[command,...args].join(' ')};
    },
    async poll(task,id) { const r=await sandbox.runCommand(workspace.name(task),{command:'node',args:['--input-type=module','-e',POLL,id],timeoutMs:10000}); if(r.exitCode!==0)fail(502,'No se pudo recuperar el resultado del comando.');const data=JSON.parse(r.stdout);return {...data,log:redact(data.log,secrets)}; },
    async cancel(task,id) {
      if(!/^[\w-]{1,160}$/.test(id))fail(400,'Comando inválido.');
      const program=String.raw`const fs=await import('node:fs');fs.mkdirSync('.git/studio-jobs',{recursive:true});const prefix='.git/studio-jobs/'+process.argv[1];fs.writeFileSync(prefix+'.cancel','cancel');const p=prefix+'.json';if(fs.existsSync(p)){const r=JSON.parse(fs.readFileSync(p,'utf8'));if(r.state==='running'&&r.boot===fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()){try{if(r.childPid)process.kill(-r.childPid,'SIGTERM')}catch(e){if(e.code!=='ESRCH')throw e}}}console.log('{}')`;
      const result=await sandbox.runCommand(workspace.name(task),{command:'node',args:['--input-type=module','-e',program,id],timeoutMs:10000});
      if(result.exitCode!==0)fail(502,'No se pudo confirmar la señal de cancelación del comando.','command_cancellation_uncertain');
    },
  };
}



