import {AsyncLocalStorage} from 'node:async_hooks';
const contexts=new AsyncLocalStorage();
const object=value=>Boolean(value&&typeof value==='object'&&!Array.isArray(value));
const immutable=()=>{throw Error('La versión del agente es inmutable.');};
const queryDenied=()=>{throw Error('La consulta de prompts debe usar sus identificadores dentro del agente.');};
export function withAgentPromptContext(context,work){
  if(!object(context)||!Array.isArray(context.prompts)||typeof work!=='function')throw Error('Contexto de agente inválido.');
  const catalog=new Map();for(const prompt of context.prompts){if(!object(prompt)||typeof prompt.id!=='string'||catalog.has(prompt.id))throw Error('Catálogo de prompts inválido.');catalog.set(prompt.id,structuredClone(prompt));}
  return contexts.run({catalog,agentId:context.agentId,snapshotId:context.snapshotId},work);
}
/** Public SDK paths share one request-local catalog. Missing frozen prompts
 * never fall back to the original collection; scoped writes are rejected. */
export function createAgentScopedFirestore(database){
  const refs=new WeakMap(),cache=new WeakMap();let scopedDatabase;
  const raw=value=>refs.get(value)?.raw||value;
  const path=value=>refs.get(value)?.path||value?.path||'';
  const promptPath=value=>/^configuracion_prompts_IA(?:\/|$)/u.test(path(value));
  const blocked=value=>Boolean(contexts.getStore()&&promptPath(value));
  function snapshot(reference){
    const id=path(reference).split('/')[1],value=contexts.getStore().catalog.get(id),ref=wrapRef(raw(reference));
    return{exists:Boolean(value),id,ref,data:()=>value?structuredClone(value):undefined,get:field=>String(field).split('.').reduce((current,name)=>current?.[name],value?structuredClone(value):undefined)};
  }
  function wrapRef(reference,inheritedPath='',query=false){
    if(!reference||typeof reference!=='object')return reference;if(cache.has(reference))return cache.get(reference);
    const proxy=new Proxy(reference,{get(target,name){
      if(name==='firestore')return scopedDatabase;
      if(name==='parent')return wrapRef(target.parent);
      if(name==='doc'||name==='collection')return(...args)=>wrapRef(target[name](...args));
      if(name==='withConverter')return(...args)=>wrapRef(target.withConverter(...args),path(proxy),refs.get(proxy)?.query);
      if(name==='get')return async(...args)=>{
        if(!blocked(proxy))return target.get(...args);
        if(refs.get(proxy)?.query)return queryDenied();
        if(path(proxy).split('/').length===2)return snapshot(proxy);
        if(path(proxy)==='configuracion_prompts_IA'){const docs=[...contexts.getStore().catalog.keys()].map(id=>snapshot(database.doc('configuracion_prompts_IA/'+id)));return{docs,size:docs.length,empty:docs.length===0};}
        return queryDenied();
      };
      if(['set','create','update','delete','add'].includes(name))return(...args)=>blocked(proxy)?immutable():target[name](...args);
      if(['where','orderBy','limit','limitToLast','select','offset','startAt','startAfter','endAt','endBefore','count','aggregate','stream','onSnapshot','getPartitions','listCollections'].includes(name))return(...args)=>{if(blocked(proxy))return queryDenied();return wrapRef(target[name](...args),path(proxy),true);};
      if(name==='listDocuments')return async(...args)=>blocked(proxy)?[...contexts.getStore().catalog.keys()].map(id=>wrapRef(database.doc('configuracion_prompts_IA/'+id))):(await target.listDocuments(...args)).map(value=>wrapRef(value));
      const value=target[name];return typeof value==='function'?value.bind(target):value;
    }});
    refs.set(proxy,{raw:reference,path:reference.path||inheritedPath,query});cache.set(reference,proxy);return proxy;
  }
  async function getAll(target,references){
    if(!contexts.getStore()||references.every(reference=>!blocked(reference)))return target.getAll(...references.map(raw));
    const options=references.at(-1)&&typeof references.at(-1)==='object'&&!('path'in references.at(-1))&&!refs.has(references.at(-1))?references.pop():undefined;
    return Promise.all(references.map(async reference=>blocked(reference)?snapshot(reference):(await target.getAll(raw(reference),...(options?[options]:[])))[0]));
  }
  function writer(target){
    let proxy;proxy=new Proxy(target,{get(current,name){
      if(['set','create','update','delete'].includes(name))return(reference,...args)=>{if(blocked(reference))return immutable();const result=current[name](raw(reference),...args);return result===current?proxy:result;};
      if(name==='get')return(reference,...args)=>blocked(reference)?Promise.resolve(snapshot(reference)):current.get(raw(reference),...args);
      if(name==='getAll')return(...references)=>getAll(current,references);
      const value=current[name];return typeof value==='function'?value.bind(current):value;
    }});return proxy;
  }
  scopedDatabase=new Proxy(database,{get(target,name){
    if(name==='doc'||name==='collection')return(...args)=>wrapRef(target[name](...args));
    if(name==='collectionGroup')return collection=>{if(contexts.getStore()&&collection==='configuracion_prompts_IA')return queryDenied();return wrapRef(target.collectionGroup(collection),collection==='configuracion_prompts_IA'?'configuracion_prompts_IA':'',true);};
    if(name==='getAll')return(...references)=>getAll(target,references);
    if(name==='runTransaction')return(work,...args)=>target.runTransaction(transaction=>work(writer(transaction)),...args);
    if(name==='batch'||name==='bulkWriter')return(...args)=>writer(target[name](...args));
    if(name==='recursiveDelete')return(reference,...args)=>blocked(reference)?immutable():target.recursiveDelete(raw(reference),...args);
    if(name==='listCollections')return async(...args)=>(await target.listCollections(...args)).map(value=>wrapRef(value));
    const value=target[name];return typeof value==='function'?value.bind(target):value;
  }});return scopedDatabase;
}
