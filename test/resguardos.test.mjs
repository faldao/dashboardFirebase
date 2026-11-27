import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';

let createResguardoStore, MAX_RESGUARDO_BYTES, createStudioHttpHandler;
try {
  ({ createResguardoStore, MAX_RESGUARDO_BYTES } = await import('../lib/studio/resguardos.mjs'));
  ({ createStudioHttpHandler } = await import('../api/studio-http.mjs'));
} catch (error) {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  const root = new URL('../../../../', import.meta.url);
  const helper = (await fs.readFile(new URL('../lib/studio/resguardos.mjs', import.meta.url), 'utf8')).replace("from './http-api-secrets.mjs'", `from ${JSON.stringify(new URL('lib/studio/http-api-secrets.mjs', root).href)}`);
  const helperUrl = 'data:text/javascript;base64,' + Buffer.from(helper).toString('base64');
  ({ createResguardoStore, MAX_RESGUARDO_BYTES } = await import(helperUrl));
  const endpoint = (await fs.readFile(new URL('../api/studio-http.mjs', import.meta.url), 'utf8')).replace(/from (["'])(\.\.[^"']+)\1/gu, (_all, _quote, relative) => `from ${JSON.stringify(relative === '../lib/studio/resguardos.mjs' ? helperUrl : new URL(relative, new URL('api/studio-http.mjs', root)).href)}`);
  ({ createStudioHttpHandler } = await import('data:text/javascript;base64,' + Buffer.from(endpoint).toString('base64')));
}

const KEY = Buffer.alloc(32, 49);
const OWNER = 'operator';
const WORKSPACE = {
  flows: [{ id: 'flow-one', name: 'Flujo original', steps: [{ id: 's1', type: 'whatsapp', message: 'Hola' }], versions: [{ id: 'v1', snapshot: { name: 'Primera versión', steps: [{ id: 's1' }] } }], productionVersion: 'v1', variables: [{ name: 'nombre', initialValue: 'Ale' }], apis: [{ id: 'exclusive', request: { url: 'https://api.example.com', credentialId: 'existing-reference', authType: 'bearer' } }] }],
  genericApis: [{ id: 'generic', request: { url: 'https://api.example.com/another', credentialId: 'existing-reference', authType: 'bearer' } }], customMetadata: { preserved: true },
};
const PROMPTS = [{ id: 'HANDLER0', texto: { contenido: 'Contenido privado de referencia' }, _studioHistory: [{ revision: 1, value: { texto: 'Antecedente privado' } }] }];

function fixture({ prompts = PROMPTS } = {}) {
  const records = new Map(), commits = [];
  function ref(path) { return { path, id: path.split('/').at(-1), collection: name => ({ doc: id => ref(`${path}/${name}/${id}`) }), get: async () => snapshot(path) }; }
  function snapshot(path) { return { id: path.split('/').at(-1), exists: records.has(path), data: () => structuredClone(records.get(path)) }; }
  const firestore = {
    getAll: async (...references) => references.map(item => snapshot(item.path)),
    batch() {
      const pending = [];
      return { create(reference, data) { pending.push([reference.path, structuredClone(data)]); }, async commit() {
        if (pending.some(([path]) => records.has(path))) throw new Error('Already exists');
        for (const [path, value] of pending) records.set(path, value);
        commits.push(pending.map(([path]) => path));
      } };
    },
  };
  const collection = { firestore, doc: id => ref(`studio_resguardos/${id}`), where(field, operator, value) {
    assert.equal(field, 'owner'); assert.equal(operator, '==');
    return { limit(number) { assert.equal(number, 100); return { get: async () => ({ docs: [...records].filter(([path, entry]) => path.split('/').length === 2 && entry.owner === value).slice(0, number).map(([path]) => snapshot(path)) }) }; } };
  } };
  let reads = 0;
  const store = createResguardoStore(collection, KEY, { now: () => 1795176000000, loadPrompts: async () => { reads++; return structuredClone(prompts); } });
  return { store, records, commits, get promptReads() { return reads; } };
}

test('resguarda workspace completo, versiones, APIs, metadatos y prompts con historial, cifrados sin vencimiento', async () => {
  const subject = fixture(), before = structuredClone(WORKSPACE);
  const meta = await subject.store.create({ nombre: 'Antes del rediseño', workspace: WORKSPACE, manifiesto: { deployment: 'dpl_fixture', archivos: [{ path: 'lib/core.mjs', sha256: 'fixture-hash' }] } }, OWNER);
  assert.deepEqual(WORKSPACE, before);
  assert.equal(meta.flujos, 1); assert.equal(meta.versiones, 1); assert.equal(meta.prompts, 1);
  assert.equal(subject.commits.length, 1);
  assert.doesNotMatch(JSON.stringify([...subject.records]), /Flujo original|Contenido privado|Antecedente privado|expiresAt|credentialId|Primera versión/);
  const loaded = await subject.store.load(meta.id, OWNER);
  assert.deepEqual(loaded.workspace, WORKSPACE); assert.deepEqual(loaded.prompts, PROMPTS);
  assert.equal(loaded.manifiesto.deployment, 'dpl_fixture');
  assert.equal(subject.promptReads, 1);
});

test('las partes conservan el contenido grande dentro del límite y se crean atómicamente', async () => {
  const subject = fixture(), workspace = { ...WORKSPACE, filler: 'x'.repeat(900000) };
  const meta = await subject.store.create({ nombre: 'Grande', workspace }, OWNER);
  assert.ok(meta.partes >= 3);
  assert.equal(subject.commits[0].length, meta.partes + 1);
  assert.ok([...subject.records].filter(([path]) => path.includes('/partes/')).every(([, part]) => part.ciphertext.length <= 384 * 1024));
  assert.deepEqual((await subject.store.load(meta.id, OWNER)).workspace, workspace);
});

test('lista sólo metadatos propios y cada creación es una copia nueva que no pisa anteriores', async () => {
  const subject = fixture();
  const first = await subject.store.create({ nombre: 'Antes', workspace: WORKSPACE }, OWNER);
  const serialized = JSON.stringify(subject.records.get(`studio_resguardos/${first.id}`));
  const second = await subject.store.create({ nombre: 'Después', workspace: { ...WORKSPACE, customMetadata: { changed: true } } }, OWNER);
  await subject.store.create({ nombre: 'Ajeno', workspace: WORKSPACE }, 'another');
  assert.notEqual(first.id, second.id);
  assert.equal(JSON.stringify(subject.records.get(`studio_resguardos/${first.id}`)), serialized);
  const listed = await subject.store.list(OWNER);
  assert.equal(listed.length, 2);
  assert.doesNotMatch(JSON.stringify(listed), /Ajeno|ciphertext|private|Flujo original|owner|texto|workspace/);
  await assert.rejects(subject.store.load(first.id, 'another'), { status: 404 });
  await assert.rejects(subject.store.load('not-a-valid-id', OWNER), { status: 404 });
});

for (const tamper of ['nombre', 'ciphertext', 'missing', 'swap']) test(`detecta alteraciones o partes ausentes: ${tamper}`, async () => {
  const subject = fixture();
  const meta = await subject.store.create({ nombre: 'Copia', workspace: { ...WORKSPACE, filler: 'z'.repeat(500000) } }, OWNER);
  const path = `studio_resguardos/${meta.id}`;
  if (tamper === 'nombre') subject.records.get(path).nombre = 'Alterado';
  if (tamper === 'ciphertext') subject.records.get(`${path}/partes/000`).ciphertext[0] ^= 1;
  if (tamper === 'missing') subject.records.delete(`${path}/partes/000`);
  if (tamper === 'swap') {
    const first = subject.records.get(`${path}/partes/000`);
    subject.records.set(`${path}/partes/000`, subject.records.get(`${path}/partes/001`));
    subject.records.set(`${path}/partes/001`, first);
  }
  await assert.rejects(subject.store.load(meta.id, OWNER), { status: 409 });
});

test('rechaza credenciales incluidas, headers estáticos y URLs con secretos sin escribir nada', async () => {
  const examples = [
    { token: 'fixture-secret' }, { apiKey: 'fixture-secret' }, { key: 'Authorization', value: 'Bearer fixture-secret' },
    { key: 'Authorization', value: 'Bearer fixture-secret', credentialId: 'a-reference-does-not-hide-the-value' },
    { request: { url: 'https://user:pass@example.com' } }, { request: { url: 'https://example.com?api_key=fixture-secret' } },
    { body: '{"password":"fixture-secret"}' },
  ];
  for (const unsafe of examples) {
    const subject = fixture();
    await assert.rejects(subject.store.create({ nombre: 'Copia', workspace: { ...WORKSPACE, unsafe } }, OWNER), { status: 400 });
    assert.equal(subject.records.size, 0);
  }
  const subject = fixture();
  const meta = await subject.store.create({ nombre: 'Referencias', workspace: { ...WORKSPACE, placeholder: { token: '{{token_api}}', headers: [{ key: 'Authorization', value: 'Bearer {{token_api}}' }] } } }, OWNER);
  assert.deepEqual((await subject.store.load(meta.id, OWNER)).workspace.placeholder.token, '{{token_api}}');
});

test('limita el tamaño y no guarda una copia parcial si los prompts no están completos', async () => {
  const subject = fixture();
  await assert.rejects(subject.store.create({ nombre: 'Grande', workspace: { ...WORKSPACE, filler: 'x'.repeat(MAX_RESGUARDO_BYTES) } }, OWNER), { status: 413 });
  assert.equal(subject.records.size, 0);
  const excess = fixture({ prompts: Array.from({ length: 501 }, (_, i) => ({ id: String(i) })) });
  await assert.rejects(excess.store.create({ nombre: 'Más de 500', workspace: WORKSPACE }, OWNER), { status: 503 });
  assert.equal(excess.records.size, 0);
});

function call(handler, body, token = OWNER) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = { setHeader() {}, status(status) { this.statusCode = status; return this; }, json(data) { return { status: this.statusCode, data }; } };
  return handler({ method: 'POST', headers, body }, response);
}
function endpoint(subject) {
  return createStudioHttpHandler({ services: async () => ({
    auth: { verifyIdToken: async token => ({ uid: token === 'anonymous' ? OWNER : token, firebase: { sign_in_provider: token === 'anonymous' ? 'anonymous' : 'password' } }) },
    uids: new Set([OWNER]), resguardos: subject.store,
    credentials: {}, allowedOrigins: new Set(['https://example.com']),
  }) });
}

test('las tres acciones comparten la autenticación de operador y no aceptan anónimos ni otra cuenta', async () => {
  const subject = fixture(), handler = endpoint(subject);
  for (const action of ['resguardo_crear', 'resguardo_listar', 'resguardo_cargar']) {
    const body = { action, nombre: 'Copia', workspace: WORKSPACE };
    assert.equal((await call(handler, body, null)).status, 401);
    assert.equal((await call(handler, body, 'anonymous')).status, 403);
    assert.equal((await call(handler, body, 'another')).status, 403);
  }
  assert.equal(subject.records.size, 0); assert.equal(subject.promptReads, 0);
});

test('API permite crear, listar y cargar sin aceptar copias de prompts aportadas por el navegador', async () => {
  const subject = fixture(), handler = endpoint(subject);
  const created = await call(handler, { action: 'resguardo_crear', nombre: 'Antes', workspace: WORKSPACE, prompts: [{ id: 'inventado' }] });
  assert.equal(created.status, 201);
  assert.doesNotMatch(JSON.stringify(created), /workspace|Contenido privado|ciphertext/);
  const listed = await call(handler, { action: 'resguardo_listar' });
  assert.equal(listed.status, 200); assert.deepEqual(listed.data.resguardos, [created.data.resguardo]);
  const loaded = await call(handler, { action: 'resguardo_cargar', id: created.data.resguardo.id });
  assert.equal(loaded.status, 200); assert.deepEqual(loaded.data.workspace, WORKSPACE); assert.deepEqual(loaded.data.prompts, PROMPTS);
});

test('la nueva colección queda excluida del permiso general incluso en subcolecciones', async () => {
  const rules = await fs.readFile(new URL('../rules/chatbot.firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /match \/\{collection\}\/\{document=\*\*\}/u);
  assert.match(rules, /collection != 'studio_resguardos'/u);
  for (const name of ['studio_http_credentials', 'studio_mobile_tests', 'knowledge_dispatch', 'knowledge_dispatch_test', 'sesiones_temp']) assert.ok(rules.includes(`collection != '${name}'`));
});
