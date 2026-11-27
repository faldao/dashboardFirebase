import test from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT,POLICY,MANUAL_SOURCES,buildEntry,commitWrites,createImportTransport,applyPlan,verifyPlan,validateFields,validatePath,encodeValue,decodeValue } from '../tools/import-airbnb-property-knowledge.mjs';
const docPath='propiedades/105/departamentos/264062';
const before={name:`projects/${PROJECT}/databases/(default)/documents/${docPath}`,updateTime:'2026-11-19T17:00:00Z',fields:{nombre:'Casa 1',descripcion:'',caracteristicas:{wifi:true},faq:[{question:'¿Se puede fumar?',answer:'No se permite fumar.'}]}};
const target={path:docPath,confirmedMapping:true,mappingEvidence:'House 1 coincide con Casa 1 en el inventario.',source:{url:'https://www.airbnb.com/rooms/1128369621555051675',observedAt:'2026-11-19T17:10:00Z'},fields:{descripcion:'Casa con vistas a la montaña.',caracteristicas:{cocina:true},faq:[{question:'¿Tiene cocina?',answer:'Sí, tiene cocina.'}]}};
function plan(entry=buildEntry(target,before)){return {policy:POLICY,project:PROJECT,input:{targets:[target]},entries:[entry]};}
function transport(doc=structuredClone(before)){
  let commits=0;
  return {read:async()=>structuredClone(doc),commit:async writes=>{commits++;assert.equal(writes.length,1);for(const [key,value] of Object.entries(writes[0].update.fields))doc.fields[key]=decodeValue(value);doc.updateTime='2026-11-19T17:15:00Z';return {};},commits:()=>commits};
}
test('prepara sólo campos públicos, enriquece mapas y FAQ y conserva lo previo',()=>{
  const entry=buildEntry(target,before);
  assert.deepEqual(entry.conflicts,[]);
  assert.equal(entry.after.descripcion,target.fields.descripcion);
  assert.deepEqual(entry.after.caracteristicas,{wifi:true,cocina:true});
  assert.deepEqual(entry.after.faq,[...before.fields.faq,...target.fields.faq]);
  assert.deepEqual(before.fields.caracteristicas,{wifi:true});
  const [write]=commitWrites([entry]);
  assert.deepEqual(write.updateMask.fieldPaths,['descripcion','caracteristicas','faq']);
  assert.deepEqual(write.currentDocument,{updateTime:before.updateTime});
  assert.equal(Object.hasOwn(write.update.fields,'nombre'),false);
});
test('una descripción previa distinta o FAQ contradictoria bloquea el lote',async()=>{
  const modified=structuredClone(before);modified.fields.descripcion='Descripción del operador.';
  const entry=buildEntry(target,modified);
  assert.deepEqual(entry.conflicts,['descripcion']);
  assert.equal(Object.hasOwn(entry.after,'descripcion'),false);
  await assert.rejects(()=>applyPlan(plan(entry),transport(modified)),/conflictos/u);
  const different=structuredClone(target);different.fields.faq=[{question:'¿Se puede fumar?',answer:'Sí, se permite.'}];
  assert.ok(buildEntry(different,before).conflicts.includes('faq'));
});
test('aplica con máscaras y CAS en un commit y una repetición no vuelve a escribir',async()=>{
  const input=plan(),api=transport();
  assert.deepEqual(await applyPlan(input,api),{writtenDocuments:1,alreadyApplied:0});
  assert.equal(api.commits(),1);
  assert.deepEqual(await applyPlan(input,api),{writtenDocuments:0,alreadyApplied:1});
  assert.equal(api.commits(),1);
  assert.equal((await verifyPlan(input,api))[0].verified,true);
});
test('un cambio concurrente o alteración del plan impide escribir',async()=>{
  const changed=structuredClone(before);changed.updateTime='2026-11-19T17:01:00Z';
  const api=transport(changed);await assert.rejects(()=>applyPlan(plan(),api),/cambió/u);assert.equal(api.commits(),0);
  const altered=plan();altered.entries[0].after.descripcion='Texto distinto del plan preparado.';
  await assert.rejects(()=>applyPlan(altered,transport()),/plan cambió/u);
});
test('restringe propiedad, unidades, anuncio correspondiente y campos sensibles',()=>{
  for(const path of ['Reservas/123','propiedades/106','propiedades/105/departamentos/999','propiedades/105/../106'])assert.throws(()=>validatePath(path));
  const mismatch=structuredClone(target);mismatch.source.url='https://www.airbnb.com/rooms/1135621997859187579';assert.throws(()=>buildEntry(mismatch,before),/no corresponde/u);
  const fake=structuredClone(target);fake.source.url='https://example.org/rooms/1128369621555051675';assert.throws(()=>buildEntry(fake,before));
  const type=validatePath(docPath);
  for(const fields of [{api_key:'fake-key'},{nombre:'Otro nombre'},{activar_para_venta:true},{descripcion:'La contraseña es privada.'},{checkin_instructions:'PIN: 1234'},{caracteristicas:{password:'private'}},{faq:[{question:'¿Wifi?',answer:'password: private'}]}])assert.throws(()=>validateFields(fields,type));
});
test('validación de operación y formatos usa el contrato público existente',()=>{
  assert.deepEqual(validateFields({checkin_time:'15:00',checkout_time:'10:00',capacidad_num:4},validatePath(docPath)),{checkin_time:'15:00',checkout_time:'10:00',capacidad_num:4});
  for(const value of ['25:00','15',null])assert.throws(()=>validateFields({checkin_time:value},validatePath(docPath)));
  assert.throws(()=>validateFields({faq:[{pregunta:'¿Cocina?',respuesta:'Sí.'}]},validatePath(docPath)),/canónico/u);
  for(const value of ['Texto',true,3,3.5,null,{cocina:true},['Wifi']])assert.deepEqual(decodeValue(encodeValue(value)),value);
});
test('lectura Firestore usa máscara pública y commit limita proyecto y precondiciones',async()=>{
  const calls=[];
  const api=createImportTransport('fixture-token',async(url,options)=>{calls.push({url,options});return Response.json({name:before.name,updateTime:before.updateTime,fields:{nombre:{stringValue:'Casa 1'}}});});
  const read=await api.read(docPath);assert.equal(read.fields.nombre,'Casa 1');
  const url=new URL(calls[0].url);assert.ok(url.searchParams.getAll('mask.fieldPaths').includes('descripcion'));assert.ok(!url.searchParams.getAll('mask.fieldPaths').includes('api_key'));
  assert.equal(calls[0].options.headers.Authorization,'Bearer fixture-token');
  await api.commit(commitWrites([buildEntry(target,before)]));
  assert.ok(calls[1].url.endsWith(`/projects/${PROJECT}/databases/(default)/documents:commit`));
  assert.equal(JSON.parse(calls[1].options.body).writes[0].currentDocument.updateTime,before.updateTime);
});
test('un lote de varias unidades se envía una sola vez y un conflicto en la última impide todo el commit',async()=>{
  const nextTarget=structuredClone(target);nextTarget.path='propiedades/105/departamentos/264640';nextTarget.source.url='https://www.airbnb.com/rooms/1135621997859187579';
  const nextBefore=structuredClone(before);nextBefore.name=`projects/${PROJECT}/databases/(default)/documents/${nextTarget.path}`;nextBefore.fields.nombre='Casa 2';
  const input={policy:POLICY,project:PROJECT,input:{targets:[target,nextTarget]},entries:[buildEntry(target,before),buildEntry(nextTarget,nextBefore)]};
  let writes=0;
  const docs=new Map([[docPath,before],[nextTarget.path,nextBefore]]);
  const api={read:async key=>structuredClone(docs.get(key)),commit:async entries=>{writes++;assert.equal(entries.length,2);return {};}};
  await applyPlan(input,api);assert.equal(writes,1);
  docs.set(nextTarget.path,{...nextBefore,updateTime:'2026-11-19T17:30:00Z'});
  await assert.rejects(()=>applyPlan(input,api),/cambió/u);assert.equal(writes,1);
});
test('no prepara un respaldo de secretos ocultos en un campo legado público',()=>{
  const legacy=structuredClone(before);legacy.fields.caracteristicas={wifi:{password:'private'}};
  assert.throws(()=>buildEntry(target,legacy),/privada/u);
  const opaque=structuredClone(before);opaque.fields.api_key='private';
  assert.throws(()=>buildEntry(target,opaque),/fuera de la máscara/u);
});
test('conserva como fuente local las secciones observadas del editor del anuncio propio',()=>{
  for(const section of ['details/description','arrival/check-in-out','arrival/directions','arrival/house-manual']){
    const sourceTarget=structuredClone(target);
    sourceTarget.source.url=`https://www.airbnb.com.ar/hosting/listings/editor/1128369621555051675/${section}`;
    const entry=buildEntry(sourceTarget,before);
    assert.equal(entry.sources[0].url,sourceTarget.source.url);
    assert.equal(Object.hasOwn(entry.after,'source'),false);
    assert.equal(Object.hasOwn(entry.after,'sources'),false);
    assert.equal(Object.values(entry.after).some(value=>typeof value==='string'&&value.includes('/hosting/')),false);
  }
});
test('el editor de otra unidad, wifi, rutas de autenticación y queries no son fuentes permitidas',()=>{
  for(const url of [
    'https://www.airbnb.com/hosting/listings/editor/1135621997859187579/details/description',
    'https://www.airbnb.com/hosting/listings/editor/1128369621555051675/arrival/wifi',
    'https://www.airbnb.com/hosting/listings/editor/1128369621555051675/arrival/auth',
    'https://www.airbnb.com/login',
    'https://www.airbnb.com/hosting/listings/editor/1128369621555051675/details/description?token=private',
    'https://www.airbnb.com/hosting/listings/editor/1128369621555051675/arrival/directions#private',
  ]){
    const invalid=structuredClone(target);invalid.source.url=url;
    assert.throws(()=>buildEntry(invalid,before),url);
  }
});
test('combina la fuente Airbnb con el manual exacto adicional de la misma unidad, sólo como provenance local',()=>{
  for(const [id,listing] of [['264062','1128369621555051675'],['266014','1148448930287856246']]){
    const augmented=structuredClone(target);augmented.path=`propiedades/105/departamentos/${id}`;augmented.source.url=`https://www.airbnb.com/rooms/${listing}`;
    augmented.sources=[{url:MANUAL_SOURCES[id],observedAt:'2026-11-19T18:00:00Z'}];
    const existing=structuredClone(before);existing.name=`projects/${PROJECT}/databases/(default)/documents/${augmented.path}`;
    const entry=buildEntry(augmented,existing);
    assert.deepEqual(entry.sources.map(source=>source.url),[augmented.source.url,MANUAL_SOURCES[id]]);
    assert.equal(Object.hasOwn(entry.after,'sources'),false);
    assert.equal(JSON.stringify(entry.after).includes('docs.google.com'),false);
  }
});
test('los dos manuales pueden respaldar datos comunes de propiedad105 junto con fuentes Airbnb',()=>{
  const augmented=structuredClone(target);augmented.path='propiedades/105';augmented.sources=Object.values(MANUAL_SOURCES).map(url=>({url,observedAt:'2026-11-19T18:00:00Z'}));
  const existing=structuredClone(before);existing.name=`projects/${PROJECT}/databases/(default)/documents/propiedades/105`;
  assert.equal(buildEntry(augmented,existing).sources.length,3);
});
test('rechaza manuales de otra unidad, IDs desconocidos, rutas edit, parámetros y fuentes de manual sin Airbnb',()=>{
  for(const url of [
    MANUAL_SOURCES['266014'],
    MANUAL_SOURCES['264062'].replace('1e4INSK3i9OUkoRYwjtfbPcld7fv7ZctBQaWXaaaljZY','unregistered'),
    MANUAL_SOURCES['264062'].replace('/htmlpresent','/edit'),
    MANUAL_SOURCES['264062'].replace('/u/0/','/u/1/'),
    MANUAL_SOURCES['264062']+'?token=private',
    MANUAL_SOURCES['264062']+'#private',
  ]){
    const invalid=structuredClone(target);invalid.sources=[{url,observedAt:'2026-11-19T18:00:00Z'}];
    assert.throws(()=>buildEntry(invalid,before),url);
  }
  const manualOnly=structuredClone(target);delete manualOnly.source;manualOnly.sources=[{url:MANUAL_SOURCES['264062'],observedAt:'2026-11-19T18:00:00Z'}];
  assert.throws(()=>buildEntry(manualOnly,before),/fuente Airbnb/u);
});
