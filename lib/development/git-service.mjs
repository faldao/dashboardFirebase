import { fail, filePath, SHA } from './model.mjs';
/** GitHub credentials remain here, never in the agent's checkout or process environment. */
export function createGitService(config,{fetchImpl=fetch}={}) {
  const root=`https://api.github.com/repos/${config.repository}`;
  async function request(route,method='GET',body) {
    const response=await fetchImpl(`${root}${route}`,{method,headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...(config.githubToken?{Authorization:`Bearer ${config.githubToken}`}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(25000),redirect:'error'});
    if(!response.ok) fail(response.status===404?404:502,`GitHub no pudo completar ${method} (${response.status}). Revisá los permisos del repositorio.`, 'github_error');
    return response.json();
  }
  async function ref(branch) { const data=await request(`/git/ref/heads/${encodeURIComponent(branch)}`); if(!SHA.test(data.object?.sha)) fail(502,'GitHub devolvió una revisión inválida.');return data.object.sha; }
  return {
    ref,
    async initialize(task) {
      const baseSha=await ref(config.baseBranch),commit=await request(`/git/commits/${baseSha}`);
      return {baseSha,baseTree:commit.tree.sha};
    },
    async save(task,files,message,operationId) {
      if(!config.githubToken) fail(503,'Sin configurar: DEVELOPMENT_GITHUB_TOKEN.');
      const parent=task.currentSha || task.baseSha;
      // Never absorb concurrent changes from the base or overwrite someone else's branch.
      const baseNow=await ref(task.baseBranch);
      const baseAdvanced=baseNow!==task.baseSha;
      let remote=null;try { remote=await ref(task.branch); } catch(error) { if(error.status!==404)throw error; }
      if(remote && remote!==parent) {
        const previous=await request(`/git/commits/${remote}`);
        if(previous.message.includes(`Development-Operation: ${operationId}`) && previous.tree.sha===task.revision) return {sha:remote,revision:task.revision,message:previous.message,createdAt:previous.committer.date};
        fail(409,'La rama de la tarea cambió fuera de Agent Studio. No se sobrescribió.','branch_changed');
      }
      const parentCommit=await request(`/git/commits/${parent}`);
      const tree=[];
      for(const file of files) {
        filePath(file.path);
        if(!['100644','100755'].includes(file.mode || '100644')) fail(400,'No se admiten enlaces simbólicos en las versiones.');
        if(file.deleted) tree.push({path:file.path,mode:file.mode||'100644',type:'blob',sha:null});
        else { const blob=await request('/git/blobs','POST',{content:Buffer.from(file.content).toString('base64'),encoding:'base64'});tree.push({path:file.path,mode:file.mode||'100644',type:'blob',sha:blob.sha}); }
      }
      const treeResult=await request('/git/trees','POST',{base_tree:parentCommit.tree.sha,tree});
      if(treeResult.sha!==task.revision) fail(409,'El árbol enviado a GitHub difiere del código verificado. No se publicó la referencia.','tree_mismatch');
      const fullMessage=`${String(message||'Desarrollo desde Agent Studio').slice(0,300)}\n\nDevelopment-Task: ${task.id}\nDevelopment-Operation: ${operationId}`;
      const commit=await request('/git/commits','POST',{message:fullMessage,tree:treeResult.sha,parents:[parent]});
      if(remote) await request(`/git/refs/heads/${encodeURIComponent(task.branch)}`,'PATCH',{sha:commit.sha,force:false});
      else { try {await request('/git/refs','POST',{ref:`refs/heads/${task.branch}`,sha:commit.sha});} catch(error) {if(await ref(task.branch)!==commit.sha)throw error;} }
      return {sha:commit.sha,revision:treeResult.sha,message:fullMessage,createdAt:commit.committer.date,baseAdvanced};
    },
    async diff(sha,baseSha) { if(!SHA.test(sha)||!SHA.test(baseSha)) fail(400,'Commit inválido.');return request(`/compare/${baseSha}...${sha}`); },
    async assertBaseContained(task,sha) {const current=await ref(task.baseBranch);if(current===task.baseSha)return;const comparison=await request(`/compare/${current}...${sha}`);if(!['ahead','identical'].includes(comparison.status))fail(409,'La rama base recibió cambios que esta versión todavía no integra. Pedile al agente que los integre y volvé a verificar.','base_changed');},
    async repository() { const repo=await request('');return {id:repo.id,private:repo.private,defaultBranch:repo.default_branch,permissions:repo.permissions}; },
  };
}
