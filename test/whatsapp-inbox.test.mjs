import test from 'node:test';
import assert from 'node:assert/strict';
import { createFirestoreInboxStore, conversationIdFor, INBOX_COLLECTION, DELIVERY_COLLECTION, LEASE_MS, REPLY_WINDOW_MS } from '../lib/whatsapp-inbox/store.mjs';
import { createInboxService } from '../lib/whatsapp-inbox/service.mjs';

import { fakeFirestore } from './helpers/whatsapp-inbox-firestore.mjs';

function fixture(sendOverride) {
  const firestore = fakeFirestore(), sends = [];
  let now = 1_800_000_000_000;
  const clock = () => now;
  const phoneNumberId = '123456789', from = '5491112345678';
  const store = createFirestoreInboxStore({ firestore, clock });
  const service = createInboxService({ store, clock, phoneNumberId, send: async payload => { sends.push(payload); return sendOverride ? sendOverride(payload) : `wamid.outbound.${sends.length}`; } });
  return { service, store, firestore, sends, from, phoneNumberId, clock, advance: amount => { now += amount; }, inbound: (overrides = {}) => service.receive({ id: 'wamid.inbound.1', from, phoneNumberId, text: 'Hola, tengo una reserva.', timestamp: now / 1000, contactName: 'Ale', ...overrides }) };
}

test('inbound is archived once, keeps full text and attachment references, and never opens another number', async () => {
  const f = fixture();
  const first = await f.inbound({ text: `[Imagen] ${'a'.repeat(4096)}`, type: 'image', media: { mediaId: 'media-123', caption: 'Mi comprobante', mimeType: 'image/jpeg', secret: 'discard' } });
  const duplicate = await f.inbound();
  assert.equal(first.conversation.id, conversationIdFor(f.phoneNumberId, f.from));
  assert.equal(duplicate.duplicate, true);
  const result = await f.service.messages({ conversationId: first.conversation.id });
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].text.length, 4105);
  assert.deepEqual(result.messages[0].media, { mediaId: 'media-123', mimeType: 'image/jpeg', caption: 'Mi comprobante' });
  assert.equal(result.messages[0].source, 'guest');
  assert.equal(await f.inbound({ phoneNumberId: '98765' }), false);
  assert.equal(await f.inbound({ from: '../bad' }), false);
  assert.equal(await f.inbound({ timestamp: f.clock() / 1000 + 121 }), false);
  assert.equal(f.firestore.documents.size, 2);
});

test('more than 200 messages survive and each pagination cursor retrieves older messages exactly once', async () => {
  const f = fixture();
  let id;
  for (let index = 0; index < 263; index++) {
    f.advance(1000);
    id = (await f.inbound({ id: `wamid.in.${index}`, text: `Mensaje ${index}` })).conversation.id;
  }
  let before, collected = [], pages = 0;
  do {
    const result = await f.service.messages({ conversationId: id, before });
    collected = [...result.messages, ...collected]; before = result.nextCursor; pages++;
  } while (before);
  assert.equal(pages, 5);
  assert.equal(collected.length, 263);
  assert.equal(new Set(collected.map(item => item.id)).size, 263);
  assert.equal(collected[0].text, 'Mensaje 0');
  assert.equal(collected.at(-1).text, 'Mensaje 262');
});

test('list pagination handles equal update timestamps without compound indexes', async () => {
  const f = fixture();
  for (let i = 1; i <= 5; i++) await f.inbound({ from: `549111234567${i}` });
  let cursor, ids = [];
  do {
    const result = await f.service.list({ cursor, limit: 2 });
    ids.push(...result.conversations.map(item => item.id)); cursor = result.nextCursor;
  } while (cursor);
  assert.equal(ids.length, 5);
  assert.equal(new Set(ids).size, 5);
  await assert.rejects(f.service.list({ cursor: 'wrong' }), { status: 400 });
  await assert.rejects(f.service.list({ cursor: 'a'.repeat(64) }), { code: 'INVALID_CURSOR' });
});

test('chat list follows latest message time and delivery receipts do not reorder chats', async () => {
  const f = fixture(), otherPhone = '5491112345679';
  const first = await f.inbound();
  f.advance(1000);
  const second = await f.inbound({ id: 'other-1', from: otherPhone, contactName: 'Mariela', text: 'Hola' });
  const ids = async () => (await f.service.list()).conversations.map(chat => chat.id);
  assert.deepEqual(await ids(), [second.conversation.id, first.conversation.id]);
  f.advance(1000);
  await f.inbound({ id: 'first-2', text: 'Mi mensaje más reciente' });
  const latest = (await f.service.list()).conversations[0];
  assert.equal(latest.id, first.conversation.id);
  assert.equal(latest.contactName, 'Ale');
  assert.equal(latest.phone, f.from);
  assert.equal(latest.preview, 'Mi mensaje más reciente');
  assert.equal(latest.updatedAt, f.clock());
  f.advance(1000);
  const reply = await f.service.reply({ conversationId: second.conversation.id, requestId: 'latest-reply', text: 'Te ayudo', operatorId: 'operator-1' });
  assert.deepEqual(await ids(), [second.conversation.id, first.conversation.id]);
  f.advance(1000);
  await f.inbound({ id: 'first-3', text: 'Gracias' });
  f.advance(1000);
  await f.service.recordDelivery({ id: reply.message.externalId, phoneNumberId: f.phoneNumberId, recipientId: otherPhone, status: 'read', timestamp: f.clock() / 1000 });
  assert.deepEqual(await ids(), [first.conversation.id, second.conversation.id]);
});

test('operator reply pauses bot atomically, persists before network, and repeats do not send twice', async () => {
  const f = fixture(async () => {
    const docs = [...f.firestore.documents.entries()];
    assert.equal(docs.find(([key]) => key === `${INBOX_COLLECTION}/${id}`)[1].botPaused, true);
    assert.equal(docs.filter(([key]) => key.includes('/messages/')).at(-1)[1].status, 'sending');
    return 'wamid.manual';
  });
  const { conversation: { id } } = await f.inbound();
  const input = { conversationId: id, text: 'Te ayudo con tu reserva.', requestId: 'manual-123', operatorId: 'operator-1' };
  const first = await f.service.reply(input), duplicate = await f.service.reply(input);
  assert.equal(first.conversation.botPaused, true);
  assert.equal(first.message.status, 'sent');
  assert.equal(first.message.source, 'operator');
  assert.equal(first.message.requestId, 'manual-123');
  assert.equal(duplicate.duplicate, true);
  assert.equal(f.sends.length, 1);
  assert.deepEqual(f.sends[0], { to: f.from, phoneNumberId: f.phoneNumberId, text: input.text, requestId: input.requestId });
  await assert.rejects(f.service.reply({ ...input, text: 'Otro texto' }), { code: 'REQUEST_CONFLICT' });
  assert.equal((await f.service.claimBotTurn(id)).status, 'paused');
});

test('pausing during bot generation prevents the generated response from reaching transport', async () => {
  const f = fixture(), { conversation: { id } } = await f.inbound();
  const { lease } = await f.service.claimBotTurn(id);
  await f.service.pause({ conversationId: id, operatorId: 'operator-1' });
  await assert.rejects(f.service.sendBot({ lease, requestId: 'bot-1', text: 'Respuesta generada' }), { code: 'BOT_PAUSED' });
  assert.equal(f.sends.length, 0);
  await f.service.releaseBotTurn(lease);
  await f.service.reply({ conversationId: id, requestId: 'manual-1', text: 'Ahora te respondo yo', operatorId: 'operator-1' });
  assert.equal(f.sends.length, 1);
  await f.service.resume({ conversationId: id, operatorId: 'operator-1' });
  assert.equal((await f.service.claimBotTurn(id)).status, 'claimed');
});

test('manual reply cannot race an active bot send and its pause persists on the busy response', async () => {
  let finish, started;
  const ready = new Promise(resolve => { started = resolve; });
  const f = fixture(() => new Promise(resolve => { finish = resolve; started(); }));
  const { conversation: { id } } = await f.inbound(), { lease } = await f.service.claimBotTurn(id);
  const pendingBot = f.service.sendBot({ lease, requestId: 'bot-1', text: 'Ya inicié mi envío' });
  await ready;
  await assert.rejects(f.service.reply({ conversationId: id, requestId: 'manual-1', text: 'Respuesta manual', operatorId: 'operator-1' }), { code: 'CONVERSATION_BUSY', statusCode: 409 });
  assert.equal((await f.service.get(id)).conversation.botPaused, true);
  finish('wamid.bot1'); await pendingBot;
  assert.equal(f.sends.length, 1);
  const firstInbound = await f.service.messages({ conversationId: id });
  assert.equal(firstInbound.messages.filter(message => message.source === 'operator').length, 0);
});

test('uncertain network results and definite rejections are durable and never retried by idempotency key', async () => {
  for (const definitiveRejection of [false, true]) {
    const f = fixture(() => { throw Object.assign(new Error('network'), { definitiveRejection, graphCode: definitiveRejection ? 131047 : undefined }); });
    const { conversation: { id } } = await f.inbound();
    const input = { conversationId: id, text: 'Respuesta manual', requestId: 'same-id', operatorId: 'operator-1' };
    const first = await f.service.reply(input), second = await f.service.reply(input);
    assert.equal(first.message.status, definitiveRejection ? 'failed' : 'uncertain');
    assert.equal(second.message.status, first.message.status);
    assert.equal(f.sends.length, 1);
  }
});

test('manual messages enforce 24h from original inbound, not receipt time or duplicate retries', async () => {
  const f = fixture(), { conversation: { id } } = await f.inbound();
  f.advance(REPLY_WINDOW_MS);
  await f.inbound(); // Duplicate ID cannot reopen the freeform message window.
  await assert.rejects(f.service.reply({ conversationId: id, requestId: 'manual-late', text: 'Mensaje tardío', operatorId: 'operator-1' }), { code: 'WINDOW_CLOSED' });
  assert.equal(f.sends.length, 0);
  assert.equal((await f.service.get(id)).conversation.botPaused, true);
  await f.inbound({ id: 'wamid.fresh' });
  assert.equal((await f.service.reply({ conversationId: id, requestId: 'manual-new', text: 'Ahora sí', operatorId: 'operator-1' })).message.status, 'sent');
});

test('ensureConversation does not invent an inbound or open manual window; only internal bot templates can bypass it', async () => {
  const f = fixture();
  const { conversation } = await f.service.ensureConversation({ from: f.from, phoneNumberId: f.phoneNumberId, contactName: 'Anfitrión' });
  assert.equal(conversation.lastInboundAt, null);
  assert.deepEqual((await f.service.messages({ conversationId: conversation.id })).messages, []);
  await assert.rejects(f.service.reply({ conversationId: conversation.id, requestId: 'manual', text: 'Hola', operatorId: 'operator-1' }), { code: 'WINDOW_CLOSED' });
  await f.service.resume({ conversationId: conversation.id, operatorId: 'operator-1' });
  const { lease } = await f.service.claimBotTurn(conversation.id);
  await assert.rejects(f.service.sendBot({ lease, requestId: 'bot-default', text: 'Hola' }), { code: 'WINDOW_CLOSED' });
  assert.equal((await f.service.sendBot({ lease, requestId: 'bot-template', text: '[Plantilla] Solicitud autorizada', allowOutsideWindow: true })).message.status, 'sent');
});

test('delivery callbacks are monotonic and can arrive before the send response', async () => {
  let f;
  f = fixture(async () => {
    assert.equal(await f.service.recordDelivery({ id: 'wamid.fast', recipientId: f.from, phoneNumberId: f.phoneNumberId, status: 'read', timestamp: f.clock() / 1000 }), true);
    return { message_id: 'wamid.fast' };
  });
  const { conversation: { id } } = await f.inbound();
  const result = await f.service.reply({ conversationId: id, requestId: 'manual-fast', text: 'Hola', operatorId: 'operator-1' });
  assert.equal(result.message.status, 'read');
  for (const status of ['sent', 'delivered', 'failed']) await f.service.recordDelivery({ id: 'wamid.fast', recipientId: f.from, phoneNumberId: f.phoneNumberId, status, timestamp: f.clock() / 1000 });
  const messages = await f.service.messages({ conversationId: id });
  assert.equal(messages.messages.find(message => message.requestId === 'manual-fast').status, 'read');
  assert.equal(await f.service.recordDelivery({ id: 'wamid.fast', recipientId: '5491199999999', phoneNumberId: f.phoneNumberId, status: 'read', timestamp: f.clock() / 1000 }), false);
  assert.equal(await f.service.recordDelivery({ id: 'wamid.fast', recipientId: f.from, phoneNumberId: '777', status: 'read', timestamp: f.clock() / 1000 }), false);
  assert.equal([...f.firestore.documents.keys()].filter(key => key.startsWith(DELIVERY_COLLECTION)).length, 1);
});

test('Meta failure callback updates an accepted send without regressing a delivered message', async () => {
  const f = fixture(), { conversation: { id } } = await f.inbound();
  const result = await f.service.reply({ conversationId: id, requestId: 'manual', text: 'Hola', operatorId: 'operator-1' });
  await f.service.recordDelivery({ id: result.message.externalId, recipientId: f.from, phoneNumberId: f.phoneNumberId, status: 'failed', errorCode: 131026, timestamp: f.clock() / 1000 });
  let messages = (await f.service.messages({ conversationId: id })).messages;
  assert.equal(messages.at(-1).status, 'failed');
  assert.equal(messages.at(-1).errorCode, 131026);
  await f.service.recordDelivery({ id: result.message.externalId, recipientId: f.from, phoneNumberId: f.phoneNumberId, status: 'delivered', timestamp: f.clock() / 1000 });
  await f.service.recordDelivery({ id: result.message.externalId, recipientId: f.from, phoneNumberId: f.phoneNumberId, status: 'failed', timestamp: f.clock() / 1000 });
  messages = (await f.service.messages({ conversationId: id })).messages;
  assert.equal(messages.at(-1).status, 'delivered');
});

test('a crashed sending worker becomes uncertain and its request is not sent again', async () => {
  const f = fixture(), { conversation: { id } } = await f.inbound();
  const started = await f.store.beginOutbound({ conversationId: id, requestId: 'crashed', text: 'Mensaje incierto', source: 'operator', operatorId: 'operator-1' });
  assert.equal(started.message.status, 'sending');
  f.advance(LEASE_MS + 1);
  assert.equal((await f.service.messages({ conversationId: id })).messages.find(message => message.requestId === 'crashed').status, 'uncertain');
  const replay = await f.service.reply({ conversationId: id, requestId: 'crashed', text: 'Mensaje incierto', operatorId: 'operator-1' });
  assert.equal(replay.message.status, 'uncertain');
  assert.equal(f.sends.length, 0);
  await f.service.resume({ conversationId: id, operatorId: 'operator-1' });
  const { lease } = await f.service.claimBotTurn(id);
  assert.equal(await f.service.releaseBotTurn(started.lease), false);
  assert.equal((await f.store.get(id)).lease.token, lease.token);
});

test('concurrent repeats of a bot send return its pending record without another transport call', async () => {
  let finish, signal;
  const ready = new Promise(resolve => { signal = resolve; });
  const f = fixture(() => new Promise(resolve => { finish = resolve; signal(); }));
  const { conversation: { id } } = await f.inbound(), { lease } = await f.service.claimBotTurn(id);
  const input = { lease, requestId: 'bot-duplicate', text: 'Respuesta única' };
  const pending = f.service.sendBot(input);
  await ready;
  const duplicate = await f.service.sendBot(input);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.message.status, 'sending');
  assert.equal(f.sends.length, 1);
  finish('wamid.unique');
  assert.equal((await pending).message.status, 'sent');
  assert.equal((await f.service.sendBot(input)).message.status, 'sent');
  assert.equal(f.sends.length, 1);
});

test('foreign business number data stays inaccessible through get/messages/actions', async () => {
  const f = fixture();
  const foreign = await f.store.recordInbound({ id: 'foreign-id', from: f.from, phoneNumberId: '98765', text: 'Privado', timestamp: f.clock() / 1000 });
  await assert.rejects(f.service.get(foreign.conversation.id), { status: 404 });
  await assert.rejects(f.service.messages({ conversationId: foreign.conversation.id }), { status: 404 });
  await assert.rejects(f.service.pause({ conversationId: foreign.conversation.id, operatorId: 'operator-1' }), { status: 404 });
  assert.deepEqual((await f.service.list()).conversations, []);
});
