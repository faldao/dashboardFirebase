import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
// Official Eclipse Temurin JRE21 artifact + SHA256, checked through Adoptium API
// on 2026-11-27. No system-wide install, sudo or mutable "latest" at execution.
export const PREVIEW_JRE={url:'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_linux_hotspot_21.0.13.1_2.tar.gz',sha256:'18f44fab9065217f3ba61d0eef8a7b5f3c3713aa7293001b0d4ac10ede3850f0',maxBytes:65000000};
export const javaMajor=text=>Number(/(?:openjdk|java) version\s+"(\d+)/i.exec(text)?.[1]||0);
export function verifyJavaArchive(bytes){if(bytes.length>PREVIEW_JRE.maxBytes||createHash('sha256').update(bytes).digest('hex')!==PREVIEW_JRE.sha256)throw Error('La descarga de Java no coincide con el checksum oficial fijado.');}
async function command(cmd,args){const p=spawn(cmd,args,{stdio:['ignore','pipe','pipe'],windowsHide:true});const chunks=[];p.stdout.on('data',b=>chunks.push(b));p.stderr.on('data',b=>chunks.push(b));const code=await new Promise(resolve=>{p.once('error',()=>resolve(127));p.once('close',resolve);});return {code,text:Buffer.concat(chunks).toString()};}
export async function ensurePreviewJava(){
  const installed=await command('java',['-version']);if(installed.code===0&&javaMajor(installed.text)>=21)return;
  if(process.platform!=='linux'||process.arch!=='x64')throw Error('Sin configurar: Java21 en esta arquitectura de prueba. El aprovisionador automático admite Linux x64 del sandbox.');
  const cache=path.join(os.homedir(),'.cache','agent-studio-java21-21.0.13.1-2'),bin=path.join(cache,'bin','java');
  let cached=await command(bin,['-version']);
  if(cached.code!==0||javaMajor(cached.text)<21){
    console.log('Preparando Java21 aislado para los emuladores de prueba…');
    const response=await fetch(PREVIEW_JRE.url,{signal:AbortSignal.timeout(180000)});if(!response.ok||Number(response.headers.get('content-length'))>PREVIEW_JRE.maxBytes)throw Error('No se pudo descargar el JRE oficial de prueba.');
    const parts=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>PREVIEW_JRE.maxBytes)throw Error('El JRE supera el límite esperado.');parts.push(chunk);}const bytes=Buffer.concat(parts);verifyJavaArchive(bytes);
    await fs.mkdir(cache,{recursive:true});const archive=path.join(cache,'runtime.tar.gz');await fs.writeFile(archive,bytes);
    const listing=await command('tar',['-tzf',archive]);if(listing.code!==0||listing.text.split('\n').some(p=>p.startsWith('/')||p.split('/').includes('..')))throw Error('El archivo Java contiene rutas inválidas.');
    const extracted=await command('tar',['-xzf',archive,'--directory',cache,'--strip-components=1']);if(extracted.code!==0)throw Error('No se pudo preparar Java21 en el sandbox.');
    cached=await command(bin,['-version']);if(cached.code!==0||javaMajor(cached.text)<21)throw Error('El runtime descargado no pudo iniciar.');await fs.unlink(archive);
  }
  process.env.JAVA_HOME=cache;process.env.PATH=path.dirname(bin)+path.delimiter+process.env.PATH;
}
