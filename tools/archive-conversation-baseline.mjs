import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root=new URL('../',import.meta.url), destination=new URL('resguardos/2026-11-20-conversacion-anterior/',root);
const sha=bytes=>createHash('sha1').update(bytes).digest('hex');
const projects=[['backend','chatbot'],['studio','studio'],['hosts','hosts']];
const records=[];
for(const [folder,plan] of projects){
  const name=`connected-reservation-resguardo-${plan}-base-anterior-20261120`;
  const manifest=JSON.parse(await fs.readFile(new URL(`.vercel/${name}-manifest.json`,root),'utf8'));
  const files=[];
  for(const entry of manifest.hashes){
    if(!entry.path||entry.path.includes('..')||entry.path.includes('\\')||/^(?:\.env|node_modules\/|\.vercel\/)/u.test(entry.path))throw new Error('Ruta inesperada');
    const bytes=await fs.readFile(new URL(`.vercel/${name}/${entry.path}`,root));
    if(sha(bytes)!==entry.sha1)throw new Error('Cambió el paquete verificado');
    files.push({path:entry.path,bytes});
  }
  for(const entry of files){const file=new URL(`${folder}/${entry.path}`,destination);await fs.mkdir(new URL('.',file),{recursive:true});await fs.writeFile(file,entry.bytes,{flag:'wx'});}
  records.push({proyecto:folder,despliegue:manifest.baselineDeployment,archivos:manifest.hashes});
}
const report={nombre:'Conversación anterior al reinicio simple',fecha:new Date().toISOString(),origen:'fuentes publicadas verificadas',proyectos:records};
await fs.writeFile(new URL('manifiesto.json',destination),JSON.stringify(report,null,2),{flag:'wx'});
console.log(JSON.stringify({carpeta:destination.pathname,proyectos:records.map(v=>({proyecto:v.proyecto,despliegue:v.despliegue,archivos:v.archivos.length}))}));
