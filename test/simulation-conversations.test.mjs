import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimulationConversationStore } from '../lib/studio/simulation-conversations.mjs';

const now = Date.parse('2026-11-23T20:00:00Z');
const field = (data, path) => path.split('.').reduce((value, key) => value?.[key], data);
const comparable = value => typeof value?.toMillis === 'function' ? value.toMillis() : value instanceof Date ? value.getTime() : value && typeof value === 'object' && Number.isFinite(value.seconds) ? value.seconds * 1000 : value;
function projection(data, fields) {
  if (!fields) return data;
  const result = {};
  for (const path of fields) {
    const value = field(data, path);
    if (value === undefined) continue;
    const parts = path.split('.'); let target = result;
    for (const key of parts.slice(0, -1)) target = target[key] ||= {};
    target[parts.at(-1)] = value;
  }
  return result;
}

function readOnlyFirestore(entries) {
  const records = new Map(entries), reads = [], queries = [];
  const snapshot = (path, fields) => ({ id: path.split('/').at(-1), exists: records.has(path), data: () => projection(records.get(path), fields) });
  const reference = path => ({
    async get() { reads.push(path); return snapshot(path); },
    collection: name => query(`${path}/${name}`),
  });
  const query = (path, options = {}) => ({
    doc: id => reference(`${path}/${id}`),
    select: (...fields) => query(path, { ...options, fields }),
    orderBy: (key, direction = 'asc') => query(path, { ...options, key, direction }),
    where: (key, operator, value) => query(path, { ...options, filter: { key, operator, value } }),
    startAfter: after => query(path, { ...options, after }),
    limit: limit => query(path, { ...options, limit }),
    async get() {
      queries.push({ path, ...options });
      let docs = [...records.keys()].filter(key => key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes('/')).map(key => snapshot(key, options.fields));
      docs = docs.filter(doc => field(doc.data(), options.key) !== undefined);
      if (options.filter) {
        assert.equal(options.filter.operator, '<');
        assert.equal(options.filter.key, options.key, 'archive query uses the same inequality/order field');
        docs = docs.filter(doc => comparable(field(doc.data(), options.filter.key)) < options.filter.value);
      }
      const compare = (a, b) => {
        const left = comparable(field(a.data(), options.key)), right = comparable(field(b.data(), options.key));
        return (options.direction === 'desc' ? -1 : 1) * (left < right ? -1 : left > right ? 1 : a.id.localeCompare(b.id));
      };
      docs.sort(compare);
      if (options.after) docs = docs.filter(doc => compare(doc, options.after) > 0);
      return { docs: docs.slice(0, options.limit || Infinity) };
    },
  });
  return { collection: path => query(path), records, reads, queries };
}
const pathFor = id => `sesiones_temp/${id}`;
const history = length => Array.from({ length }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: index % 2 ? `Respuesta ${index}` : `Mensaje ${index}` }));
function session(messages = history(2), actualizado = new Date(now)) {
  return { timestamp_inicio: new Date(now - 10000), conversacion_simple: { actualizado, contexto: { nombre_usuario: 'Ale Ludueña', nombre_titular: 'Otra Persona', telefono_conversacion: '+54 9 11 1234-5678', telefono: '+5491199999999', telefono_reserva: '+5491188888888', token: 'secret-context' }, historial_conversacion: messages }, credentials: { private_token: 'never serialize' } };
}

test('legacy transcript is readable in pages, retains repeated messages and never fabricates utterance times', async () => {
  const id = 'studio_legacy_20nov', raw = history(145);
  raw[2].content = 'Sí'; raw[4].content = 'Sí';
  const db = readOnlyFirestore([[pathFor(id), session(raw)]]), store = createSimulationConversationStore({ firestore: db });
  let before, all = [], pages = 0;
  do {
    const result = await store.messages({ conversationId: id, before });
    all = [...result.messages, ...all]; before = result.nextCursor; pages++;
    assert.equal(result.conversation.readOnly, true);
    assert.equal(result.conversation.source, 'simulation');
    assert.equal(result.conversation.contactName, 'Ale Ludueña');
    assert.equal(result.conversation.phone, '+54 9 11 1234-5678');
    assert.equal(result.conversation.updatedAt, now);
    assert.doesNotMatch(JSON.stringify(result), /secret-context|private_token|never serialize|telefono_reserva/);
  } while (before);
  assert.equal(pages, 3);
  assert.deepEqual(all.map(message => message.sequence), Array.from({ length: 145 }, (_, index) => index));
  assert.equal(all.filter(message => message.text === 'Sí').length, 2);
  assert.ok(all.every(message => message.createdAt === null));
  assert.deepEqual(all.slice(0, 2).map(message => [message.source, message.direction]), [['guest', 'inbound'], ['bot', 'outbound']]);
});

test('complete archive beyond 80 messages replaces the recent window and pages by sequence without duplication', async () => {
  const id = 'studio_archive_21nov', all = history(263), data = session(all.slice(-80));
  data.conversacion_simple.historial_archivo = { total: all.length, ultimo_indice: all.length - 1 };
  const entries = [[pathFor(id), data]];
  for (let offset = 0; offset < all.length; offset += 20) {
    const messages = all.slice(offset, offset + 20).map((item, index) => ({ ...item, indice: offset + index }));
    entries.push([`${pathFor(id)}/mensajes_conversacion/${String(offset).padStart(12, '0')}_hash`, { desde: offset, hasta: offset + messages.length - 1, mensajes: messages, creado_en: new Date(now + 90000) }]);
  }
  const db = readOnlyFirestore(entries), store = createSimulationConversationStore({ firestore: db });
  let before, collected = [];
  do {
    const page = await store.messages({ conversationId: id, before });
    assert.equal(page.conversation.preview, 'Mensaje 262');
    collected = [...page.messages, ...collected]; before = page.nextCursor;
  } while (before);
  assert.equal(collected.length, 263);
  assert.equal(new Set(collected.map(message => message.id)).size, 263);
  assert.deepEqual(collected.map(message => message.sequence), Array.from({ length: 263 }, (_, index) => index));
  assert.ok(collected.every(message => message.createdAt === null), 'block creation time never becomes utterance time');
  assert.equal((await store.messages({ conversationId: id, before: 'simmsg_0' })).messages.length, 0);
});

test('archive presence is authoritative even without the newer archive metadata field', async () => {
  const id = 'studio_migration_21nov', db = readOnlyFirestore([
    [pathFor(id), session([{ role: 'assistant', content: 'Ventana que no hay que sumar' }])],
    [`${pathFor(id)}/mensajes_conversacion/000000000000_x`, { desde: 0, hasta: 1, mensajes: [{ role: 'user', content: 'Pregunta', indice: 0 }, { role: 'assistant', content: 'Respuesta', indice: 1 }], creado_en: new Date(now) }],
  ]);
  const result = await createSimulationConversationStore({ firestore: db }).messages({ conversationId: id });
  assert.deepEqual(result.messages.map(message => message.text), ['Pregunta', 'Respuesta']);
  assert.equal(result.conversation.preview, 'Respuesta');
});

test('real IDs and malformed detail cursors are rejected before touching the database', async () => {
  const db = readOnlyFirestore([]), store = createSimulationConversationStore({ firestore: db });
  for (const conversationId of ['real-phone-session', 'a'.repeat(64), 'studio_', 'studio_../secret', '../studio_safe']) await assert.rejects(store.messages({ conversationId }), { statusCode: 404 });
  for (const before of ['1', 'simmsg_-1', 'simmsg_9007199254740999', {}, ['simmsg_2']]) await assert.rejects(store.messages({ conversationId: 'studio_safe', before }), { status: 400 });
  assert.deepEqual(db.reads, []);
  assert.deepEqual(db.queries, []);
});

test('list is newest first, filters real and empty sessions, and exposes only selected public metadata', async () => {
  const entries = [];
  for (let index = 0; index < 95; index++) {
    entries.push([pathFor(`studio_case_${String(index).padStart(3, '0')}`), session(history(2), new Date(now - index * 2000))]);
    if (index % 4 === 0) entries.push([pathFor(`real_case_${index}`), session([{ role: 'user', content: 'REAL PRIVATE' }], new Date(now - index * 2000 - 1000))]);
  }
  entries.push([pathFor('studio_empty'), session([], new Date(now + 10000))]);
  entries.push([pathFor('studio_old_without_date'), { conversacion_simple: { historial_conversacion: history(2) } }]);
  entries.push([pathFor('studio_handler_legacy'), { idioma: 'es', handler_id: 'HANDLER0', internal_state: 'hidden' }]);
  const db = readOnlyFirestore(entries), store = createSimulationConversationStore({ firestore: db });
  let cursor, all = [], pages = 0;
  do {
    const result = await store.list({ cursor });
    assert.ok(result.conversations.every(conversation => conversation.id.startsWith('studio_') && conversation.readOnly && conversation.source === 'simulation'));
    assert.doesNotMatch(JSON.stringify(result), /REAL PRIVATE|private_token|never serialize|internal_state|secret-context/);
    all.push(...result.conversations); cursor = result.nextCursor; pages++;
  } while (cursor);
  assert.equal(pages, 3);
  assert.equal(all.length, 95);
  assert.equal(new Set(all.map(conversation => conversation.id)).size, 95);
  assert.equal(all[0].id, 'studio_case_000');
  assert.equal(all.at(-1).id, 'studio_case_094');
  assert.ok(all.every((conversation, index) => index === 0 || all[index - 1].updatedAt >= conversation.updatedAt));
  assert.ok(db.queries.every(query => query.key === 'conversacion_simple.actualizado' && query.fields.includes('conversation_profile.phone')));
});

test('bounded list scan can end on a real document and opaque cursor continues without skipping later simulations', async () => {
  const entries = [];
  for (let index = 0; index < 405; index++) entries.push([pathFor(`real_${String(index).padStart(3, '0')}`), session(history(2), new Date(now - index * 1000))]);
  for (let index = 0; index < 7; index++) entries.push([pathFor(`studio_after_${index}`), session(history(2), new Date(now - (index + 405) * 1000))]);
  const db = readOnlyFirestore(entries), store = createSimulationConversationStore({ firestore: db });
  const first = await store.list();
  assert.deepEqual(first.conversations, []);
  assert.match(first.nextCursor, /^simlist_/);
  const second = await store.list({ cursor: first.nextCursor });
  assert.deepEqual(second.conversations.map(conversation => conversation.id), Array.from({ length: 7 }, (_, index) => `studio_after_${index}`));
  assert.equal(second.nextCursor, null);
  await assert.rejects(store.list({ cursor: 'real_399' }), { code: 'INVALID_CURSOR' });
  const missingCursor = 'simlist_' + Buffer.from(JSON.stringify({ v: 1, id: 'studio_missing' })).toString('base64url');
  await assert.rejects(store.list({ cursor: missingCursor }), { code: 'INVALID_CURSOR' });
});

test('metadata uses valid profile fallbacks, Firebase timestamps, and never substitutes reservation phone', async () => {
  const id = 'studio_fallback_profile', data = session();
  data.conversacion_simple.contexto = { nombre_usuario: { secret: 'bad' }, nombre_titular: 'Titular Válido', telefono_conversacion: 'invalid', telefono: {}, telefono_reserva: '+5491198765432' };
  data.conversation_profile = { contact_name: 'Nombre Perfil', phone: '+5491112340000', email: 'hidden@example.com', api_key: 'hidden' };
  data.conversacion_simple.actualizado = { toMillis: () => now };
  const db = readOnlyFirestore([[pathFor(id), data]]), store = createSimulationConversationStore({ firestore: db });
  let result = (await store.list()).conversations[0];
  assert.equal(result.contactName, 'Titular Válido');
  assert.equal(result.phone, '+5491112340000');
  assert.equal(result.updatedAt, now);
  delete data.conversacion_simple.contexto.nombre_titular;
  result = (await store.messages({ conversationId: id })).conversation;
  assert.equal(result.contactName, 'Nombre Perfil');
  assert.doesNotMatch(JSON.stringify(result), /98765432|hidden@example|api_key/);
});

test('visible legacy roles only are returned and original message text remains intact', async () => {
  const id = 'studio_visible_roles', data = session([
    { role: 'system', content: 'Hidden prompt' }, { role: 'user', content: '  Pregunta\ncon detalle  ' },
    { role: 'assistant', content: '' }, { role: 'tool', content: 'Hidden tool result' },
    { role: 'assistant', content: 'Respuesta', createdAt: { seconds: now / 1000, nanoseconds: 0 } },
  ]);
  const result = await createSimulationConversationStore({ firestore: readOnlyFirestore([[pathFor(id), data]]) }).messages({ conversationId: id });
  assert.deepEqual(result.messages.map(message => message.sequence), [1, 4]);
  assert.equal(result.messages[0].text, '  Pregunta\ncon detalle  ');
  assert.equal(result.messages[0].createdAt, null);
  assert.equal(result.messages[1].createdAt, now);
  assert.doesNotMatch(JSON.stringify(result), /Hidden prompt|Hidden tool result/);
});
