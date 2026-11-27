import { fail, filePath, hash, SHA } from './model.mjs';
// Fixed broker programs. No browser-supplied shell commands or interpolation.
const INVENTORY=String.raw`const {execFileSync:g}=await import('node:child_process');const run=a=>g('git',['-c','core.hooksPath=/dev/null',...a],{encoding:'utf8',maxBuffer:16000000,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'}});const status=run(['status','--porcelain=v1','-z']).split('\0').filter(Boolean);const paths=[];for(let i=0;i<status.length;i++){const s=status[i];if(/^[RC]|^.[RC]/.test(s)){throw Error('Resolve renames as delete/add before saving')}paths.push(s.slice(3))}for(const p of paths){if(p.split('/').some(x=>['..','.git','.vercel','.ssh','.aws','node_modules'].includes(x))||/(^|\/)\.env(\.|$)/.test(p)&&!p.endsWith('.env.example'))throw Error('Reserved file in checkout')}if(paths.length)run(['add','-A','--',...paths]);const tree=run(['write-tree']).trim();const files=run(['diff','--cached','--name-status','--no-renames',process.argv[1],'--']).trim().split('\n').filter(Boolean).map(l=>({status:l[0],path:l.slice(2)}));const diff=run(['diff','--cached','--no-ext-diff','--no-textconv','--no-renames',process.argv[2],'--']);console.log(JSON.stringify({tree,files,diff:diff.slice(0,100000),truncated:diff.length>100000}));`;
const FILES=String.raw`const{execFileSync:g}=await import('node:child_process');console.log(JSON.stringify([...new Set(g('git',['ls-files','-z','--cached','--others','--exclude-standard'],{encoding:'utf8',maxBuffer:2000000}).split('\0').filter(Boolean))].sort()));`;
const EXPORT=String.raw`const fs=await import('node:fs/promises'),path=await import('node:path'),{execFileSync:g}=await import('node:child_process');const root=await fs.realpath('.');const p=process.argv[1];const real=await fs.realpath(p);if(!real.startsWith(root+'/'))throw Error('Unsafe path');const s=await fs.stat(p);if(!s.isFile()||s.size>4000000)throw Error('File too large');const data=await fs.readFile(p);const mode=g('git',['ls-files','--stage','--',p],{encoding:'utf8'}).slice(0,6);console.log(JSON.stringify({content:data.toString('base64'),mode}));`;
const CONTAINS=String.raw`const{spawnSync:g}=await import('node:child_process');const sha=process.argv[1];if(!/^[a-f\d]{40}$/.test(sha))throw Error('Invalid commit');const r=g('git',['-c','core.hooksPath=/dev/null','merge-base','--is-ancestor',sha,'HEAD'],{encoding:'utf8',env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null'}});if(r.error||![0,1,128].includes(r.status))throw Error('Git graph unavailable');console.log(JSON.stringify({contains:r.status===0}));`;
export function createWorkspaceService(sandbox,config) {
  const name=task=>task.sandbox?.name || `studio-${task.id}`;
  async function node(task,program,args=[]) {
    const r=await sandbox.runCommand(name(task),{command:'node',args:['--input-type=module','-e',program,...args],timeoutMs:30000});
    if(r.exitCode!==0) fail(409,'No se pudo inspeccionar el checkout. Revisá archivos reservados, enlaces simbólicos o conflictos Git.','workspace_error');
    try{return JSON.parse(r.stdout);}catch{fail(502,'La respuesta del checkout está incompleta.');}
  }
  return {
    name,
    async inventory(task) { const result=await node(task,INVENTORY,[task.currentSha||task.baseSha,task.baseSha]);if(!SHA.test(result.tree)) fail(502,'El checkout no devolvió un árbol Git válido.');for(const f of result.files) filePath(f.path);return result; },
    async files(task) { const files=await node(task,FILES);return files.filter(p=>{try{filePath(p);return true;}catch{return false;}}).map(p=>({path:p,type:'file'})); },
    async containsCommit(task,sha) {if(!SHA.test(sha || ''))fail(400,'Commit inválido.');const result=await node(task,CONTAINS,[sha]);if(typeof result.contains!=='boolean')fail(502,'El checkout no devolvió una comprobación Git válida.');return result.contains;},
    async read(task,p) {filePath(p);const r=await sandbox.readFile(name(task),p);return {...r,revision:hash(r.content)};},
    async write(task,input) { filePath(input.path);if(typeof input.content!=='string'||Buffer.byteLength(input.content)>1000000)fail(413,'El editor admite archivos de hasta 1 MB.'); const previous=await this.read(task,input.path);if(previous.content===input.content)return previous;if(input.expectedFileRevision!==previous.revision)fail(409,'El archivo cambió. Volvé a abrirlo antes de guardar.');await sandbox.writeFiles(name(task),[{path:input.path,content:input.content}]);return this.read(task,input.path); },
    async exportChanges(task) {
      const {files}=await this.inventory(task), result=[];let bytes=0;
      for(const file of files) {
        filePath(file.path);if(file.status==='D'){result.push({path:file.path,deleted:true});continue;}
        const data=await sandbox.readFile(name(task),file.path,{encoding:'base64'}),content=Buffer.from(data.content,'base64');bytes+=content.length;
        const modeResult=await node(task,String.raw`const{execFileSync:g}=await import('node:child_process');console.log(JSON.stringify({mode:g('git',['ls-files','--stage','--',process.argv[1]],{encoding:'utf8'}).slice(0,6)}))`,[file.path]);
        if(bytes>12000000)fail(413,'Esta versión supera los 12 MB de cambios admitidos.');
        if([config.apiKey,config.executorApiKey,config.githubToken,config.deployToken,config.sandboxToken].filter(Boolean).some(s=>content.includes(Buffer.from(s))))fail(403,'Un archivo contiene una credencial privada. Quitala antes de guardar.');
        result.push({path:file.path,content,mode:modeResult.mode});
      }
      return result;
    },
    async synchronizeCommit(task,sha) {
      if(!SHA.test(sha))fail(400,'Commit inválido.');
      const program=String.raw`const{execFileSync:g}=await import('node:child_process');const opts={stdio:'pipe',env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}};const run=a=>g('git',['-c','core.hooksPath=/dev/null',...a],opts);run(['fetch','--no-tags','https://github.com/'+process.argv[1]+'.git',process.argv[2]]);run(['reset','--soft',process.argv[2]]);console.log('{}');`;
      return node(task,program,[config.repository,sha]);
    },
    async scripts(task) {const pkg=JSON.parse((await sandbox.readFile(name(task),'package.json')).content);return pkg.scripts||{};},
  };
}
