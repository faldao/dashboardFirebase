import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversationsHandler } from '../api/conversations.mjs';
import { createInboxEndpoint } from '../lib/whatsapp-inbox/endpoint.mjs';

const token = 'integration-secret-for-tests-only-123456789';
const auth = { verifyIdToken: async supplied => ({ uid: supplied, firebase: { sign_in_provider: supplied === 'custom' ? 'custom' : 'password' } }) };
const services = async () => ({ auth, uids: new Set(['operator', 'custom']), backendToken: token });
async function call(handler, { method = 'POST', url = '/', body, authorization = 'Bearer operator', contentType = 'application/json' } = {}) {
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, status(code) { this.statusCode = code; return this; }, json(data) { return { status: this.statusCode, data, headers: this.headers }; } };
  return handler({ method, url, body, headers: { authorization, 'content-type': contentType } }, response);
}

test('Conversaciones autentica UID y proveedor antes de acceder al backend', async () => {
  let sent = 0;
  const handler = createConversationsHandler({ services, fetchImpl: async () => { sent++; return Response.json({ conversations: [], nextCursor: null }); } });
  assert.equal((await call(handler, { method: 'GET', url: '/?action=list', authorization: '' })).status, 401);
  assert.equal((await call(handler, { method: 'GET', url: '/?action=list', authorization: 'Bearer stranger' })).status, 403);
  assert.equal((await call(handler, { method: 'GET', url: '/?action=list', authorization: 'Bearer custom' })).status, 403);
  assert.equal(sent, 0);
});

test('el proxy cierra el destino y reemplaza la identidad del operador', async () => {
  let actual;
  const handler = createConversationsHandler({ services, fetchImpl: async (url, options) => { actual = { url, ...options }; return Response.json({ conversation: { id: 'chat' }, message: { id: 'message', status: 'sent' } }); } });
  const result = await call(handler, { body: { action: 'reply', conversationId: 'chat', text: 'Hola', requestId: 'attempt', operatorId: 'stranger', recipient: 'otro', url: 'https://untrusted.test' } });
  assert.equal(result.status, 200);
  assert.equal(actual.url, 'https://viproomertest5.vercel.app/api/whatsappConversations.mjs');
  assert.equal(actual.headers.Authorization, `Bearer ${token}`);
  assert.deepEqual(JSON.parse(actual.body), { action: 'reply', operatorId: 'operator', conversationId: 'chat', text: 'Hola', requestId: 'attempt' });
  assert.doesNotMatch(JSON.stringify(result), /integration-secret/);
  assert.equal(actual.redirect, 'error');
});

test('lecturas GET no pueden enviar y respuestas de error no ocultan su causa', async () => {
  const handler = createConversationsHandler({ services, fetchImpl: async () => Response.json({ error: 'La ventana está cerrada.', code: 'WINDOW_CLOSED' }, { status: 409 }) });
  assert.equal((await call(handler, { method: 'GET', url: '/?action=reply' })).status, 400);
  assert.equal((await call(handler, { body: { action: 'list' } })).status, 400);
  const result = await call(handler, { body: { action: 'reply', conversationId: 'chat', text: 'hola', requestId: 'x' } });
  assert.equal(result.status, 409);
  assert.equal(result.data.code, 'WINDOW_CLOSED');
});

test('errores de transporte nunca confirman envíos ni filtran secretos', async () => {
  const handler = createConversationsHandler({ services, fetchImpl: async () => { throw new Error(token); } });
  const result = await call(handler, { body: { action: 'reply', conversationId: 'chat', text: 'hola', requestId: 'x' } });
  assert.equal(result.status, 503);
  assert.match(result.data.error, /No se pudo confirmar/);
  assert.doesNotMatch(JSON.stringify(result), /integration-secret/);
});

test('endpoint interno exige credencial de integración y delega solamente acciones cerradas', async () => {
  let calls = 0;
  const handler = createInboxEndpoint({ token: () => token, createService: async () => ({ list: async () => { calls++; return { conversations: [], nextCursor: null }; } }) });
  assert.equal((await call(handler, { body: { action: 'list', operatorId: 'operator' } })).status, 401);
  assert.equal(calls, 0);
  assert.equal((await call(handler, { authorization: `Bearer ${token}`, body: { action: 'fetch', operatorId: 'operator' } })).status, 400);
  const result = await call(handler, { authorization: `Bearer ${token}`, body: { action: 'list', operatorId: 'operator' } });
  assert.equal(result.status, 200);
  assert.equal(calls, 1);
});

test('simulaciones autenticadas se consultan sin llamar al canal de WhatsApp', async () => {
  const calls = [];
  const handler = createConversationsHandler({
    services: async () => ({ auth, uids: new Set(['operator']), simulations: {
      list: async payload => { calls.push(['list', payload]); return { conversations: [{ id: 'studio_saved_test', readOnly: true }], nextCursor: null }; },
      messages: async payload => { calls.push(['messages', payload]); return { conversation: { id: payload.conversationId, readOnly: true }, messages: [], nextCursor: null }; },
    } }),
    fetchImpl: async () => { throw new Error('Una simulación no debe contactar WhatsApp.'); },
  });
  const listed = await call(handler, { method: 'GET', url: '/?action=list&source=simulations&cursor=saved-cursor' });
  assert.equal(listed.status, 200);
  assert.equal(listed.data.conversations[0].readOnly, true);
  const messages = await call(handler, { method: 'GET', url: '/?action=messages&source=simulations&conversationId=studio_saved_test&before=older-page' });
  assert.equal(messages.status, 200);
  assert.deepEqual(calls, [['list', { cursor: 'saved-cursor' }], ['messages', { conversationId: 'studio_saved_test', before: 'older-page' }]]);
});

test('simulaciones nunca admiten respuestas manuales ni cambios del bot', async () => {
  let calls = 0;
  const handler = createConversationsHandler({ services, fetchImpl: async () => { calls++; return Response.json({}); } });
  for (const action of ['reply', 'pause', 'resume']) {
    const result = await call(handler, { body: { source: 'simulations', action, conversationId: 'studio_saved_test', text: 'No enviar', requestId: 'attempt' } });
    assert.equal(result.status, 403);
  }
  assert.equal((await call(handler, { method: 'GET', url: '/?action=list&source=other' })).status, 400);
  assert.equal(calls, 0);
});

test('el permiso de operador también se valida antes de leer las simulaciones', async () => {
  let reads = 0;
  const handler = createConversationsHandler({ services: async () => ({ auth, uids: new Set(['operator']), simulations: { list: async () => { reads++; return {}; } } }) });
  assert.equal((await call(handler, { method: 'GET', url: '/?action=list&source=simulations', authorization: 'Bearer stranger' })).status, 403);
  assert.equal((await call(handler, { method: 'GET', url: '/?action=list&source=simulations', authorization: '' })).status, 401);
  assert.equal(reads, 0);
});
