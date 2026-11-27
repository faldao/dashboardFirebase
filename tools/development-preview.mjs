/** Real full-stack sandbox preview. Never load production env files or services. */
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ensurePreviewJava } from './development-java.mjs';

const token=process.env.STUDIO_PREVIEW_ACCESS_TOKEN,expires=Number(process.env.STUDIO_PREVIEW_EXPIRES_AT);
if(!token || !/^[a-f\d]{64}$/.test(token) || !Number.isFinite(expires) || expires<=Date.now() || expires>Date.now()+1800000)throw new Error('La vista previa necesita un acceso efímero de hasta 30 minutos.');
if(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.OPENAI_API_KEY || process.env.VERCEL_TOKEN)throw new Error('No se admiten credenciales productivas en la vista previa.');
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'studio-preview-'));
const project='demo-agent-studio';
const emulators={auth:{host:'127.0.0.1',port:9099},firestore:{host:'127.0.0.1',port:8080},storage:{host:'127.0.0.1',port:9199},ui:{enabled:false},singleProjectMode:true};
await fs.writeFile(path.join(dir,'firebase.json'),JSON.stringify({emulators,firestore:{rules:path.resolve('rules/chatbot.firestore.rules')},storage:{rules:path.join(dir,'storage.rules')}}));
await fs.writeFile(path.join(dir,'storage.rules'),"rules_version = '2'; service firebase.storage { match /b/{bucket}/o { match /{allPaths=**} { allow read, write: if request.auth != null; } } }");
await ensurePreviewJava();
const emulator=spawn(process.execPath,['node_modules/firebase-tools/lib/bin/firebase.js','emulators:start','--only','auth,firestore,storage','--project',project,'--config',path.join(dir,'firebase.json'),'--non-interactive'],{detached:true,stdio:'inherit',env:{...process.env,GCLOUD_PROJECT:project,FIREBASE_CLI_DISABLE_UPDATE_CHECK:'true'}});
const shutdown=()=>{try{process.kill(-emulator.pid,'SIGTERM');}catch{}process.exit(0);};process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
emulator.once('exit',code=>{if(code)process.exit(code);});
async function wait(url) {for(let i=0;i<150;i++){try {const r=await fetch(url,{signal:AbortSignal.timeout(1000)});if(r.status<500)return;}catch{}await new Promise(resolve=>setTimeout(resolve,1000));}throw Error(`No inició el emulador ${new URL(url).port}`);}
await Promise.all([wait('http://127.0.0.1:9099/'),wait('http://127.0.0.1:8080/'),wait('http://127.0.0.1:9199/')]);
const account=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'desarrollo@agent-studio.test',password:'StudioPreview123!',returnSecureToken:true})}).then(r=>r.json());
if(!account.localId)throw Error('No se pudo preparar el operador de prueba.');
Object.assign(process.env,{DEVELOPMENT_ISOLATED_PREVIEW:'1',VITE_STUDIO_PREVIEW:'isolated',GCLOUD_PROJECT:project,FIREBASE_AUTH_EMULATOR_HOST:'127.0.0.1:9099',FIRESTORE_EMULATOR_HOST:'127.0.0.1:8080',FIREBASE_STORAGE_EMULATOR_HOST:'127.0.0.1:9199',STUDIO_HTTP_OPERATOR_UIDS:account.localId,STUDIO_HTTP_CREDENTIAL_KEY_B64:randomBytes(32).toString('base64'),STUDIO_HTTP_ALLOWED_ORIGINS:'https://preview.invalid',STUDIO_HTTP_INTERNAL_ORIGIN:'https://preview.invalid'});
const {createServer}=await import('vite');
const vite=await createServer({server:{middlewareMode:true},appType:'spa',envFile:false,define:{'import.meta.env.VITE_STUDIO_PREVIEW':JSON.stringify('isolated')}});
const safeAPIs=new Set(['agents','agent-runtime','development','development-events','studio-http','conversations','media']);
function proxy(req,res,port,prefix='') {const upstream=http.request({host:'127.0.0.1',port,path:req.url.slice(prefix.length)||'/',method:req.method,headers:{...req.headers,host:`127.0.0.1:${port}`}},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});upstream.on('error',()=>{res.writeHead(502);res.end('El emulador de prueba no está disponible.');});req.pipe(upstream);}
const equal=(a,b)=>typeof a==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://preview.invalid');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  if(url.pathname==='/__studio_health'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ready:Date.now()<expires,backend:true,emulators:true,project}));return;}
  const cookie=req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith('studio_preview='))?.slice(15);
  const access=url.searchParams.get('studio_preview');
  if(Date.now()>=expires || !equal(access||cookie,token)){res.writeHead(401);res.end('La vista previa requiere el acceso temporal de la tarea. Volvé a iniciarla desde Desarrollo.');return;}
  if(access){res.setHeader('Set-Cookie',`studio_preview=${token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${Math.max(0,Math.floor((expires-Date.now())/1000))}`);url.searchParams.delete('studio_preview');req.url=url.pathname+url.search;}
  res.setHeader('Content-Security-Policy',`connect-src 'self' wss://${req.headers.host}; form-action 'self'; base-uri 'self'; frame-ancestors ${process.env.STUDIO_PREVIEW_ALLOWED_FRAME_ORIGIN||"'none'"}`);
  try {
    if(url.pathname.startsWith('/__auth/'))return proxy(req,res,9099,'/__auth');
    if(/^\/(?:google\.firestore|v1\/projects\/demo-agent-studio|emulator\/v1\/projects\/demo-agent-studio)/.test(url.pathname))return proxy(req,res,8080);
    if(url.pathname.startsWith('/__storage/'))return proxy(req,res,9199,'/__storage');
    if(url.pathname.startsWith('/api/')){
      const api=url.pathname.slice(5).replace(/\.mjs$/,'');
      if(!safeAPIs.has(api)){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Esta integración externa no está configurada para datos de prueba.'}));return;}
      const origin=`https://${req.headers.host}`;process.env.STUDIO_HTTP_ALLOWED_ORIGINS=origin;process.env.STUDIO_HTTP_INTERNAL_ORIGIN=origin;
      const mod=await import(`../api/${api}.mjs`);
      res.status=code=>{res.statusCode=code;return res;};res.json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));return res;};
      return await mod.default(req,res);
    }
    return vite.middlewares(req,res,()=>{res.writeHead(404);res.end();});
  }catch {if(!res.headersSent)res.writeHead(503);res.end('La operación de prueba no pudo completarse.');}
});
server.listen(5173,'0.0.0.0',()=>console.log('Vista previa aislada lista. Datos de prueba. Operador: desarrollo@agent-studio.test / StudioPreview123!'));
