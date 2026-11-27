import assert from 'node:assert/strict';
import test from 'node:test';
import * as apps from 'firebase-admin/app';
import { getIsolatedPreviewAdminApp, isolatedPreviewEnabled, ISOLATED_PREVIEW_APP_NAME, ISOLATED_PREVIEW_PROJECT } from '../lib/studio/isolated-preview.mjs';
import { loadStudioHttpServices } from '../api/studio-http.mjs';
import { loadConversationServices } from '../api/conversations.mjs';
import { loadAgentServices } from '../lib/studio/agents-server.mjs';

const preview = {
  DEVELOPMENT_ISOLATED_PREVIEW: '1',
  GCLOUD_PROJECT: 'demo-agent-studio',
  FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
};
const environmentKeys = [...Object.keys(preview), 'GOOGLE_CLOUD_PROJECT', 'FIREBASE_SERVICE_ACCOUNT_JSON', 'STUDIO_HTTP_OPERATOR_UIDS', 'STUDIO_HTTP_ALLOWED_ORIGINS', 'STUDIO_HTTP_INTERNAL_ORIGIN', 'STUDIO_HTTP_CREDENTIAL_KEY_B64', 'RESERVATION_IDENTIFICATION_TOKEN'];

async function withEnvironment(values, fn) {
  const previous = Object.fromEntries(environmentKeys.map(key => [key, process.env[key]]));
  for (const key of environmentKeys) {
    if (values[key] == null) delete process.env[key];
    else process.env[key] = values[key];
  }
  try { return await fn(); }
  finally {
    for (const key of environmentKeys) {
      if (previous[key] == null) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

test('credential-free mode requires the exact isolated flag, demo project and loopback emulators', () => {
  assert.equal(isolatedPreviewEnabled(preview), true);
  assert.equal(isolatedPreviewEnabled({ ...preview, DEVELOPMENT_ISOLATED_PREVIEW: undefined }), false);
  assert.equal(isolatedPreviewEnabled({ ...preview, DEVELOPMENT_ISOLATED_PREVIEW: 'true' }), false);
  for (const patch of [
    { GCLOUD_PROJECT: 'chatbot-viproomer' },
    { GCLOUD_PROJECT: undefined },
    { FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099' },
    { FIREBASE_AUTH_EMULATOR_HOST: 'example.com:9099' },
    { FIRESTORE_EMULATOR_HOST: undefined },
    { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8081' },
    { GOOGLE_CLOUD_PROJECT: 'chatbot-viproomer' },
    { FIREBASE_SERVICE_ACCOUNT_JSON: '{"project_id":"chatbot-viproomer"}' },
  ]) assert.throws(() => isolatedPreviewEnabled({ ...preview, ...patch }), { status: 503 });
});

test('normal loaders still require their existing server credentials and partial preview cannot bypass them', async () => {
  for (const values of [{}, { ...preview, DEVELOPMENT_ISOLATED_PREVIEW: undefined }, { ...preview, GCLOUD_PROJECT: 'chatbot-viproomer' }]) {
    await withEnvironment({ ...values, STUDIO_HTTP_OPERATOR_UIDS: 'preview-operator', STUDIO_HTTP_ALLOWED_ORIGINS: 'https://preview.example.com', STUDIO_HTTP_INTERNAL_ORIGIN: 'https://preview.example.com', STUDIO_HTTP_CREDENTIAL_KEY_B64: Buffer.alloc(32, 1).toString('base64') }, async () => {
      await assert.rejects(loadStudioHttpServices(), { status: 503 });
      await assert.rejects(loadConversationServices(), { status: 503 });
    });
  }
});

test('an existing app with the isolated name and a different project is never reused', async () => {
  const conflicting = apps.initializeApp({ projectId: 'different-project' }, ISOLATED_PREVIEW_APP_NAME);
  try { assert.throws(() => getIsolatedPreviewAdminApp(apps, preview), { status: 503 }); }
  finally { await apps.deleteApp(conflicting); }
});

test('all core loaders use the same real Admin demo app without certificate or WhatsApp credential', async () => {
  // SDK initialization only: no Auth/Firestore requests or emulator writes here.
  const normalApp = apps.initializeApp({ projectId: 'chatbot-viproomer' }, 'studio-http-operator');
  await withEnvironment({ ...preview,
    STUDIO_HTTP_OPERATOR_UIDS: 'preview-operator',
    STUDIO_HTTP_ALLOWED_ORIGINS: 'https://preview.example.com',
    STUDIO_HTTP_INTERNAL_ORIGIN: 'https://preview.example.com',
    STUDIO_HTTP_CREDENTIAL_KEY_B64: Buffer.alloc(32, 2).toString('base64'),
    RESERVATION_IDENTIFICATION_TOKEN: 'test-token-must-not-be-used-by-preview',
  }, async () => {
    const http = await loadStudioHttpServices();
    const conversations = await loadConversationServices();
    const agents = await loadAgentServices();
    assert.equal(http.auth.app.name, ISOLATED_PREVIEW_APP_NAME);
    assert.equal(http.auth.app.options.projectId, ISOLATED_PREVIEW_PROJECT);
    assert.equal(http.auth.app, conversations.auth.app);
    assert.equal(http.auth.app, agents.auth.app);
    assert.notEqual(http.auth.app, normalApp);
    assert.equal(normalApp.options.projectId, 'chatbot-viproomer');
    assert.equal(http.ensureManagedCredential, undefined);
    assert.equal(conversations.backendToken, undefined);
    assert.ok(http.credentials);
    assert.ok(http.mobileTests);
    assert.ok(conversations.simulations);
    assert.ok(conversations.agentRuntimes);
    assert.ok(agents.database);
  });
  await apps.deleteApp(normalApp);
});

test('cached agent services never cross between preview and production after an environment change', async () => {
  await withEnvironment({}, async () => {
    await assert.rejects(loadAgentServices(), error => error.status === 503 && /cambió de entorno/u.test(error.message));
  });
  const isolated = apps.getApps().find(app => app.name === ISOLATED_PREVIEW_APP_NAME);
  if (isolated) await apps.deleteApp(isolated);
});
