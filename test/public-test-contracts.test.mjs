import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {verifyTestContracts} from '../tools/check-test-contracts.mjs';
import {publicProperty,publicDepartment,publicText,publicRegistrationUrl} from '../tools/contracts/guest-assistance-public.mjs';
import {answer,hash,normalize,scopeKey,sensitiveSubject,topic} from '../tools/contracts/guest-knowledge-model.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sha=value=>createHash('sha256').update(value).digest('hex');

test('all frozen backend sources and owned public helpers match their versioned provenance',async()=>{
  const result=await verifyTestContracts({rootDirectory:root});
  assert.equal(result.status,'passed');assert.equal(result.checks.length,10);assert.deepEqual(result.upstream,[]);
});
test('public projections preserve usable legacy features while removing credentials and contact data',()=>{
  const data={nombre:'Alojamiento de prueba',descripcion:'Cocina equipada. Clave: 123456.',api_key:'PRIVATE-SYNTHETIC',ubicacion:{zona:'Centro'},caracteristicas:[{nombre:'Ambientes',valor:2},{nombre:'Cocina',valor:'Equipada'},{nombre:'clave',valor:'synthetic-secret'}],registration_url:'https://registro.example/ingreso'};
  const property=publicProperty('100',data),unit=publicDepartment('20','100',data),serialized=JSON.stringify([property,unit]);
  assert.equal(property.descripcion,'Cocina equipada.');assert.equal(property.ubicacion.zona,'Centro');
  assert.equal(unit.caracteristicas.Ambientes,2);assert.equal(unit.caracteristicas.Cocina,'Equipada');
  assert.equal(/PRIVATE|123456|synthetic-secret|api_key/u.test(serialized),false);
  assert.equal(publicText('Bearer synthetic-sensitive-value'),null);
  assert.equal(publicRegistrationUrl('https://registro.example/?token=synthetic'),null);
});
test('knowledge import validation retains the real normalization, hash, scope and privacy contracts',()=>{
  assert.equal(normalize('  ¿Dónde está la CÓCINA? '),'donde esta la cocina');
  assert.equal(topic('Manual / Estacionamiento'),'manual_estacionamiento');
  assert.equal(scopeKey('unit','105','2'),'["unit","105","2"]');
  assert.equal(hash({a:1}),sha('{"a":1}'));
  assert.equal(answer('Cocina equipada.'),'Cocina equipada.');
  assert.throws(()=>answer('token: synthetic-private-value'));
  assert.equal(sensitiveSubject('wifi','¿Cuál es la contraseña?'),true);
});
test('upstream verification is explicitly not configured without paths; no implicit sibling reads',async()=>{
  const result=await verifyTestContracts({rootDirectory:root,drift:true});
  assert.equal(result.status,'not_configured');assert.equal(result.label,'No configurada');assert.equal(result.exitCode,2);
  assert.ok(result.upstream.every(row=>row.status==='not_configured'));
});
test('fixture tampering and upstream drift are failures and never include source contents in output',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'public-contract-test-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  for(const relative of ['tools/contracts/provenance.json','test/fixtures/backend-contracts/provenance.json']){
    const manifest=JSON.parse(await fs.readFile(path.join(root,relative),'utf8'));
    await fs.mkdir(path.dirname(path.join(directory,relative)),{recursive:true});await fs.writeFile(path.join(directory,relative),JSON.stringify(manifest));
    for(const entry of manifest.entries){await fs.mkdir(path.dirname(path.join(directory,entry.path)),{recursive:true});await fs.copyFile(path.join(root,entry.path),path.join(directory,entry.path));}
  }
  const target='tools/contracts/catalog-amenities.mjs';await fs.appendFile(path.join(directory,target),'\n// SYNTHETIC-PRIVATE-CONTENT\n');
  const result=await verifyTestContracts({rootDirectory:directory});
  assert.equal(result.status,'failed');assert.equal(result.exitCode,1);assert.equal(result.checks.find(row=>row.path===target).status,'failed');
  assert.equal(JSON.stringify(result).includes('SYNTHETIC-PRIVATE-CONTENT'),false);
});
test('explicit upstream drift compares every real source and fails a single changed file',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'upstream-contract-test-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const sources={hosts:path.join(directory,'hosts'),backend:path.join(directory,'backend')};
  for(const relative of ['tools/contracts/provenance.json','test/fixtures/backend-contracts/provenance.json']){
    const manifest=JSON.parse(await fs.readFile(path.join(root,relative),'utf8'));
    for(const entry of manifest.entries){
      const upstream=`// Synthetic upstream ${entry.upstreamPath}\n`;
      await fs.mkdir(path.dirname(path.join(directory,entry.path)),{recursive:true});await fs.copyFile(path.join(root,entry.path),path.join(directory,entry.path));
      await fs.mkdir(path.dirname(path.join(sources[entry.repository],entry.upstreamPath)),{recursive:true});await fs.writeFile(path.join(sources[entry.repository],entry.upstreamPath),upstream);
      entry.upstreamLfSha256=sha(upstream);
    }
    await fs.mkdir(path.dirname(path.join(directory,relative)),{recursive:true});await fs.writeFile(path.join(directory,relative),JSON.stringify(manifest));
  }
  const matched=await verifyTestContracts({rootDirectory:directory,drift:true,sources});assert.equal(matched.status,'passed');assert.equal(matched.upstream.length,10);
  await fs.appendFile(path.join(sources.backend,'api/agentExecute.mjs'),'// Changed source\n');
  const changed=await verifyTestContracts({rootDirectory:directory,drift:true,sources});assert.equal(changed.status,'failed');assert.equal(changed.exitCode,1);assert.equal(changed.upstream.filter(row=>row.status==='failed').length,1);
  const manifestPath=path.join(directory,'tools/contracts/provenance.json'),manifest=JSON.parse(await fs.readFile(manifestPath,'utf8'));manifest.entries[0].upstreamPath='../outside.mjs';await fs.writeFile(manifestPath,JSON.stringify(manifest));
  await assert.rejects(()=>verifyTestContracts({rootDirectory:directory,drift:true,sources}),/Ruta/u);
});
