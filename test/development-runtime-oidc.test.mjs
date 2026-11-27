import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { readVercelRuntimeIdentity } from '../lib/development/vercel-runtime-identity.mjs';
import { developmentRequestConfig } from '../lib/development/server.mjs';
import { configuration, requireConfiguration } from '../lib/development/config.mjs';

const CONTEXT = Symbol.for('@vercel/request-context');
const PROJECT = 'prj_oidc_fixture', TEAM = 'team_oidc_fixture';
const env = {
  DEVELOPMENT_VERCEL_SANDBOX_AUTH_MODE: 'oidc',
  DEVELOPMENT_VERCEL_SANDBOX_PROJECT_ID: PROJECT, DEVELOPMENT_VERCEL_SANDBOX_TEAM_ID: TEAM,
  DEVELOPMENT_VERCEL_PROJECT_ID: PROJECT, DEVELOPMENT_VERCEL_TEAM_ID: TEAM,
  OPENAI_API_KEY: 'fixture-backend-only', OPENAI_EXECUTOR_API_KEY: 'fixture-executor-only',
  DEVELOPMENT_OPENAI_MODEL: 'fixture-model', DEVELOPMENT_CODEX_EXECUTOR_VERSION: '0.174.0-alpha.8',
  DEVELOPMENT_GITHUB_TOKEN: 'fixture-git-only', DEVELOPMENT_VERCEL_DEPLOY_TOKEN: 'fixture-deploy-only',
};
function jwt(claims = {}) {
  return `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ project_id: PROJECT, owner_id: TEAM, exp: Math.floor(Date.now() / 1000) + 600, ...claims })).toString('base64url')}.signature_fixture_never_log`;
}
function fixture(t) {
  const previousContext = Object.getOwnPropertyDescriptor(globalThis, CONTEXT), previousToken = process.env.VERCEL_OIDC_TOKEN;
  const contexts = new AsyncLocalStorage();
  Object.defineProperty(globalThis, CONTEXT, { configurable: true, value: { get: () => contexts.getStore() ?? {} } });
  delete process.env.VERCEL_OIDC_TOKEN;
  t.after(() => {
    if (previousContext) Object.defineProperty(globalThis, CONTEXT, previousContext); else delete globalThis[CONTEXT];
    if (previousToken === undefined) delete process.env.VERCEL_OIDC_TOKEN; else process.env.VERCEL_OIDC_TOKEN = previousToken;
    contexts.disable();
  });
  return { run: (token, fn) => contexts.run({ headers: { 'x-vercel-oidc-token': token } }, fn) };
}
const connection = (config, id) => configuration(config).connections.find(value => value.id === id);

test('Functions OIDC desde contexto oficial habilita diagnóstico sin env token ni system IDs', t => {
  const context = fixture(t), token = jwt();
  context.run(token, () => {
    const config = developmentRequestConfig(env), diagnostics = configuration(config);
    assert.deepEqual(config.runtimeOidc, { available: true, projectId: PROJECT, teamId: TEAM });
    assert.equal(config.sandboxOidcScopeMatches, true);
    assert.equal(diagnostics.ready, true);
    assert.ok(diagnostics.connections.every(value => value.remoteVerified === false));
    assert.doesNotThrow(() => requireConfiguration(config, 'create'));
    assert.equal(JSON.stringify({ config, diagnostics }).includes(token), false);
    assert.equal(JSON.stringify(config).includes('signature_fixture_never_log'), false);
  });
  assert.equal(developmentRequestConfig(env).queueConfigured, false, 'la identidad no se conserva al terminar la solicitud');
});

test('accessor oficial conserva fallback env local y prioriza contexto de la solicitud', t => {
  const context = fixture(t);
  process.env.VERCEL_OIDC_TOKEN = jwt();
  assert.equal(configuration(developmentRequestConfig(env)).ready, true);
  context.run(jwt({ project_id: 'prj_another_request' }), () => {
    const config = developmentRequestConfig(env);
    assert.equal(config.runtimeOidc.projectId, 'prj_another_request');
    assert.equal(connection(config, 'sandbox').configured, false, 'no usa el token env para eludir el scope del request');
  });
});

test('ausente, malformed, expirado y claims incompletos nunca habilitan Sandbox ni Queues', t => {
  const context = fixture(t);
  for (const token of [undefined, 'not-a-jwt', 'a.!.c', jwt({ exp: 0 }), jwt({ exp: '9999999999' }), jwt({ owner_id: null }), jwt({ project_id: '' }), jwt({ nbf: Math.floor(Date.now() / 1000) + 600 })]) {
    context.run(token, () => {
      const config = developmentRequestConfig(env);
      assert.equal(config.runtimeOidc.available, false);
      assert.equal(connection(config, 'sandbox').configured, false);
      assert.equal(connection(config, 'queue').configured, false);
      assert.throws(() => requireConfiguration(config, 'create'), { code: 'configuration_missing' });
    });
  }
});

test('scope Sandbox debe coincidir exactamente con project_id y owner_id del token', t => {
  const context = fixture(t);
  for (const claims of [{ project_id: 'prj_wrong' }, { owner_id: 'team_wrong' }]) context.run(jwt(claims), () => {
    const config = developmentRequestConfig(env);
    assert.equal(config.sandboxOidcScopeMatches, false);
    assert.equal(connection(config, 'sandbox').configured, false);
    assert.throws(() => requireConfiguration(config, 'create'), { code: 'configuration_missing' });
  });
});

test('system project/team/org presentes que contradigan claims bloquean OIDC sin fallback PAT', t => {
  const context = fixture(t);
  context.run(jwt(), () => {
    for (const key of ['VERCEL_PROJECT_ID', 'VERCEL_TEAM_ID', 'VERCEL_ORG_ID']) {
      const config = developmentRequestConfig({ ...env, [key]: 'wrong_scope', DEVELOPMENT_VERCEL_SANDBOX_TOKEN: 'fixture-pat-ignored-in-oidc-mode' });
      assert.equal(config.runtimeOidc.available, false);
      assert.equal(config.sandboxOidcScopeMatches, false);
      assert.equal(config.queueConfigured, false);
      assert.equal(connection(config, 'sandbox').configured, false);
    }
    assert.equal(configuration(developmentRequestConfig({ ...env, VERCEL_PROJECT_ID: PROJECT, VERCEL_TEAM_ID: TEAM, VERCEL_ORG_ID: TEAM })).ready, true);
  });
});

test('dos solicitudes concurrentes resuelven identidades separadas con el SDK real, sin caché', async t => {
  const context = fixture(t);
  const results = await Promise.all([['a', 8], ['b', 1]].map(([suffix, wait]) => {
    const projectId = `prj_${suffix}`, teamId = `team_${suffix}`;
    return context.run(jwt({ project_id: projectId, owner_id: teamId }), async () => {
      const requestEnv = { ...env, DEVELOPMENT_VERCEL_SANDBOX_PROJECT_ID: projectId, DEVELOPMENT_VERCEL_SANDBOX_TEAM_ID: teamId };
      const before = developmentRequestConfig(requestEnv);
      await delay(wait);
      const after = developmentRequestConfig(requestEnv);
      assert.deepEqual(after.runtimeOidc, before.runtimeOidc);
      assert.equal(after.sandboxOidcScopeMatches, true);
      return after.runtimeOidc;
    });
  }));
  assert.deepEqual(results.map(value => value.projectId), ['prj_a', 'prj_b']);
});

test('headers del caller no son fuente OIDC y errores del accessor nunca salen en logs/diagnóstico', t => {
  fixture(t);
  const token = jwt();
  assert.equal(readVercelRuntimeIdentity({ headers: { 'x-vercel-oidc-token': token }, request: { headers: { 'x-vercel-oidc-token': token } } }).available, false);
  assert.equal(developmentRequestConfig({ ...env, headers: { 'x-vercel-oidc-token': token }, VERCEL_OIDC_TOKEN: token }).runtimeOidc.available, false);
  const lines = [], originals = Object.fromEntries(['log', 'warn', 'error'].map(key => [key, console[key]]));
  try {
    for (const key of Object.keys(originals)) console[key] = (...values) => lines.push(values);
    Object.defineProperty(globalThis, CONTEXT, { configurable: true, value: { get: () => { throw Error(token); } } });
    assert.deepEqual(readVercelRuntimeIdentity(), { available: false, projectId: null, teamId: null, reason: 'oidc_unavailable' });
    assert.equal(JSON.stringify(configuration(developmentRequestConfig(env))).includes(token), false);
    assert.deepEqual(lines, []);
  } finally { for (const [key, fn] of Object.entries(originals)) console[key] = fn; }
});

test('modo token sigue requiriendo su PAT; cola local explícita conserva configuración sin OIDC', t => {
  const context = fixture(t);
  const tokenMode = { ...env, DEVELOPMENT_VERCEL_SANDBOX_AUTH_MODE: 'token', VERCEL_QUEUE_BASE_URL: 'http://127.0.0.1:4000' };
  assert.equal(connection(developmentRequestConfig({ ...tokenMode, DEVELOPMENT_VERCEL_SANDBOX_TOKEN: 'fixture-pat' }), 'sandbox').configured, true);
  assert.equal(connection(developmentRequestConfig(tokenMode), 'queue').configured, true);
  context.run(jwt(), () => assert.equal(connection(developmentRequestConfig(tokenMode), 'sandbox').configured, false, 'no promete OIDC si el provider está configurado en modo token'));
});
