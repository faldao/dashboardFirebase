import { assertDeployable, fail } from './model.mjs';
export function createDeployService(config,{fetchImpl=fetch,git}={}) {
  async function request(route,method='GET',body) {
    if(!config.deployToken || !config.projectId || !config.teamId) fail(503,'Sin configurar: credenciales y proyecto de despliegue de Vercel.');
    const response=await fetchImpl(`https://api.vercel.com${route}${route.includes('?')?'&':'?'}teamId=${encodeURIComponent(config.teamId)}`,{method,headers:{Authorization:`Bearer ${config.deployToken}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(25000),redirect:'error'});
    if(!response.ok) fail(502,`Vercel rechazó la operación de despliegue (${response.status}).`,'vercel_deployment_error');return response.json();
  }
  const sourceSha=d=>d.gitSource?.sha||d.meta?.githubCommitSha||d.meta?.gitCommitSha;
  const dto=d=>({id:d.id||d.uid,sha:sourceSha(d)||d.meta?.studioSha,sourceVerified:Boolean(sourceSha(d)&&sourceSha(d)===d.meta?.studioSha),target:d.target==='production'?'production':'preview',state:d.readyState||d.state,url:d.url?`https://${d.url.replace(/^https:\/\//,'')}`:null,createdAt:d.createdAt});
  return {
    async create(task,{sha,target,operationId,confirm}) {
      assertDeployable(task,sha);
      if(target==='production' && confirm!==true) fail(400,'Publicar requiere la acción explícita del operador.');
      // Recovery after a response was lost: find this exact operation before creating again.
      const listed=await request(`/v6/deployments?projectId=${encodeURIComponent(config.projectId)}&limit=100&meta-studioOperation=${encodeURIComponent(operationId)}`);
      const previous=(listed.deployments||[]).find(d=>d.meta?.studioOperation===operationId);
      if(previous) { if(previous.meta?.studioSha!==sha || previous.meta?.studioTask!==task.id || (previous.target==='production'?'production':'preview')!==target) fail(409,'La operación ya pertenece a otra tarea, destino o commit.');return dto(previous); }
      if(target==='production')await git.assertBaseContained(task,sha);
      const repository=await git.repository();
      const project=await request(`/v9/projects/${encodeURIComponent(config.projectId)}`);
      if(project.id!==config.projectId || !project.name)fail(409,'Vercel no confirmó el proyecto configurado.');
      if(project.link?.repoId && String(project.link.repoId)!==String(repository.id))fail(409,'El proyecto de Vercel está vinculado a otro repositorio.');
      const body={name:project.name,project:config.projectId,gitSource:{type:'github',repoId:String(repository.id),ref:task.branch,sha},meta:{studioOperation:operationId,studioTask:task.id,studioSha:sha},...(target==='production'?{target:'production'}:{})};
      return dto(await request('/v13/deployments','POST',body));
    },
    async retrieve(id,sha) { if(!/^dpl_[\w]+$/.test(id||'')) fail(400,'Despliegue inválido.');const d=await request(`/v13/deployments/${id}`),actual=sourceSha(d); if(d.meta?.studioSha!==sha || actual&&actual!==sha || (d.readyState==='READY'&&!actual)) fail(409,'Vercel no confirmó el mismo SHA fuente para este despliegue.');return dto(d); },
  };
}
