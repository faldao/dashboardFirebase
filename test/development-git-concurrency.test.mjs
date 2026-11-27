import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createGitService } from '../lib/development/git-service.mjs';
import { createWorkspaceService } from '../lib/development/workspace.mjs';

const BASE='a'.repeat(40), OWN='b'.repeat(40), REMOTE='c'.repeat(40), NEW_BASE='d'.repeat(40), TREE='e'.repeat(40), SAVED='f'.repeat(40);
const config={repository:'fixture/concurrency',baseBranch:'main',githubToken:'fixture-server-only-token'};
const task=()=>({id:'task-concurrency',branch:'codex/concurrency',baseBranch:'main',baseSha:BASE,currentSha:OWN,revision:TREE,sandbox:{name:'fixture-sandbox'}});
function github({remote=REMOTE,base=BASE,recovered=false,refStatus=200}={}) {
  const requests=[],graph=new Map([[BASE,[]],[OWN,[BASE]],[REMOTE,[OWN]],[NEW_BASE,[BASE]]]);
  function contains(commit,ancestor,seen=new Set()) {if(commit===ancestor)return true;if(seen.has(commit))return false;seen.add(commit);return(graph.get(commit)||[]).some(parent=>contains(parent,ancestor,seen));}
  const fetchImpl=async(raw,options)=>{
    const route=new URL(raw).pathname.slice('/repos/fixture/concurrency'.length),body=options.body?JSON.parse(options.body):null;
    requests.push({route,method:options.method,body});
    if(route==='/git/ref/heads/main')return Response.json({object:{sha:base}});
    if(route.startsWith('/git/ref/heads/'))return remote?Response.json({object:{sha:remote}}):Response.json({},{status:404});
    if(route.startsWith('/git/commits/')&&options.method==='GET')return Response.json({tree:{sha:route.endsWith(REMOTE)?'1'.repeat(40):'2'.repeat(40)},message:recovered?'Development-Operation: operation-fixture':'Otro commit',committer:{date:'2026-11-27T00:00:00Z'}});
    if(route==='/git/blobs')return Response.json({sha:'3'.repeat(40)});
    if(route==='/git/trees')return Response.json({sha:TREE});
    if(route==='/git/commits'&&options.method==='POST'){graph.set(SAVED,body.parents);return Response.json({sha:SAVED,committer:{date:'2026-11-27T01:00:00Z'}});}
    if(route.startsWith('/git/refs'))return Response.json({object:{sha:SAVED}},{status:refStatus});
    if(route.startsWith('/compare/')){
      const[ancestor,commit]=route.slice('/compare/'.length).split('...');
      return Response.json({status:commit===ancestor?'identical':contains(commit,ancestor)?'ahead':'diverged'});
    }
    throw Error(`Unexpected fixture request ${options.method} ${route}`);
  };
  return{requests,graph,contains,git:createGitService(config,{fetchImpl})};
}
const mutations=fixture=>fixture.requests.filter(request=>request.method!=='GET');

test('remote no integrado rechaza409 antes de exportar o crear blobs/trees/commits/refs',async()=>{
  const app=github();let exports=0;const checked=[];
  await assert.rejects(app.git.save(task(),async()=>{exports++;return[];},'Guardar','operation-fixture',{containsCommit:async sha=>{checked.push(sha);return false;}}),{status:409,code:'branch_changed'});
  assert.deepEqual(checked,[REMOTE]);assert.equal(exports,0);assert.deepEqual(mutations(app),[]);
});

test('remote integrado usa su árbol/base de archivos y preserva ambos padres sin forzar referencia',async()=>{
  const app=github(),exportedAgainst=[];
  const version=await app.git.save(task(),async parent=>{exportedAgainst.push(parent);return[{path:'src/view.js',content:Buffer.from('nuevo')},{path:'removed.js',deleted:true}];},'Guardar','operation-fixture',{containsCommit:async sha=>sha===REMOTE});
  assert.equal(version.sha,SAVED);assert.deepEqual(exportedAgainst,[REMOTE]);
  const tree=app.requests.find(request=>request.route==='/git/trees').body;
  assert.equal(tree.base_tree,'1'.repeat(40));assert.equal(tree.tree.find(file=>file.path==='removed.js').sha,null);
  assert.deepEqual(app.requests.find(request=>request.route==='/git/commits'&&request.method==='POST').body.parents,[OWN,REMOTE]);
  assert.deepEqual(app.requests.find(request=>request.method==='PATCH').body,{sha:SAVED,force:false});
});

test('base nueva realmente integrada queda como padre y assertBaseContained permite publicar ese grafo',async()=>{
  const app=github({base:NEW_BASE}),checked=[];
  const version=await app.git.save(task(),[], 'Guardar merge','operation-fixture',{containsCommit:async sha=>{checked.push(sha);return[REMOTE,NEW_BASE].includes(sha);}});
  assert.deepEqual(checked,[REMOTE,NEW_BASE]);
  assert.deepEqual(app.graph.get(SAVED),[OWN,REMOTE,NEW_BASE]);assert.equal(version.baseAdvanced,true);
  await app.git.assertBaseContained(task(),version.sha);
});

test('base nueva no integrada permite resguardo pero no inventa padre ni habilita publicación',async()=>{
  const app=github({base:NEW_BASE,remote:OWN});
  const version=await app.git.save(task(),[], 'Resguardar','operation-fixture',{containsCommit:async()=>false});
  assert.deepEqual(app.graph.get(SAVED),[OWN]);assert.equal(version.baseAdvanced,true);
  await assert.rejects(app.git.assertBaseContained(task(),version.sha),{status:409,code:'base_changed'});
});

test('padres coincidentes se deduplican sin perder base integrada',async()=>{
  const app=github({base:REMOTE});
  await app.git.save(task(),[],'Guardar','operation-fixture',{containsCommit:async()=>true});
  assert.deepEqual(app.graph.get(SAVED),[OWN,REMOTE]);
});

test('own-op recovery exactTree ocurre antes de callback/attestation aun con remote diferente',async()=>{
  const app=github({recovered:true});
  // Match the recorded tree, then ensure neither the VM nor any mutation runs.
  const current={...task(),revision:'1'.repeat(40)};
  const version=await app.git.save(current,async()=>{throw Error('Checkout must not be exported');},'Guardar','operation-fixture',{containsCommit:async()=>{throw Error('VM may already be suspended');}});
  assert.equal(version.sha,REMOTE);assert.equal(version.revision,current.revision);assert.deepEqual(mutations(app),[]);
});

test('marcador propio con árbol distinto no recupera ni evita la comprobación de concurrencia',async()=>{
  const app=github({recovered:true});
  await assert.rejects(app.git.save(task(),[],'Guardar','operation-fixture',{containsCommit:async()=>false}),{status:409,code:'branch_changed'});
  assert.deepEqual(mutations(app),[]);
});

for(const status of[409,422])test(`carrera PATCH refs HTTP${status} mantiene force:false y responde409 branch_changed`,async()=>{
  const app=github({refStatus:status});
  await assert.rejects(app.git.save(task(),[],'Guardar','operation-fixture',{containsCommit:async()=>true}),{status:409,code:'branch_changed'});
  assert.equal(app.requests.find(request=>request.method==='PATCH').body.force,false);
});

test('workspace attesta ancestros Git reales, rechaza SHA inválido antes del broker y no acepta replace objects',async t=>{
  const tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'studio-git-contains-'));
  t.after(async()=>{
    const resolved=await fs.realpath(tempRoot),parent=await fs.realpath(os.tmpdir());
    const relative=path.relative(parent,resolved);assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));
    await fs.rm(resolved,{recursive:true,force:true});
  });
  const env={...process.env,GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.test',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.test',GIT_TERMINAL_PROMPT:'0'};
  const git=(args,input)=>execFileSync('git',args,{cwd:tempRoot,encoding:'utf8',env,input}).trim();
  git(['init','--quiet']);const tree=git(['mktree'],'');
  const base=git(['commit-tree',tree], 'base\n'),child=git(['commit-tree',tree,'-p',base],'child\n'),unmerged=git(['commit-tree',tree], 'unmerged\n');
  git(['update-ref','HEAD',child]);const commands=[];
  const workspace=createWorkspaceService({runCommand:async(_name,input)=>{
    commands.push(input);try{return{exitCode:0,stdout:execFileSync(input.command,input.args,{cwd:tempRoot,encoding:'utf8',env})};}catch(error){return{exitCode:error.status||1,stdout:error.stdout||''};}
  }},config);
  await assert.rejects(workspace.containsCommit(task(),'HEAD; rm -rf /'),{status:400});assert.equal(commands.length,0);
  assert.equal(await workspace.containsCommit(task(),base),true);assert.equal(await workspace.containsCommit(task(),unmerged),false);
  assert.equal(await workspace.containsCommit(task(),'9'.repeat(40)),false);
  git(['replace',unmerged,base]);assert.equal(await workspace.containsCommit(task(),unmerged),false);
  const merged=git(['commit-tree',tree,'-p',child,'-p',unmerged],'merge\n');git(['update-ref','HEAD',merged]);
  assert.equal(await workspace.containsCommit(task(),unmerged),true);
  assert.ok(commands.every(command=>command.command==='node'&&command.args.at(-1).match(/^[a-f\d]{40}$/u)));
  assert.ok(commands.every(command=>!JSON.stringify(command).includes(config.githubToken)));
});
