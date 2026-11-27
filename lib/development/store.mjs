import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { DevelopmentError, fail, hash, identifier } from './model.mjs';
export const DEVELOPMENT_COLLECTIONS = ['studio_development_tasks', 'studio_development_operations', 'studio_development_events', 'studio_development_webhooks'];
const PART = 90000;
function seal(value, key, aad) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(Buffer.from(aad)); return { iv: iv.toString('base64'), tag: null, data: Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]).toString('base64'), ...{ tag: cipher.getAuthTag().toString('base64') } }; }
function unseal(box, key, aad) { const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv,'base64')); cipher.setAAD(Buffer.from(aad)); cipher.setAuthTag(Buffer.from(box.tag,'base64')); return JSON.parse(Buffer.concat([cipher.update(Buffer.from(box.data,'base64')), cipher.final()]).toString()); }
/** Firestore is the durable authority. SDK clients may be cached, jobs never are. */
export function createDevelopmentStore(database, key, { now = Date.now } = {}) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Invalid development encryption key');
  const [tasks, operations, events, webhooks] = DEVELOPMENT_COLLECTIONS.map(c => database.collection(c));
  const stamp = () => new Date(now()).toISOString();
  const taskRef = id => tasks.doc(identifier(id));
  async function readTask(tx, ref, owner) {
    const doc = await tx.get(ref), meta = doc.data();
    if (!doc.exists || owner !== undefined && meta.owner !== owner) fail(404, 'No se encontró esta tarea para tu cuenta.');
    const parts = await Promise.all(Array.from({length: meta.parts}, (_,i) => tx.get(ref.collection('parts').doc(`${meta.generation}-${i}`))));
    try { return { task: unseal({ ...meta.box, data: parts.map(p => p.data().data).join('') },key,ref.id), meta }; }
    catch { fail(503, 'No se pudo recuperar la copia privada de esta tarea.'); }
  }
  function writeTask(tx, ref, task, old) {
    task.updatedAt = stamp(); task.lastActivityAt ||= task.updatedAt;
    const box = seal(task,key,ref.id), data = box.data; delete box.data;
    if (data.length > 8000000) fail(413, 'La tarea superó el límite de almacenamiento; guardá su versión antes de continuar.');
    const generation = (old?.generation || 0) + 1, count = Math.ceil(data.length / PART);
    tx.set(ref,{owner:task.owner,title:task.title,state:task.state,updatedAt:task.updatedAt,sessionId:task.agent?.sessionId||null,generation,parts:count,box});
    for(let i=0;i<count;i++) tx.set(ref.collection('parts').doc(`${generation}-${i}`),{data:data.slice(i*PART,(i+1)*PART)});
    for(let i=0;i<(old?.parts || 0);i++) tx.delete(ref.collection('parts').doc(`${old.generation}-${i}`));
  }
  function emit(tx, task, type, data) {
    const sequence = task.cursor = (task.cursor || 0)+1;
    const id = `${task.id}-${String(sequence).padStart(12,'0')}`;
    tx.create(events.doc(id),{taskId:task.id,owner:task.owner,sequence,box:seal({id,type,sequence,createdAt:stamp(),...data},key,id)});
  }
  const store = {
    async create(owner,input,config) {
      identifier(input.operationId); const id = hash(`${owner}:${input.operationId}`).slice(0,32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5'), ref = taskRef(id);
      return database.runTransaction(async tx => {
        const creationDigest=hash(JSON.stringify([input.title||'',input.instruction||'',config.repository,config.baseBranch]));
        const existing = await tx.get(ref); if (existing.exists) {const current=(await readTask(tx,ref,owner)).task;if(current.creationDigest!==creationDigest)fail(409,'Este identificador ya corresponde a otra creación de tarea.');return current;}
        const task = {id,owner,creationDigest,project:config.projectId,repository:config.repository,branch:`codex/desarrollo-${id}`,baseBranch:config.baseBranch,baseSha:null,currentSha:null,revision:null,verifiedRevision:null,title:String(input.title || input.instruction || 'Nueva tarea').trim().slice(0,150),state:'waiting',messages:[],checks:[],versions:[],deployments:[],agent:{status:'unconfigured'},sandbox:{status:'unconfigured'},createdAt:stamp(),updatedAt:stamp(),lastActivityAt:stamp(),cursor:0};
        emit(tx,task,'task.created',{}); writeTask(tx,ref,task); return task;
      });
    },
    async load(id,owner) { return database.runTransaction(async tx => (await readTask(tx,taskRef(id),owner)).task); },
    async list(owner) { const result = await tasks.where('owner','==',owner).limit(101).get(); if (result.docs.length>100) fail(413,'La vista admite hasta 100 tareas.'); return result.docs.map(d => ({id:d.id,...d.data(),box:undefined,generation:undefined,parts:undefined,owner:undefined})).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)); },
    async update(id,owner,fn,event='task.updated') { return database.runTransaction(async tx => { const ref=taskRef(id),{task,meta}=await readTask(tx,ref,owner); await fn(task); emit(tx,task,event,{}); writeTask(tx,ref,task,meta); return task; }); },
    async begin(id,owner,input) {
      identifier(input.operationId); const ref=taskRef(id), opRef=operations.doc(`${id}-${input.operationId}`), digest=hash(JSON.stringify({...input,expectedRevision:undefined}));
      return database.runTransaction(async tx => {
        const {task,meta}=await readTask(tx,ref,owner), previous=await tx.get(opRef);
        if(previous.exists) { const op=unseal(previous.data().box,key,opRef.id); if(op.digest!==digest) fail(409,'Este identificador ya pertenece a otra instrucción.'); return {task,operation:op,reused:true}; }
        if(task.operation) fail(409,'La tarea está ocupada. Esperá o detené el agente antes de editar.');
        if(input.expectedRevision !== undefined && input.expectedRevision !== task.revision) fail(409,'El código cambió. Recargá la tarea antes de continuar.');
        const operation={id:input.operationId,taskId:id,owner,action:input.action,input,digest,state:'queued',phase:'start',tick:0,createdAt:stamp()};
        task.operation=operation.id; task.state='preparing'; task.lastActivityAt=stamp(); task.error=null;
        emit(tx,task,'operation.queued',{operationId:operation.id}); writeTask(tx,ref,task,meta); tx.create(opRef,{taskId:id,owner,state:'queued',box:seal(operation,key,opRef.id)}); return {task,operation,reused:false};
      });
    },
    async getOperation(taskId,opId) { const ref=operations.doc(`${identifier(taskId)}-${identifier(opId)}`),doc=await ref.get(); return doc.exists?unseal(doc.data().box,key,ref.id):null; },
    async checkpoint(taskId,opId,fn,{leaseToken,release=true}={}) {
      const ref=taskRef(taskId),opRef=operations.doc(`${taskId}-${opId}`);
      return database.runTransaction(async tx => {
        const {task,meta}=await readTask(tx,ref),doc=await tx.get(opRef); if(!doc.exists) fail(404,'La operación no existe.'); const operation=unseal(doc.data().box,key,opRef.id);
        if(leaseToken && operation.lease?.token!==leaseToken) fail(409,'El trabajador perdió el bloqueo de esta operación.');
        await fn(task,operation); operation.updatedAt=stamp();if(release) operation.lease=null;
        emit(tx,task,'operation.progress',{operationId:opId,state:operation.state}); writeTask(tx,ref,task,meta); tx.set(opRef,{taskId,owner:task.owner,state:operation.state,box:seal(operation,key,opRef.id)}); return {task,operation};
      });
    },
    async claim(taskId,opId) {
      const token=randomUUID(),opRef=operations.doc(`${identifier(taskId)}-${identifier(opId)}`);
      return database.runTransaction(async tx=>{
        const {task}=await readTask(tx,taskRef(taskId)),doc=await tx.get(opRef);if(!doc.exists)fail(404,'La operación no existe.');const op=unseal(doc.data().box,key,opRef.id);
        if(['completed','failed','cancelled'].includes(op.state))return null;
        if(op.lease?.until>now()) throw new DevelopmentError(409,'La operación ya tiene un trabajador.','lease_busy');
        op.lease={token,until:now()+330000};op.state='running';tx.set(opRef,{taskId,owner:task.owner,state:op.state,box:seal(op,key,opRef.id)});return {task,operation:op,token};
      });
    },
    async events(id,owner,after=0) {
      await store.load(id,owner); const cursor=`${id}-${String(Math.max(0,Number(after)||0)).padStart(12,'0')}`;
      const page=await events.orderBy('__name__').startAfter(cursor).endAt(`${id}-999999999999`).limit(100).get();
      return page.docs.map(d=>unseal(d.data().box,key,d.id));
    },
    async webhook(id,event) { if(typeof id!=='string'||id.length>200) fail(400,'Evento inválido.');const ref=webhooks.doc(hash(id)); return database.runTransaction(async tx=>{ const doc=await tx.get(ref); if(doc.exists)return false;tx.create(ref,{box:seal(event,key,ref.id),createdAt:stamp()});return true;}); },
    async sessionTasks(sessionId) { // No collection scan: session mapping is an indexed, server-only field.
      const result=await tasks.where('sessionId','==',sessionId).limit(1).get();return result.docs.map(d=>d.id);
    },
    async indexSession(task) { if(task.agent?.sessionId) await tasks.doc(task.id).update({sessionId:task.agent.sessionId}); },
  };
  return store;
}
