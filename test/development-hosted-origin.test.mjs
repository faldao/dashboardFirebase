import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as apps from 'firebase-admin/app';
import { hostedDevelopmentOrigin, hostedDevelopmentOrigins, withHostedDevelopmentOrigin, developmentAdminOrigin } from '../lib/studio/hosted-development-origin.mjs';
import { authenticateDevelopment, loadDevelopmentServices } from '../lib/development/server.mjs';

const HOST = 'studio-fixture-123-owner.vercel.app', ORIGIN = `https://${HOST}`;
const hosted = { VERCEL_ENV: 'preview', VITE_STUDIO_USE_EXISTING_AUTH: '1', VERCEL_URL: HOST };
const ALIAS = 'https://viproomer-desarrollo.vercel.app';
const originals = ['https://original.example.test', 'https://backend.example.test'];

test('only the exact hosted preview opt-in adds its own Vercel deployment origin', () => {
  assert.equal(hostedDevelopmentOrigin(hosted), ORIGIN);
  for (const patch of [{ VERCEL_ENV: 'production' }, { VERCEL_ENV: 'development' }, { VERCEL_ENV: undefined }, { VITE_STUDIO_USE_EXISTING_AUTH: '0' }, { VITE_STUDIO_USE_EXISTING_AUTH: 'true' }, { VITE_STUDIO_USE_EXISTING_AUTH: true }, { DEVELOPMENT_ISOLATED_PREVIEW: '1' }]) {
    assert.equal(hostedDevelopmentOrigin({ ...hosted, ...patch }), null);
    assert.deepEqual([...withHostedDevelopmentOrigin(originals, { ...hosted, ...patch })], originals);
  }
});

test('Vercel URL must be an exact bare canonical hostname, never a URL or header-derived value', () => {
  for (const host of [undefined, '', 'vercel.app', 'other.example.test', 'test.vercel.app.attacker.test', 'test.vercel.app.', 'https://test.vercel.app', 'test.vercel.app/path', 'test.vercel.app:443', 'user@test.vercel.app', 'test.vercel.app?x=1', 'test.vercel.app#x', ' test.vercel.app', 'test.vercel.app\n', '-test.vercel.app', 'test-.vercel.app', 'foo.bar.vercel.app', `${'x'.repeat(64)}.vercel.app`, 'test%2evercel.app']) assert.equal(hostedDevelopmentOrigin({ ...hosted, VERCEL_URL: host }), null, String(host));
  assert.equal(hostedDevelopmentOrigin({ ...hosted, headers: { origin: 'https://attacker.test', host: 'attacker.test', 'x-forwarded-host': 'attacker.test' } }), ORIGIN);
});

test('original origins are preserved in order and the supplied collection is never mutated', () => {
  const existing = new Set(originals), next = withHostedDevelopmentOrigin(existing, hosted);
  assert.deepEqual([...existing], originals); assert.notEqual(next, existing);
  assert.deepEqual([...next], [...originals, ORIGIN]);
  assert.deepEqual([...withHostedDevelopmentOrigin(next, hosted)], [...originals, ORIGIN]);
});

test('iframe parent uses the deployment origin only when it belongs to the authorized set', () => {
  const base = { allowedOrigins: withHostedDevelopmentOrigin(originals, hosted), internalOrigin: originals[1] };
  assert.equal(developmentAdminOrigin(base, hosted), ORIGIN);
  assert.equal(developmentAdminOrigin(base, { ...hosted, VERCEL_ENV: 'production' }), originals[0]);
  assert.equal(developmentAdminOrigin({ ...base, allowedOrigins: new Set(originals) }, hosted), originals[0]);
  assert.equal(developmentAdminOrigin({ allowedOrigins: new Set([originals[1]]), internalOrigin: originals[1] }, {}), originals[1]);
});

test('an explicit strict Vercel alias is added beside the deployment and preferred for iframe framing', () => {
  const env = { ...hosted, STUDIO_DEVELOPMENT_ADMIN_ORIGIN: ALIAS }, allowedOrigins = withHostedDevelopmentOrigin(originals, env);
  assert.deepEqual([...allowedOrigins], [...originals, ORIGIN, ALIAS]);
  assert.deepEqual(hostedDevelopmentOrigins(env), [ORIGIN, ALIAS]);
  assert.equal(developmentAdminOrigin({ allowedOrigins, internalOrigin: originals[1] }, env), ALIAS);
  for (const patch of [{ VERCEL_ENV: 'production' }, { VITE_STUDIO_USE_EXISTING_AUTH: '0' }, { DEVELOPMENT_ISOLATED_PREVIEW: '1' }]) {
    assert.deepEqual([...withHostedDevelopmentOrigin(originals, { ...env, ...patch })], originals);
    assert.equal(developmentAdminOrigin({ allowedOrigins: new Set(originals), internalOrigin: originals[1] }, { ...env, ...patch }), originals[0]);
  }
});

test('alias rejects credentials, explicit ports, path, query, fragment, non-Vercel hosts and whitespace', () => {
  for (const value of ['http://alias.vercel.app', 'https://alias.vercel.app/', 'https://alias.vercel.app:443', 'https://user@alias.vercel.app', 'https://user:pass@alias.vercel.app', 'https://alias.vercel.app/path', 'https://alias.vercel.app?x=1', 'https://alias.vercel.app#x', 'https://alias.vercel.app.attacker.test', 'https://*.vercel.app', 'https://alias.example.test', ' https://alias.vercel.app', 'https://alias.vercel.app\n']) {
    const env = { ...hosted, STUDIO_DEVELOPMENT_ADMIN_ORIGIN: value };
    assert.deepEqual(hostedDevelopmentOrigins(env), [ORIGIN], value);
    assert.equal(developmentAdminOrigin({ allowedOrigins: withHostedDevelopmentOrigin(originals, env), internalOrigin: originals[1] }, env), ORIGIN);
  }
});

test('authenticated development requests accept only authorized origins, independent of host headers', async () => {
  const services = { allowedOrigins: withHostedDevelopmentOrigin(originals, hosted), uids: new Set(['operator']), auth: { async verifyIdToken(token, revoked) { assert.equal(token, 'synthetic-operator-token'); assert.equal(revoked, true); return { uid: 'operator', firebase: { sign_in_provider: 'password' } }; } } };
  assert.equal(await authenticateDevelopment({ headers: { authorization: 'Bearer synthetic-operator-token', origin: ORIGIN } }, services), 'operator');
  await assert.rejects(authenticateDevelopment({ headers: { authorization: 'Bearer synthetic-operator-token', origin: 'https://attacker.test', host: HOST, 'x-forwarded-host': HOST } }, services), { status: 403 });
  await assert.rejects(authenticateDevelopment({ headers: { authorization: 'Bearer synthetic-operator-token', origin: ORIGIN } }, { ...services, allowedOrigins: withHostedDevelopmentOrigin(originals, { ...hosted, VERCEL_ENV: 'production' }) }), { status: 403 });
});

const envKeys = ['VERCEL_ENV', 'VERCEL_URL', 'VITE_STUDIO_USE_EXISTING_AUTH', 'STUDIO_DEVELOPMENT_ADMIN_ORIGIN', 'DEVELOPMENT_ISOLATED_PREVIEW', 'FIREBASE_SERVICE_ACCOUNT_JSON', 'STUDIO_HTTP_OPERATOR_UIDS', 'STUDIO_HTTP_CREDENTIAL_KEY_B64', 'STUDIO_HTTP_ALLOWED_ORIGINS', 'STUDIO_HTTP_INTERNAL_ORIGIN'];
async function withEnvironment(patch, action) {
  const previous = Object.fromEntries(envKeys.map(name => [name, process.env[name]]));
  for (const name of envKeys) { if (patch[name] == null) delete process.env[name]; else process.env[name] = patch[name]; }
  try { return await action(); } finally { for (const name of envKeys) { if (previous[name] == null) delete process.env[name]; else process.env[name] = previous[name]; } }
}
const privateFixture = { ...hosted, FIREBASE_SERVICE_ACCOUNT_JSON: '{}', STUDIO_HTTP_OPERATOR_UIDS: 'operator', STUDIO_HTTP_CREDENTIAL_KEY_B64: Buffer.alloc(32, 9).toString('base64'), STUDIO_HTTP_ALLOWED_ORIGINS: originals.join(','), STUDIO_HTTP_INTERNAL_ORIGIN: originals[1] };

test('real service loaders retain the original allowlist and choose the same hosted iframe origin without a remote call', async () => {
  // SDK initialization only: the existing fixture app prevents certificate parsing;
  // no Auth/Firestore method, provider request or queue send is executed.
  const app = apps.initializeApp({ projectId: 'hosted-origin-fixture' }, 'studio-http-operator');
  try {
    await withEnvironment({ ...privateFixture, STUDIO_DEVELOPMENT_ADMIN_ORIGIN: ALIAS }, async () => {
      const module = await import(`../lib/studio/agents-server.mjs?hosted-test=${randomUUID()}`);
      const services = await module.loadAgentServices();
      assert.deepEqual([...services.allowedOrigins], [...originals, ORIGIN, ALIAS]);
      assert.equal(services.internalOrigin, originals[1]); assert.equal(process.env.STUDIO_HTTP_ALLOWED_ORIGINS, originals.join(','));
      assert.equal(services.auth.app, app);
      const development = await loadDevelopmentServices();
      assert.deepEqual([...development.allowedOrigins], [...originals, ORIGIN, ALIAS]); assert.equal(development.config.adminOrigin, ALIAS);
      process.env.VERCEL_URL = 'another-deployment.vercel.app';
      await assert.rejects(module.loadAgentServices(), error => error.status === 503 && /cambió de entorno/u.test(error.message));
    });
  } finally { await apps.deleteApp(app); }
});

test('the deployment origin cannot substitute for missing or malformed original private origins', async () => {
  for (const value of ['', 'https://original.example.test,not-an-origin']) {
    await withEnvironment({ ...privateFixture, STUDIO_HTTP_ALLOWED_ORIGINS: value }, async () => {
      const module = await import(`../lib/studio/agents-server.mjs?invalid-origin-test=${randomUUID()}`);
      await assert.rejects(module.loadAgentServices(), { status: 503 });
    });
  }
});
