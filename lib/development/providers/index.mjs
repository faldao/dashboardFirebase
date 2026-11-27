export { DevelopmentProviderError } from './common.mjs';
export { createOpenAIAgentsProvider, isRootTerminalEvent, selfHostedEnvironment } from './openai-agents.mjs';
export { createVercelSandboxProvider } from './vercel-sandbox.mjs';

import { createOpenAIAgentsProvider } from './openai-agents.mjs';
import { createVercelSandboxProvider } from './vercel-sandbox.mjs';

/** Read only explicitly named server config; never inspect CLI/deployment tokens. */
export function createDevelopmentProvidersFromEnvironment(env = process.env) {
  const workspaceDirectory = env.DEVELOPMENT_WORKSPACE_DIRECTORY || '/vercel/sandbox';
  return {
    agents: createOpenAIAgentsProvider({ apiKey: env.OPENAI_API_KEY, model: env.DEVELOPMENT_OPENAI_MODEL, workspaceDirectory }),
    sandbox: createVercelSandboxProvider({
      token: env.DEVELOPMENT_VERCEL_SANDBOX_TOKEN,
      teamId: env.DEVELOPMENT_VERCEL_SANDBOX_TEAM_ID,
      projectId: env.DEVELOPMENT_VERCEL_SANDBOX_PROJECT_ID,
      authMode: env.DEVELOPMENT_VERCEL_SANDBOX_AUTH_MODE || 'token',
      oidcProjectId: env.VERCEL_PROJECT_ID,
      oidcTeamId: env.VERCEL_TEAM_ID ?? env.VERCEL_ORG_ID,
      executorApiKey: env.OPENAI_EXECUTOR_API_KEY,
      mainApiKey: env.OPENAI_API_KEY,
      workspaceDirectory,
      repository: env.DEVELOPMENT_REPOSITORY || 'faldao/dashboardFirebase',
      plan: env.DEVELOPMENT_VERCEL_SANDBOX_PLAN || 'hobby',
      ...(env.DEVELOPMENT_SANDBOX_TIMEOUT_MS ? { timeoutMs: Number(env.DEVELOPMENT_SANDBOX_TIMEOUT_MS) } : {}),
      ...(env.DEVELOPMENT_SANDBOX_IDLE_GRACE_MS ? { idleGraceMs: Number(env.DEVELOPMENT_SANDBOX_IDLE_GRACE_MS) } : {}),
      ...(env.DEVELOPMENT_CODEX_EXECUTOR_VERSION ? { executorPackage: `@openai/codex@${env.DEVELOPMENT_CODEX_EXECUTOR_VERSION}` } : {}),
    }),
  };
}
