// Bounded first import: existing Arelauquen property/unit documents only.
// prepare reads selected public fields; apply uses one atomic masked CAS commit.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { publicProperty, publicDepartment, publicText, publicRegistrationUrl } from '../../dashboard-hosts/lib/integrations/guest-assistance-public.js';

export const PROJECT = 'gestion-reservas-viproomer';
export const POLICY = 'airbnb-areluquen-fill-v1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = `projects/${PROJECT}/databases/(default)/documents/`;
export const LISTINGS = Object.freeze({
  '264062':'1128369621555051675', '264640':'1135621997859187579',
  '266010':'1143381828198583017', '266011':'1141980815155084182',
  '265411':'1138298199086680985', '266012':'1461046189137617329',
  '266013':'1147878416328078433', '266014':'1148448930287856246',
});
export const MANUAL_SOURCES = Object.freeze({
  '264062':'https://docs.google.com/presentation/u/0/d/1e4INSK3i9OUkoRYwjtfbPcld7fv7ZctBQaWXaaaljZY/htmlpresent',
  '266014':'https://docs.google.com/presentation/u/0/d/1DuIJKQuaP26CAaxUYQi1KjepcZAxDE28QYUAMX5jU20/htmlpresent',
});
const COMMON = ['descripcion','caracteristicas','faq','checkin_time','checkout_time','checkin_instructions','registration_url','included_services'];
const PROPERTY = [...COMMON,'descripcion_detallada','estacionamiento','mascotas','wifi'];
const UNIT = [...COMMON,'m2','vista','dormitorios','capacidad','capacidad_num'];
const MASK = [...new Set([...PROPERTY,...UNIT,'nombre'])];
const own = (value,key) => Object.hasOwn(value,key);
const record = value => !!value && typeof value==='object' && !Array.isArray(value);
const stable = value => JSON.stringify(value,(_key,item)=>record(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
const hash = value => createHash('sha256').update(stable(value)).digest('hex');
const empty = value => value==null || value==='' || Array.isArray(value)&&!value.length || record(value)&&!Object.keys(value).length;
const normalized = value => String(value).normalize('NFC').replace(/[^\p{L}\p{N}]+/gu,' ').trim().toLocaleLowerCase('es');
const same = (a,b) => stable(a)===stable(b);
const fail = message => { throw new Error(message); };

export function validatePath(value){
  if(value==='propiedades/105')return {kind:'property',id:'105'};
  const match=/^propiedades\/105\/departamentos\/(\d+)$/u.exec(value||'');
  if(!match || !own(LISTINGS,match[1]))fail('Documento fuera de la propiedad y unidades confirmadas.');
  return {kind:'unit',id:match[1]};
}
function validateSource(source,target){
  if(!record(source)||typeof source.url!=='string'||!Number.isFinite(Date.parse(source.observedAt)))fail('Falta URL y fecha de observación de la fuente.');
  let url;try{url=new URL(source.url);}catch{fail('URL de fuente no válida.');}
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)fail('La fuente debe ser HTTPS y no contener credenciales, parámetros ni fragmentos.');
  if(/^www\.airbnb\.(?:com|com\.ar|es)$/u.test(url.hostname)){
    // Host editor sources are audit metadata kept in the local receipt only.
    // Never transform them into invented public listing URLs or public DB fields.
    const listing=/^\/rooms\/(\d+)\/?$/u.exec(url.pathname)?.[1] ||
      /^\/hosting\/listings\/editor\/(\d+)\/(?:details\/description|arrival\/(?:check-in-out|directions|house-manual))\/?$/u.exec(url.pathname)?.[1];
    if(!listing||!Object.values(LISTINGS).includes(listing)||target.kind==='unit'&&LISTINGS[target.id]!==listing)fail('El anuncio no corresponde a la unidad confirmada.');
  }else{
    // Only the two manuals actually opened by the user are provenance. No fetch,
    // Google account access, generic Slides URL or public content field is added.
    const owner=Object.entries(MANUAL_SOURCES).find(([,manual])=>manual===url.href)?.[0];
    if(!owner||target.kind==='unit'&&target.id!==owner)fail('El manual no corresponde a una fuente y unidad confirmadas.');
  }
  return {url:url.href,observedAt:source.observedAt,...(typeof source.note==='string'?{note:safeText(source.note,1000)}:{})};
}
function safeText(value,max=4000){
  if(typeof value!=='string'||!value.trim()||value.length>max)fail('Texto vacío, no textual o demasiado extenso.');
  const safe=publicText(value,max);
  if(!safe||normalized(safe)!==normalized(value))fail('El texto contiene información privada, enlaces o datos que el bot no debe publicar.');
  return value.trim();
}
function privateKeys(value){
  if(Array.isArray(value))value.forEach(privateKeys);
  else if(record(value))for(const [key,item] of Object.entries(value)){
    if(['__proto__','constructor','prototype'].includes(key)||/api.?key|token|password|secret|clave|contrase|\bpin\b|cerradura|c[oó]digo|ssid|phone|telef|email|correo|guest|huesped|huésped|booker|pasaporte|documento|private|intern[oa]/iu.test(key))fail('Clave privada o reservada no permitida.');
    privateKeys(item);
  }
}
export function validateFields(fields,target){
  if(!record(fields)||!Object.keys(fields).length)fail('No hay campos públicos para importar.');
  const allowed=target.kind==='property'?PROPERTY:UNIT;
  const result={};
  for(const [key,value] of Object.entries(fields)){
    if(!allowed.includes(key))fail(`Campo fuera de alcance: ${key}`);
    if(['caracteristicas','faq','included_services'].includes(key)){
      privateKeys(value);
      if(key==='caracteristicas'&&!record(value)||key!=='caracteristicas'&&!Array.isArray(value))fail(`Tipo incorrecto en ${key}.`);
      const projected=(target.kind==='property'?publicProperty('105',{[key]:value}):publicDepartment(target.id,'105',{[key]:value}))[key];
      // Public adapters provide the existing schema and reject omitted private data.
      if(normalized(stable(projected))!==normalized(stable(value)))fail(`Contenido no público o formato no canónico en ${key}.`);
      if(empty(value))fail(`No se importan listas u objetos vacíos: ${key}`);
      result[key]=structuredClone(value);
    }else if(['checkin_time','checkout_time'].includes(key)){
      if(typeof value!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value))fail('Horario debe ser HH:mm.');
      result[key]=value;
    }else if(key==='registration_url'){
      const safe=publicRegistrationUrl(value);if(!safe)fail('El enlace de registro contiene parámetros o datos privados.');result[key]=safe;
    }else if(key==='capacidad_num'){
      if(!Number.isSafeInteger(value)||value<1||value>100)fail('Capacidad no válida.');result[key]=value;
    }else result[key]=safeText(value,{descripcion:2000,descripcion_detallada:4000,checkin_instructions:1500,estacionamiento:500,mascotas:500,wifi:100,m2:80,vista:300,dormitorios:120,capacidad:120}[key]);
  }
  return result;
}
function mergeValue(before,incoming,label,conflicts){
  if(empty(before))return structuredClone(incoming);
  if(same(before,incoming))return before;
  if(record(before)&&record(incoming)){
    const merged=structuredClone(before);
    for(const [key,value] of Object.entries(incoming))merged[key]=mergeValue(before[key],value,`${label}.${key}`,conflicts);
    return merged;
  }
  if(Array.isArray(before)&&Array.isArray(incoming)){
    const merged=structuredClone(before);
    for(const value of incoming){
      const key=record(value)?value.question||value.name:null;
      const found=merged.find(item=>key&&record(item)&&normalized(item.question||item.name||'')===normalized(key));
      if(found&&!same(found,value)){conflicts.push(label);continue;}
      if(!merged.some(item=>same(item,value)))merged.push(structuredClone(value));
    }
    return merged;
  }
  conflicts.push(label);return before;
}
export function buildEntry(target,before){
  if(!record(target)||target.confirmedMapping!==true||typeof target.mappingEvidence!=='string'||target.mappingEvidence.trim().length<8)fail('Falta confirmar la correspondencia anuncio/unidad.');
  const type=validatePath(target.path);
  const sources=[...(target.source?[target.source]:[]),...(Array.isArray(target.sources)?target.sources:[])].map(source=>validateSource(source,type));
  if(!sources.length||sources.length>10||!sources.some(source=>/^www\.airbnb\./u.test(new URL(source.url).hostname)))fail('Se requiere una fuente Airbnb y hasta diez fuentes confirmadas en total.');
  const fields=validateFields(target.fields,type);
  if(!record(before)||before.name!==PREFIX+target.path||typeof before.updateTime!=='string'||!record(before.fields))fail('No se encontró el documento existente.');
  for(const [key,value] of Object.entries(before.fields)){
    if(!MASK.includes(key))fail('La lectura previa contiene campos fuera de la máscara pública.');
    // Never persist a backup of credentials hidden inside a legacy public field.
    if(!empty(value))key==='nombre'?safeText(value,200):validateFields({[key]:value},type);
  }
  if(target.expectedUpdateTime&&target.expectedUpdateTime!==before.updateTime)fail('El inventario cambió. Revisar antes de preparar.');
  const conflicts=[],after={},changes=[];
  for(const [key,value] of Object.entries(fields)){
    const merged=mergeValue(before.fields[key],value,key,conflicts);
    if(!same(before.fields[key],merged)){after[key]=merged;changes.push(key);}
  }
  return {path:target.path,sources,mappingEvidence:target.mappingEvidence,expectedUpdateTime:before.updateTime,before:structuredClone(before),after,changes,conflicts:[...new Set(conflicts)]};
}
export function encodeValue(value){
  if(value===null)return {nullValue:null};
  if(typeof value==='string')return {stringValue:value};
  if(typeof value==='boolean')return {booleanValue:value};
  if(typeof value==='number'&&Number.isFinite(value))return Number.isInteger(value)?{integerValue:String(value)}:{doubleValue:value};
  if(Array.isArray(value))return {arrayValue:{values:value.map(encodeValue)}};
  if(record(value))return {mapValue:{fields:Object.fromEntries(Object.entries(value).map(([key,item])=>[key,encodeValue(item)]))}};
  fail('Tipo de Firestore no admitido.');
}
export function decodeValue(value){
  if(own(value,'nullValue'))return null;
  for(const key of ['stringValue','booleanValue','doubleValue'])if(own(value,key))return value[key];
  if(own(value,'integerValue'))return Number(value.integerValue);
  if(value.arrayValue)return (value.arrayValue.values||[]).map(decodeValue);
  if(value.mapValue)return Object.fromEntries(Object.entries(value.mapValue.fields||{}).map(([key,item])=>[key,decodeValue(item)]));
  fail('Campo público con un tipo de Firestore no admitido.');
}
export function commitWrites(entries){
  return entries.filter(entry=>entry.changes.length).map(entry=>({
    update:{name:PREFIX+entry.path,fields:Object.fromEntries(Object.entries(entry.after).map(([key,value])=>[key,encodeValue(value)]))},
    updateMask:{fieldPaths:entry.changes},currentDocument:{updateTime:entry.expectedUpdateTime},
  }));
}
function assertPlan(plan){
  if(plan.policy!==POLICY||plan.project!==PROJECT||!Array.isArray(plan.entries)||!plan.entries.length||plan.entries.length>9||!Array.isArray(plan.input?.targets)||plan.entries.length!==plan.input.targets.length)fail('Plan de importación no válido.');
  if(new Set(plan.entries.map(entry=>entry.path)).size!==plan.entries.length)fail('Documentos repetidos.');
  for(let index=0;index<plan.entries.length;index++){
    const entry=plan.entries[index],rebuilt=buildEntry(plan.input.targets[index],entry.before);
    if(!same(rebuilt,entry)||entry.conflicts.length)fail('El plan cambió o contiene conflictos.');
  }
}
export function createImportTransport(accessToken,fetchImpl=fetch){
  async function request(url,options={}){
    const response=await fetchImpl(url,{...options,headers:{Authorization:`Bearer ${accessToken}`,'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(25000)});
    if(!response.ok)fail(`Firestore rechazó la operación (HTTP ${response.status}). No se muestran detalles privados.`);
    return response.json();
  }
  return {
    async read(documentPath){
      const type=validatePath(documentPath);
      const url=new URL(`https://firestore.googleapis.com/v1/${PREFIX}${documentPath}`);
      [...(type.kind==='property'?PROPERTY:UNIT),'nombre'].forEach(field=>url.searchParams.append('mask.fieldPaths',field));
      const doc=await request(url.href);
      return {name:doc.name,updateTime:doc.updateTime,fields:Object.fromEntries(Object.entries(doc.fields||{}).map(([key,value])=>[key,decodeValue(value)]))};
    },
    async commit(writes){
      if(!writes.length||writes.length>9)fail('Commit vacío o demasiado grande.');
      for(const write of writes){
        if(!write.update?.name?.startsWith(PREFIX)||!write.currentDocument?.updateTime)fail('Write sin documento o precondición.');
        const type=validatePath(write.update.name.slice(PREFIX.length)),fields=write.update.fields||{},mask=write.updateMask?.fieldPaths;
        if(!Array.isArray(mask)||!mask.length||new Set(mask).size!==mask.length||!same([...mask].sort(),Object.keys(fields).sort())||Object.keys(write).some(key=>!['update','updateMask','currentDocument'].includes(key)))fail('Write fuera de la máscara revisada.');
        validateFields(Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,decodeValue(value)])),type);
      }
      return request(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents:commit`,{method:'POST',body:JSON.stringify({writes})});
    },
  };
}
export async function applyPlan(plan,transport){
  assertPlan(plan);
  const current=await Promise.all(plan.entries.map(entry=>transport.read(entry.path)));
  const pending=[];
  for(let index=0;index<plan.entries.length;index++){
    const entry=plan.entries[index],doc=current[index];
    if(entry.changes.every(key=>same(doc.fields[key],entry.after[key])))continue;
    if(doc.name!==entry.before.name||doc.updateTime!==entry.expectedUpdateTime||!same(doc.fields,entry.before.fields))fail('Un documento cambió después de preparar el lote. No se escribe.');
    pending.push(entry);
  }
  const writes=commitWrites(pending);
  if(writes.length)await transport.commit(writes);
  return {writtenDocuments:writes.length,alreadyApplied:plan.entries.length-writes.length};
}
export async function verifyPlan(plan,transport){
  assertPlan(plan);
  const results=await Promise.all(plan.entries.map(async entry=>{
    const current=await transport.read(entry.path);
    if(entry.changes.some(key=>!same(current.fields[key],entry.after[key])))fail(`No coincide el contenido guardado: ${entry.path}`);
    for(const [key,value] of Object.entries(entry.before.fields))if(!entry.changes.includes(key)&&!same(current.fields[key],value))fail(`Cambió un campo previo ajeno al lote: ${entry.path}.${key}`);
    return {path:entry.path,fields:entry.changes,verified:true,updateTime:current.updateTime};
  }));
  return results;
}
async function cli(){
  const [action,inputFile,planFile]=process.argv.slice(2);
  if(!['--prepare','--apply','--verify'].includes(action)||!inputFile||action==='--prepare'&&!planFile)fail('Usar --prepare contenido.json plan.json | --apply plan.json | --verify plan.json.');
  const {getExistingFirebaseCliAccessToken}=await import('../.integration-staging/firebase-cli-read-token.mjs');
  const {accessToken}=await getExistingFirebaseCliAccessToken();
  const transport=createImportTransport(accessToken);
  if(action==='--prepare'){
    const input=JSON.parse(await fs.readFile(path.resolve(inputFile),'utf8'));
    if(input.project!==PROJECT||input.propertyId!=='105'||!Array.isArray(input.targets)||!input.targets.length||input.targets.length>9||new Set(input.targets.map(target=>target.path)).size!==input.targets.length)fail('Entrada fuera de alcance.');
    input.targets.forEach(target=>validatePath(target.path));
    const entries=await Promise.all(input.targets.map(async target=>buildEntry(target,await transport.read(target.path))));
    const plan={policy:POLICY,project:PROJECT,preparedAt:new Date().toISOString(),input,entries};
    await fs.writeFile(path.resolve(planFile),JSON.stringify(plan,null,2),{flag:'wx'});
    console.log(JSON.stringify({prepared:true,file:path.resolve(planFile),planHash:hash(plan),entries:entries.map(entry=>({path:entry.path,changes:entry.changes,conflicts:entry.conflicts}))}));
    if(entries.some(entry=>entry.conflicts.length))process.exitCode=2;
  }else{
    const plan=JSON.parse(await fs.readFile(path.resolve(inputFile),'utf8'));
    if(action==='--apply'){
      try{const receipt=JSON.parse(await fs.readFile(path.resolve(inputFile)+'.receipt.json','utf8'));if(receipt.planHash!==hash(plan))fail('El recibo local corresponde a otro plan.');}
      catch(error){if(error.code!=='ENOENT')throw error;}
    }
    const result=action==='--apply'?await applyPlan(plan,transport):await verifyPlan(plan,transport);
    console.log(JSON.stringify({action,result}));
    if(action==='--apply'){
      const receiptFile=path.resolve(inputFile)+'.receipt.json',receipt={appliedAt:new Date().toISOString(),planHash:hash(plan),result,sources:plan.entries.map(({path,sources})=>({path,sources}))};
      try{await fs.writeFile(receiptFile,JSON.stringify(receipt,null,2),{flag:'wx'});}
      catch(error){if(error.code!=='EEXIST')throw error;const existing=JSON.parse(await fs.readFile(receiptFile,'utf8'));if(existing.planHash!==receipt.planHash)fail('El recibo local corresponde a otro plan.');}
    }
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))cli().catch(error=>{console.error(error.message||'No se pudo completar la importación acotada.');process.exitCode=1;});
