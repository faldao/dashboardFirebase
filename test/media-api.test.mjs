import test from 'node:test';
import assert from 'node:assert/strict';
import { createMediaHandler } from '../api/media.mjs';

async function call(handler, body, token = 'operator', method = 'POST') {
  return handler({ method, body, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } }, {
    setHeader() {}, status(code) { this.code = code; return this; }, json(body) { return { code: this.code, body }; },
  });
}
function fixture() {
  const calls = [], checks = [];
  const handler = createMediaHandler({ services: async () => ({ uids: new Set(['operator']), auth: { verifyIdToken: async (token, revoked) => { checks.push(revoked); return { uid: ['anonymous', 'custom'].includes(token) ? 'operator' : token, firebase: { sign_in_provider: ['anonymous', 'custom'].includes(token) ? token : 'password' } }; } },
    media: Object.fromEntries(['list', 'status', 'optimize'].map(action => [action, async (input, owner) => { calls.push({ input, owner }); return action === 'optimize' ? { asset: { status: input.ready ? 'ready' : 'processing' } } : { photos: [] }; }])), storage: { check: async () => { calls.push({ health: true }); return { accessible: true }; } },
  }) });
  return { handler, calls, checks };
}

test('las cuatro acciones sólo admiten operador allowlisted no anónimo y verifican revocación antes de leer/procesar', async () => {
  const app = fixture();
  for (const action of ['list', 'status', 'optimize', 'health']) for (const [token, status] of [[null, 401], ['anonymous', 403], ['custom', 403], ['another', 403]]) assert.equal((await call(app.handler, { action, owner: 'operator' }, token)).code, status);
  assert.equal(app.calls.length, 0); assert.ok(app.checks.every(Boolean));
});

test('owner deriva del token; processing devuelve202 y sólo ready verificado devuelve200', async () => {
  const app = fixture();
  assert.equal((await call(app.handler, { action: 'optimize', propertyId: '100', unitId: '12511', photoIndex: 0 })).code, 202);
  assert.equal((await call(app.handler, { action: 'optimize', ready: true })).code, 200);
  assert.equal(app.calls[0].owner, 'operator'); assert.equal((await call(app.handler, { action: 'health' })).code, 200);
  assert.equal((await call(app.handler, { action: 'fetch_arbitrary_url' })).code, 400); assert.equal((await call(app.handler, {}, 'operator', 'GET')).code, 405);
});

test('un error Storage/SDK no devuelve rutas privadas, claves ni payloads de proveedor', async () => {
  const handler = createMediaHandler({ services: async () => { throw Error('PRIVATE-SDK-CREDENTIAL'); } });
  const result = await call(handler, { action: 'optimize' }); assert.equal(result.code, 503); assert.doesNotMatch(JSON.stringify(result.body), /PRIVATE-SDK/u);
});
