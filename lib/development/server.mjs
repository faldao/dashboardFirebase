import { loadAgentServices } from '../studio/agents-server.mjs';
import { developmentConfig, configuration } from './config.mjs';
import { createDevelopmentStore } from './store.mjs';
import { createOpenAIAgentsProvider } from './providers/openai-agents.mjs';
import { createVercelSandboxProvider } from './providers/vercel-sandbox.mjs';
import { createWorkspaceService } from './workspace.mjs';
import { createCommandService } from './commands.mjs';
import { createGitService } from './git-service.mjs';
import { createDeployService } from './deploy-service.mjs';
import { createDevelopmentQueue } from './queue.mjs';
import { createDevelopmentCoordinator } from './coordinator.mjs';
import { DevelopmentError, fail } from './model.mjs';
import { StudioHttpError } from '../studio/http-api-secrets.mjs';
import { developmentAdminOrigin } from '../studio/hosted-development-origin.mjs';
import { readVercelRuntimeIdentity } from './vercel-runtime-identity.mjs';
export function developmentRequestConfig(env = process.env) {
  return developmentConfig(env, { runtimeIdentity: readVercelRuntimeIdentity() });
}
export async function loadDevelopmentServices() {
  if(process.env.DEVELOPMENT_ISOLATED_PREVIEW!=='1') {
    const missing=['FIREBASE_SERVICE_ACCOUNT_JSON','STUDIO_HTTP_OPERATOR_UIDS','STUDIO_HTTP_CREDENTIAL_KEY_B64','STUDIO_HTTP_ALLOWED_ORIGINS'].filter(k=>!process.env[k]);
    if(missing.length)fail(503,`Sin configurar: ${missing.join(', ')}.`, 'configuration_missing');
  }
  const base=await loadAgentServices(),config=developmentRequestConfig();
  config.adminOrigin=developmentAdminOrigin(base);
  const store=createDevelopmentStore(base.database,base.key);
  const agents=createOpenAIAgentsProvider({apiKey:config.apiKey,model:config.model,workspaceDirectory:config.workspaceDirectory,timeoutMs:30000});
  const sandbox=createVercelSandboxProvider({token:config.sandboxToken,teamId:config.sandboxTeamId,projectId:config.sandboxProjectId,authMode:config.sandboxAuthMode,oidcProjectId:config.sandboxOidcScopeMatches?config.runtimeOidc.projectId:null,oidcTeamId:config.sandboxOidcScopeMatches?config.runtimeOidc.teamId:null,executorApiKey:config.executorApiKey,mainApiKey:config.apiKey,workspaceDirectory:config.workspaceDirectory,timeoutMs:config.timeoutMs,image:'vercel/sandbox/node:22',executorPackage:config.executorVersion?`@openai/codex@${config.executorVersion}`:'@openai/codex@alpha',repository:`https://github.com/${config.repository}.git`});
  const queue=createDevelopmentQueue(),workspace=createWorkspaceService(sandbox,config),commands=createCommandService(sandbox,workspace,config),git=createGitService(config),deploy=createDeployService(config,{git});
  const coordinator=createDevelopmentCoordinator({store,queue,agents,sandbox,workspace,commands,git,deploy,config});
  return {...base,config,configuration:configuration(config),store,agents,sandbox,queue,workspace,git,coordinator};
}
export async function authenticateDevelopment(req,services) {
  const authorization=req.headers?.authorization;
  if(typeof authorization!=='string'||authorization.length>16384||!/^Bearer [^\s]+$/.test(authorization))fail(401,'Ingresá con tu cuenta de administrador para usar Desarrollo.');
  let user;try{user=await services.auth.verifyIdToken(authorization.slice(7),true);}catch{fail(401,'La sesión del administrador venció o quedó invalidada.');}
  if(!services.uids.has(user?.uid)||!['password','google.com'].includes(user.firebase?.sign_in_provider))fail(403,'Esta cuenta no está habilitada para usar Desarrollo.');
  const origin=req.headers?.origin;if(origin && !services.allowedOrigins.has(origin))fail(403,'El origen de la aplicación no está habilitado.');
  return user.uid;
}
export function requireDevelopmentBearer(req) {if(typeof req.headers?.authorization!=='string'||!/^Bearer [^\s]+$/.test(req.headers.authorization))fail(401,'Ingresá con tu cuenta de administrador para usar Desarrollo.');}
export async function jsonPayload(req,limit=1200000) {
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type']||''))fail(415,'Enviá la solicitud en formato JSON.');
  if(Number(req.headers?.['content-length'])>limit)fail(413,'La solicitud supera el tamaño permitido.');
  let body=req.body;
  if(body==null){const parts=[];let size=0;for await(const chunk of req){const b=Buffer.from(chunk);size+=b.length;if(size>limit)fail(413,'La solicitud supera el tamaño permitido.');parts.push(b);}body=Buffer.concat(parts);}
  if(Buffer.isBuffer(body))body=body.toString('utf8');
  if(typeof body==='string'){if(Buffer.byteLength(body)>limit)fail(413,'La solicitud supera el tamaño permitido.');try{body=JSON.parse(body);}catch{fail(400,'JSON inválido.');}}
  if(!body||typeof body!=='object'||Array.isArray(body)||Buffer.byteLength(JSON.stringify(body))>limit)fail(400,'La solicitud necesita un objeto JSON válido.');
  return body;
}
export function sendError(res,error) {const trusted=error instanceof DevelopmentError||error instanceof StudioHttpError||error?.name==='DevelopmentProviderError';return res.status(trusted?error.status:503).json({error:trusted?error.message:'No se pudo completar la operación de Desarrollo.',code:trusted?error.code:'development_unavailable'});}
