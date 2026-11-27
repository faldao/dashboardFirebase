import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const MANIFESTS=['tools/contracts/provenance.json','test/fixtures/backend-contracts/provenance.json'];
const digest=value=>createHash('sha256').update(value).digest('hex');
const canonical=value=>value.toString().replace(/\r\n/gu,'\n');
const within=(directory,relative)=>{
  if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.split('/').some(part=>!part||part==='.'||part==='..')||path.isAbsolute(relative))throw Error('Ruta de contrato inválida.');
  const resolved=path.resolve(directory,relative),base=path.resolve(directory)+path.sep;
  if(!resolved.startsWith(base))throw Error('Ruta fuera del repositorio.');
  return resolved;
};
async function readInside(directory,relative){
  const file=within(directory,relative),real=await fs.realpath(file),base=await fs.realpath(directory);
  if(!real.startsWith(base+path.sep))throw Error('El contrato no puede salir del repositorio por un enlace.');
  return fs.readFile(real);
}
export async function verifyTestContracts({rootDirectory=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),drift=false,sources={}}={}){
  const entries=[];
  for(const manifestPath of MANIFESTS){
    const manifest=JSON.parse((await readInside(rootDirectory,manifestPath)).toString());
    if(!['public-import-contracts-v1','backend-contract-snapshots-v1'].includes(manifest.format)||!Array.isArray(manifest.entries)||!manifest.entries.length)throw Error('Manifiesto de contratos inválido.');
    for(const entry of manifest.entries){
      within(rootDirectory,entry.path);within(rootDirectory,entry.upstreamPath);
      if(!['hosts','backend'].includes(entry.repository)||!/^[a-f0-9]{64}$/u.test(entry.sha256)||!/^[a-f0-9]{64}$/u.test(entry.upstreamLfSha256))throw Error('Proveniencia de contrato inválida.');
      entries.push(entry);
    }
  }
  if(new Set(entries.map(entry=>entry.path)).size!==entries.length)throw Error('Contrato duplicado.');
  const checks=[];
  for(const entry of entries){
    const actual=digest(canonical(await readInside(rootDirectory,entry.path)));
    checks.push({path:entry.path,status:actual===entry.sha256?'passed':'failed',expectedSha256:entry.sha256,actualSha256:actual});
  }
  let status=checks.some(row=>row.status==='failed')?'failed':'passed';
  const upstream=[];
  if(drift){
    for(const entry of entries){
      const directory=sources[entry.repository];
      if(!directory){upstream.push({repository:entry.repository,path:entry.upstreamPath,status:'not_configured',reason:'Ruta explícita del repositorio no configurada.'});continue;}
      try{
        const actual=digest(canonical(await readInside(directory,entry.upstreamPath)));
        upstream.push({repository:entry.repository,path:entry.upstreamPath,status:actual===entry.upstreamLfSha256?'passed':'failed',expectedSha256:entry.upstreamLfSha256,actualSha256:actual});
      }catch(error){if(error.code!=='ENOENT')throw error;upstream.push({repository:entry.repository,path:entry.upstreamPath,status:'not_configured',reason:'Fuente externa no disponible.'});}
    }
    if(upstream.some(row=>row.status==='failed'))status='failed';
    else if(status!=='failed'&&upstream.some(row=>row.status==='not_configured'))status='not_configured';
  }
  return {scope:drift?'contract_upstream_drift':'versioned_contract_integrity',status,label:status==='not_configured'?'No configurada':status==='passed'?'Aprobada':'Falló',exitCode:status==='passed'?0:status==='not_configured'?2:1,checks,upstream};
}
async function main(args){
  const options={sources:{}};
  for(let index=0;index<args.length;index++){
    if(args[index]==='--drift')options.drift=true;
    else if(['--hosts-root','--backend-root'].includes(args[index])&&args[index+1])options.sources[args[index++]==='--hosts-root'?'hosts':'backend']=args[index];
    else throw Error('Uso: node tools/check-test-contracts.mjs [--drift --hosts-root RUTA --backend-root RUTA]');
  }
  const result=await verifyTestContracts(options);console.log(JSON.stringify(result,null,2));process.exitCode=result.exitCode;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main(process.argv.slice(2)).catch(()=>{console.error('No se pudo verificar el contrato público; no se muestran fuentes ni datos privados.');process.exitCode=1;});
