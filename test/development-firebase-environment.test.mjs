import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';
import { loadConfigFromFile } from 'vite';
import { fileURLToPath } from 'node:url';
import { demoConfig, firebaseClientEnvironment } from '../lib/studio/firebase-client-environment.mjs';

const production = Object.freeze({
  apiKey: 'AIza' + 'P'.repeat(35), projectId: 'chatbot-viproomer', authDomain: 'chatbot-viproomer.firebaseapp.com',
  appId: '1:111111111111:web:' + 'a'.repeat(22), storageBucket: 'chatbot-viproomer.firebasestorage.app',
  messagingSenderId: '111111111111', measurementId: 'G-TEST',
});
const development = Object.freeze({
  apiKey: 'AIza' + 'D'.repeat(35), projectId: 'studio-dev-fixture', authDomain: 'studio-dev-fixture.firebaseapp.com',
  appId: '1:222222222222:web:' + 'b'.repeat(22), storageBucket: 'studio-dev-fixture.firebasestorage.app',
});
const preview = config => ({ VITE_STUDIO_PREVIEW: 'isolated', ...(config === undefined ? {} : { VITE_STUDIO_FIREBASE_CONFIG: typeof config === 'string' ? config : JSON.stringify(config) }) });

test('production without the isolated flag preserves the exact existing config and ignores preview JSON', () => {
  for (const env of [{}, { VITE_STUDIO_PREVIEW: 'other', VITE_STUDIO_FIREBASE_CONFIG: '{bad json' }, { VITE_STUDIO_FIREBASE_CONFIG: JSON.stringify(development) }]) {
    const result = firebaseClientEnvironment(env, production);
    assert.equal(result.config, production);
    assert.equal(result.mode, 'production'); assert.equal(result.emulators, false); assert.equal(result.issue, null);
  }
});

test('isolated preview without JSON always stays on the demo project and emulator path', () => {
  const result = firebaseClientEnvironment(preview(), production);
  assert.deepEqual(result.config, demoConfig);
  assert.equal(result.mode, 'emulator'); assert.equal(result.emulators, true); assert.equal(result.issue, null);
  assert.notEqual(result.config.projectId, production.projectId);
});

test('the hosted panel reuses its exact existing Firebase configuration only with the explicit build opt-in', () => {
  const enabled = firebaseClientEnvironment({ ...preview(), VITE_STUDIO_USE_EXISTING_AUTH: '1' }, production);
  assert.equal(enabled.config, production); assert.equal(enabled.mode, 'existing'); assert.equal(enabled.emulators, false); assert.equal(enabled.issue, null);
  for (const flag of [undefined, '', '0', 'true', true, 1, '1 ', '01']) {
    const disabled = firebaseClientEnvironment({ ...preview(), VITE_STUDIO_USE_EXISTING_AUTH: flag }, production);
    assert.equal(disabled.mode, 'emulator'); assert.deepEqual(disabled.config, demoConfig);
  }
});

test('the sandbox marker overrides hosted-panel opt-in and any inherited Firebase JSON', () => {
  for (const config of [development, production, { private_key: 'must-not-reach-client' }]) {
    const result = firebaseClientEnvironment({ VITE_STUDIO_PREVIEW: 'sandbox', VITE_STUDIO_USE_EXISTING_AUTH: '1', VITE_STUDIO_FIREBASE_CONFIG: JSON.stringify(config) }, production);
    assert.equal(result.mode, 'emulator'); assert.equal(result.emulators, true); assert.deepEqual(result.config, demoConfig); assert.equal(result.issue, null);
  }
});

test('an explicit coherent public development config enables real dev Auth, Firestore and Storage', () => {
  const result = firebaseClientEnvironment(preview(development), production);
  assert.deepEqual(result.config, development);
  assert.notEqual(result.config, development);
  assert.equal(result.mode, 'development'); assert.equal(result.emulators, false); assert.equal(result.issue, null);
  const legacyBucket = firebaseClientEnvironment(preview({ ...development, storageBucket: `${development.projectId}.appspot.com` }), production);
  assert.equal(legacyBucket.mode, 'development');
});

test('invalid JSON, unknown or secret fields and non-Firebase keys only return sanitized issues plus safe demo config', () => {
  const privateMarker = 'SENSITIVE_FIXTURE_MUST_NOT_SURVIVE';
  for (const raw of [
    '{invalid', 'null', '[]', '"text"', ' ', privateMarker,
    JSON.stringify({ ...development, private_key: privateMarker }),
    JSON.stringify({ ...development, client_email: privateMarker }),
    JSON.stringify({ ...development, accessToken: privateMarker }),
    JSON.stringify({ ...development, measurementId: 'G-PUBLIC-BUT-NOT-ALLOWED' }),
    JSON.stringify({ ...development, apiKey: 'sk-' + privateMarker }),
    JSON.stringify({ ...development, apiKey: { secret: privateMarker } }),
    JSON.stringify({ ...development, projectId: '' }),
    JSON.stringify({ ...development, appId: 'not-a-web-app-id' }),
    JSON.stringify({ ...development, projectId: '../outside' }),
    'x'.repeat(9000),
  ]) {
    const result = firebaseClientEnvironment(preview(raw), production);
    assert.equal(result.mode, 'emulator'); assert.equal(result.emulators, true);
    assert.deepEqual(result.config, demoConfig); assert.equal(typeof result.issue, 'string');
    assert.doesNotMatch(JSON.stringify(result), new RegExp(privateMarker));
    assert.equal(Object.keys(result.config).every(key => ['apiKey', 'projectId', 'authDomain', 'appId', 'storageBucket'].includes(key)), true);
  }
});

test('production project, API key, app project number, auth domain or bucket cannot be mixed into preview', () => {
  for (const patch of [
    { projectId: production.projectId }, { apiKey: production.apiKey }, { appId: production.appId },
    { appId: '1:111111111111:web:' + 'c'.repeat(22) },
    { authDomain: production.authDomain }, { storageBucket: production.storageBucket },
    { authDomain: 'other-project.firebaseapp.com' }, { storageBucket: 'other-project.appspot.com' },
    { projectId: 'demo-agent-studio' },
  ]) {
    const result = firebaseClientEnvironment(preview({ ...development, ...patch }), production);
    assert.equal(result.mode, 'emulator'); assert.ok(result.issue); assert.deepEqual(result.config, demoConfig);
  }
});

function initializeClient(env) {
  const source = fs.readFileSync(new URL('../src/firebase.js', import.meta.url), 'utf8');
  const compiled = buildSync({ stdin: { contents: source, sourcefile: 'src/firebase.js', resolveDir: process.cwd() }, bundle: false, platform: 'node', format: 'cjs', write: false, define: { 'import.meta.env': JSON.stringify(env) }, logLevel: 'silent' });
  const calls = [], apps = [], module = { exports: {} }, require = createRequire(import.meta.url);
  const firebase = {
    initializeApp(config, name = '[DEFAULT]') { calls.push(['app', config, name]); const app = { options: config, name }; apps.push(app); return app; },
    getApp() { return apps.find(app => app.name === '[DEFAULT]'); }, getApps() { return apps; },
    getFirestore() { calls.push(['firestore']); return {}; }, initializeFirestore(_app, options) { calls.push(['firestore-emulator', options]); return {}; },
    getAuth() { return {}; }, signInAnonymously() { return Promise.resolve({ user: {} }); }, connectAuthEmulator(_auth, url) { calls.push(['auth-emulator', url]); },
    getStorage(app) { calls.push(['storage', app.options.storageBucket]); return {}; },
  };
  new Function('require', 'module', 'exports', 'location', 'console', compiled.outputFiles[0].text)(name => name.startsWith('firebase/') ? firebase : name.includes('firebase-client-environment.mjs') ? { firebaseClientEnvironment } : require(name), module, module.exports, { hostname: 'preview.fixture.vercel.app', host: 'preview.fixture.vercel.app', protocol: 'https:', origin: 'https://preview.fixture.vercel.app' }, { log() {}, error() {} });
  function initializeOperator() {
    const operator = { exports: {} }, contents = fs.readFileSync(new URL('../src/studio/operator-auth.js', import.meta.url), 'utf8');
    const compiledOperator = buildSync({ stdin: { contents, sourcefile: 'src/studio/operator-auth.js' }, bundle: false, platform: 'node', format: 'cjs', write: false, logLevel: 'silent' });
    new Function('require', 'module', 'exports', 'location', compiledOperator.outputFiles[0].text)(() => firebase, operator, operator.exports, { origin: 'https://preview.fixture.vercel.app' });
    return operator.exports.studioOperatorAuth();
  }
  return { calls, result: module.exports, initializeOperator };
}

test('the actual browser entry chooses SDK production/dev/emulator initialization without making any requests', async () => {
  const hosted = initializeClient(preview(development));
  assert.equal(hosted.calls[0][1].projectId, development.projectId);
  assert.equal(hosted.calls.some(([action]) => action.endsWith('-emulator')), false);
  assert.equal(hosted.result.firebaseEnvironmentIssue, null);
  assert.deepEqual(hosted.calls.find(([action]) => action === 'storage'), ['storage', development.storageBucket]);
  const sandbox = initializeClient(preview());
  assert.equal(sandbox.calls[0][1].projectId, demoConfig.projectId);
  assert.equal(sandbox.calls[0][1].authDomain, 'preview.fixture.vercel.app');
  assert.deepEqual(sandbox.calls.find(([action]) => action === 'auth-emulator'), ['auth-emulator', 'https://preview.fixture.vercel.app/__auth']);
  assert.equal(sandbox.calls.some(([action]) => action === 'firestore-emulator'), true);
  const invalid = initializeClient(preview({ ...development, private_key: 'do-not-expose' }));
  assert.equal(invalid.calls[0][1].projectId, demoConfig.projectId);
  assert.ok(invalid.result.firebaseEnvironmentIssue);
  const normal = initializeClient({ VITE_STUDIO_FIREBASE_CONFIG: JSON.stringify(development) });
  assert.equal(normal.calls[0][1].projectId, 'chatbot-viproomer');
  assert.equal(normal.calls.some(([action]) => action.endsWith('-emulator')), false);
  await Promise.all([hosted.result.authReady, sandbox.result.authReady, invalid.result.authReady, normal.result.authReady]);
});

test('hosted operator login uses the existing project while sandbox operator login remains on emulators', async () => {
  const hosted = initializeClient({ ...preview(), VITE_STUDIO_USE_EXISTING_AUTH: '1' }); hosted.initializeOperator();
  assert.equal(hosted.result.firebaseEnvironment.mode, 'existing');
  const operatorApp = hosted.calls.find(([action, , name]) => action === 'app' && name === 'studio-http-operator');
  assert.equal(operatorApp[1].projectId, 'chatbot-viproomer');
  assert.equal(hosted.calls.some(([action]) => action.endsWith('-emulator')), false);
  const sandbox = initializeClient({ VITE_STUDIO_PREVIEW: 'sandbox', VITE_STUDIO_USE_EXISTING_AUTH: '1', VITE_STUDIO_FIREBASE_CONFIG: JSON.stringify(development) }); sandbox.initializeOperator();
  assert.equal(sandbox.calls.filter(([action]) => action === 'auth-emulator').length, 2);
  assert.equal(sandbox.calls.find(([action, , name]) => action === 'app' && name === 'studio-http-operator')[1].projectId, demoConfig.projectId);
  await Promise.all([hosted.result.authReady, sandbox.result.authReady]);
});

async function withViteEnvironment(publicConfig, vercelEnvironment, action, { existingAuth, sandbox } = {}) {
  const names = ['VITE_STUDIO_FIREBASE_CONFIG', 'VITE_STUDIO_PREVIEW', 'VITE_STUDIO_USE_EXISTING_AUTH', 'DEVELOPMENT_ISOLATED_PREVIEW', 'VERCEL_ENV'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    process.env.VERCEL_ENV = vercelEnvironment;
    delete process.env.VITE_STUDIO_PREVIEW;
    process.env.VITE_STUDIO_FIREBASE_CONFIG = publicConfig;
    if (existingAuth === undefined) delete process.env.VITE_STUDIO_USE_EXISTING_AUTH; else process.env.VITE_STUDIO_USE_EXISTING_AUTH = existingAuth;
    if (sandbox === undefined) delete process.env.DEVELOPMENT_ISOLATED_PREVIEW; else process.env.DEVELOPMENT_ISOLATED_PREVIEW = sandbox;
    return await action();
  } finally {
    for (const name of names) { if (previous[name] == null) delete process.env[name]; else process.env[name] = previous[name]; }
  }
}

const quietLogger = messages => ({ info() {}, warn() {}, warnOnce() {}, clearScreen() {}, hasErrorLogged() { return false; }, hasWarned: false,
  error(message, options) { messages.push({ message, error: options?.error?.message }); } });

test('the actual Vite config rejects secret JSON before application bundling, even in production mode, without logging its contents', async () => {
  const marker = 'PRIVATE_CONFIG_SENTINEL_MUST_NOT_APPEAR';
  const raw = JSON.stringify({ ...development, private_key: marker });
  const messages = [];
  // Official loadConfigFromFile fifth parameter is Logger. Do not print an
  // expected error (or accidentally forward an input-containing error cause).
  await withViteEnvironment(raw, 'production', async () => {
    // Only load/validate configuration; no build(), server or output bundle runs.
    await assert.rejects(loadConfigFromFile({ command: 'build', mode: 'production' }, fileURLToPath(new URL('../vite.config.js', import.meta.url)), process.cwd(), 'silent', quietLogger(messages)), error => {
      assert.match(error.message, /VITE_STUDIO_FIREBASE_CONFIG/u);
      assert.equal(error.message.includes(marker), false);
      assert.equal(error.message.includes(raw), false);
      assert.equal(String(error.stack).includes(marker), false);
      return true;
    });
    assert.equal(JSON.stringify(messages).includes(marker), false);
    assert.equal(JSON.stringify(messages).includes(raw), false);
  });
});

test('the actual Vite config accepts the five-field public development JSON and forces preview isolation', async () => {
  await withViteEnvironment(JSON.stringify(development), 'preview', async () => {
    const messages = [];
    const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, fileURLToPath(new URL('../vite.config.js', import.meta.url)), process.cwd(), 'silent', quietLogger(messages));
    assert.ok(loaded?.config);
    assert.equal(loaded.config.define['import.meta.env.VITE_STUDIO_PREVIEW'], JSON.stringify('isolated'));
    assert.equal(loaded.config.build.outDir, 'dist');
    assert.deepEqual(messages, []);
  });
});

test('the hosted Vercel panel build exposes only the explicit existing-auth opt-in', async () => {
  await withViteEnvironment('', 'preview', async () => {
    const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, fileURLToPath(new URL('../vite.config.js', import.meta.url)), process.cwd(), 'silent', quietLogger([]));
    const define = loaded.config.define;
    assert.equal(define['import.meta.env.VITE_STUDIO_PREVIEW'], JSON.stringify('isolated'));
    assert.equal(define['import.meta.env.VITE_STUDIO_USE_EXISTING_AUTH'], JSON.stringify('1'));
    const selected = firebaseClientEnvironment({ VITE_STUDIO_PREVIEW: JSON.parse(define['import.meta.env.VITE_STUDIO_PREVIEW']), VITE_STUDIO_USE_EXISTING_AUTH: JSON.parse(define['import.meta.env.VITE_STUDIO_USE_EXISTING_AUTH']) }, production);
    assert.equal(selected.config, production); assert.equal(selected.emulators, false);
  }, { existingAuth: '1' });
});

test('the actual sandbox Vite build strips inherited hosted auth and public config before client bundling', async () => {
  const marker = 'INHERITED_CONFIG_MUST_NOT_REACH_SANDBOX';
  await withViteEnvironment(JSON.stringify({ private_key: marker }), 'preview', async () => {
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, fileURLToPath(new URL('../vite.config.js', import.meta.url)), process.cwd(), 'silent', quietLogger([]));
    const define = loaded.config.define;
    assert.equal(define['import.meta.env.VITE_STUDIO_PREVIEW'], JSON.stringify('sandbox'));
    assert.equal(define['import.meta.env.VITE_STUDIO_USE_EXISTING_AUTH'], JSON.stringify('0'));
    assert.equal(define['import.meta.env.VITE_STUDIO_FIREBASE_CONFIG'], JSON.stringify(''));
    assert.equal(JSON.stringify(define).includes(marker), false);
    const env = Object.fromEntries(Object.entries(define).map(([key, value]) => [key.replace('import.meta.env.', ''), JSON.parse(value)]));
    assert.deepEqual(firebaseClientEnvironment(env, production).config, demoConfig);
  }, { existingAuth: '1', sandbox: '1' });
});
