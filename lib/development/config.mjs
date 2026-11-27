import { fail } from './model.mjs';
export function developmentConfig(env = process.env, { runtimeIdentity = null } = {}) {
  const repository = env.DEVELOPMENT_REPOSITORY || 'faldao/dashboardFirebase';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) fail(503, 'DEVELOPMENT_REPOSITORY debe identificar un repositorio de GitHub.');
  const baseBranch = env.DEVELOPMENT_BASE_BRANCH || 'codex/desarrollo-base-20261127';
  if (!/^[\w/.-]+$/.test(baseBranch) || baseBranch.includes('..') || baseBranch.startsWith('-')) fail(503, 'La rama base de Desarrollo no es válida.');
  const sandboxProjectId = env.DEVELOPMENT_VERCEL_SANDBOX_PROJECT_ID || '';
  const sandboxTeamId = env.DEVELOPMENT_VERCEL_SANDBOX_TEAM_ID || env.DEVELOPMENT_VERCEL_TEAM_ID || '';
  const currentScopeMatches = Boolean(runtimeIdentity?.available && runtimeIdentity.projectId && runtimeIdentity.teamId &&
    (!env.VERCEL_PROJECT_ID || env.VERCEL_PROJECT_ID === runtimeIdentity.projectId) &&
    (!env.VERCEL_TEAM_ID || env.VERCEL_TEAM_ID === runtimeIdentity.teamId) &&
    (!env.VERCEL_ORG_ID || env.VERCEL_ORG_ID === runtimeIdentity.teamId));
  const runtimeOidc = { available: currentScopeMatches, projectId: currentScopeMatches ? runtimeIdentity.projectId : null,
    teamId: currentScopeMatches ? runtimeIdentity.teamId : null };
  return {
    repository, baseBranch, projectId: env.DEVELOPMENT_VERCEL_PROJECT_ID || '', teamId: env.DEVELOPMENT_VERCEL_TEAM_ID || '',
    sandboxProjectId, sandboxTeamId, sandboxAuthMode: env.DEVELOPMENT_VERCEL_SANDBOX_AUTH_MODE || 'token', runtimeOidc,
    sandboxOidcScopeMatches: currentScopeMatches && runtimeIdentity.projectId === sandboxProjectId && runtimeIdentity.teamId === sandboxTeamId,
    sandboxToken: env.DEVELOPMENT_VERCEL_SANDBOX_TOKEN || '', deployToken: env.DEVELOPMENT_VERCEL_DEPLOY_TOKEN || '', githubToken: env.DEVELOPMENT_GITHUB_TOKEN || '',
    apiKey: env.OPENAI_API_KEY || '', executorApiKey: env.OPENAI_EXECUTOR_API_KEY || '', webhookSecret: env.OPENAI_DEVELOPMENT_WEBHOOK_SECRET || '',
    model: env.DEVELOPMENT_OPENAI_MODEL || '', executorVersion: env.DEVELOPMENT_CODEX_EXECUTOR_VERSION || '',
    workspaceDirectory: '/vercel/sandbox/project', queueTopic: 'studio-development', snapshotId:env.DEVELOPMENT_SANDBOX_SNAPSHOT_ID||'',
    queueConfigured: Boolean(currentScopeMatches || env.VERCEL_QUEUE_BASE_URL),
    timeoutMs: Math.min(2700000, Math.max(300000, Number(env.DEVELOPMENT_SANDBOX_TIMEOUT_MS) || 1800000)),
    turnTimeoutMs: Math.min(2400000, Math.max(60000, Number(env.DEVELOPMENT_TURN_TIMEOUT_MS) || 1200000)),
    idleSeconds: Math.min(1800, Math.max(60, Number(env.DEVELOPMENT_IDLE_SECONDS) || 300)),
    previewPort: 5173, previewMode: 'isolated',
  };
}
export function configuration(config) {
  const connections = [
    { id: 'openai', label: 'OpenAI Agents API', missing: [['OPENAI_API_KEY',config.apiKey],['OPENAI_EXECUTOR_API_KEY',config.executorApiKey],['DEVELOPMENT_OPENAI_MODEL',config.model],['DEVELOPMENT_CODEX_EXECUTOR_VERSION',config.executorVersion]].filter(([,v]) => !v).map(([k]) => k) },
    { id: 'sandbox', label: 'Vercel Sandbox', missing: [['DEVELOPMENT_VERCEL_SANDBOX_PROJECT_ID',config.sandboxProjectId],['DEVELOPMENT_VERCEL_SANDBOX_TEAM_ID',config.sandboxTeamId]].filter(([,v]) => !v).map(([k]) => k).concat(config.sandboxAuthMode === 'oidc' ? (config.sandboxOidcScopeMatches ? [] : ['Vercel OIDC con el proyecto y equipo de Sandbox configurados']) : config.sandboxAuthMode && config.sandboxAuthMode !== 'token' ? ['DEVELOPMENT_VERCEL_SANDBOX_AUTH_MODE (token u oidc)'] : config.sandboxToken ? [] : ['DEVELOPMENT_VERCEL_SANDBOX_TOKEN u OIDC']) },
    { id: 'repository', label: 'GitHub: guardar versiones', missing: config.githubToken ? [] : ['DEVELOPMENT_GITHUB_TOKEN (Contents: read/write en el repositorio configurado)'] },
    { id: 'deploy', label: 'Despliegues de Vercel', missing: [['DEVELOPMENT_VERCEL_PROJECT_ID',config.projectId],['DEVELOPMENT_VERCEL_TEAM_ID',config.teamId],['DEVELOPMENT_VERCEL_DEPLOY_TOKEN',config.deployToken]].filter(([,v]) => !v).map(([k]) => k) },
    { id: 'queue', label: 'Trabajos durables de Vercel Queues', missing: config.queueConfigured ? [] : ['Vercel OIDC y trigger de Vercel Queues'] },
  ].map(c => ({ ...c, configured: !c.missing.length, state: c.missing.length ? 'unconfigured' : 'configured', remoteVerified:false, message: c.missing.length ? `Sin configurar: ${c.missing.join(', ')}` : 'Configuración presente; acceso remoto aún sin verificar' }));
  return { configured: connections.every(c => c.configured), ready: connections.every(c => c.configured), connections, missing: connections.flatMap(c => c.missing), reasons: connections.filter(c => !c.configured).map(c => c.message), repository: config.repository, baseBranch: config.baseBranch, defaultBranch: config.baseBranch, model: config.model || 'Sin configurar', projectId: config.projectId,
    commands: { development: 'node tools/development-preview.mjs', install: 'npm ci', types: null, lint: null, tests: 'npm test', build: 'npm run build', workspace: 'npm run test:workspace' }, optionalChecks: ['workspace'] };
}
export function requireConfiguration(config, action) {
  const ids = action === 'publish' || action === 'deploy_preview' ? ['queue','deploy','repository'] : ['queue','sandbox','openai','repository'];
  const missing = configuration(config).connections.filter(c => ids.includes(c.id)).flatMap(c => c.missing);
  if (missing.length) fail(503, `Sin configurar: ${missing.join(', ')}`, 'configuration_missing');
}
