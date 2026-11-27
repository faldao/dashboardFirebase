import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { StudioHttpError } from './http-api-secrets.mjs';
import { AGENT_ID, AGENT_PART_BYTES, MAX_AGENT_BYTES, validateAgentWorkspace, ownerId, phoneNumberId, object, invalid } from './agents-model.mjs';
import { validateAgentNewReservationHandoff } from './agent-flow-runtime.mjs';

export const AGENT_RUNTIME_COLLECTION = 'studio_agent_runtime';
export const AGENT_RUNTIME_LEASE_MS = 90000;
const MAX_STATE_BYTES = 8 * 1024 * 1024;
const sha = value => createHash('sha256').update(value).digest('hex');
const positive = value => Number.isSafeInteger(value) && value > 0;
const pointerMeta = value => ({ id: value.id, kind: value.kind, bytes: value.bytes, parts: value.parts, sha256: value.sha256 });
const gone = () => { throw new StudioHttpError(404, 'No se encontró esta conversación del agente.'); };
const corrupt = () => { throw new StudioHttpError(409, 'La conversación guardada está incompleta o fue alterada.'); };
const busy = () => { throw new StudioHttpError(409, 'La conversación está procesando un turno. Volvé a intentar cuando termine.'); };
function eventKey(value) {
  if (typeof value !== 'string' || !value || value.length > 256 || /[\x00-\x1f\x7f]/u.test(value)) invalid('El evento de conversación no es válido.');
  return sha(value);
}
function jsonBytes(value) {
  const seen = new WeakSet();
  function visit(item, depth = 0) {
    if (depth > 64) invalid('El estado de conversación tiene demasiados niveles.');
    if (item == null || typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object' || seen.has(item) || !Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) invalid('El estado de conversación debe ser JSON.');
    seen.add(item);
    for (const [name, child] of Object.entries(item)) {
      if (['__proto__', 'constructor', 'prototype'].includes(name)) invalid('El estado contiene un campo reservado.');
      if (/^(?:api[_-]?key|private[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|password|authorization)$/iu.test(name) && child && !(typeof child === 'string' && /^(?:Bearer\s+)?\{\{[^{}]+\}\}$/u.test(child))) invalid('El estado no admite credenciales de configuración incluidas.');
      visit(child, depth + 1);
    }
    seen.delete(item);
  }
  visit(value);
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > MAX_STATE_BYTES) throw new StudioHttpError(413, 'La conversación supera los 8 MiB admitidos.');
  return bytes;
}
function initial(input) {
  if (!object(input) || !AGENT_ID.test(input.agentId || '') || !AGENT_ID.test(input.snapshotId || '') || !positive(input.version) || !positive(input.revision) || typeof input.simulation !== 'boolean') invalid('Revisá la identidad y versión de la conversación.');
  ownerId(input.owner);
  const phone = phoneNumberId(input.phoneNumberId, { empty: input.simulation });
  if (typeof input.from !== 'string' || input.from.length > 128 || /[\x00-\x1f\x7f]/u.test(input.from) || !input.simulation && !/^\+?\d{5,30}$/u.test(input.from)) invalid('El origen de la conversación no es válido.');
  return { owner: input.owner, agentId: input.agentId, snapshotId: input.snapshotId, version: input.version, revision: input.revision, simulation: input.simulation, phoneNumberId: phone };
}
function publicSession(row) {
  return { runtimeId: row.runtimeId, agentId: row.agentId, snapshotId: row.snapshotId, version: row.version, revision: row.revision, simulation: row.simulation,
    phoneNumberId: row.phoneNumberId, contactPreview: row.contactPreview, createdAt: row.createdAt, updatedAt: row.updatedAt, status: row.status, messageCount: row.messageCount };
}
function checkRecord(runtimeId, row) {
  if (!row) gone();
  if (!AGENT_ID.test(runtimeId || '') || row.schemaVersion !== 1 || !AGENT_ID.test(row.agentId || '') || !AGENT_ID.test(row.snapshotId || '') || !positive(row.version) || !positive(row.revision) || typeof row.owner !== 'string' || typeof row.simulation !== 'boolean' || !object(row.workspacePointer) || !object(row.statePointer)) corrupt();
  return { ...row, runtimeId };
}
function identity(row) { return { runtimeId: row.runtimeId, owner: row.owner, agentId: row.agentId, snapshotId: row.snapshotId, version: row.version, revision: row.revision, simulation: row.simulation, phoneNumberId: row.phoneNumberId, fromHash: row.fromHash, createdAt: row.createdAt }; }
function visibleMessages(messages) {
  if (!Array.isArray(messages) || messages.length > 200 || messages.some(message => !object(message) || typeof message.text !== 'string' || message.text.length > 65536 || message.attachments !== undefined && !Array.isArray(message.attachments))) invalid('La respuesta visible de la conversación no es válida.');
  return messages.map(message => ({ ...(typeof message.key === 'string' ? { key: message.key } : {}), text: message.text,
    ...(typeof message.imageUrl === 'string' ? { imageUrl: message.imageUrl } : {}), ...(message.attachments ? { attachments: structuredClone(message.attachments) } : {}) }));
}

/** Trusted server storage. HTTP callers must authorize owner/agent before claim. */
export function createAgentRuntimeStore(database, key, { now = Date.now, uuid = randomUUID } = {}) {
  if (!Buffer.isBuffer(key) || key.length !== 32 || typeof database?.runTransaction !== 'function') throw new Error('Invalid encrypted agent runtime store configuration');
  const collection = database.collection(AGENT_RUNTIME_COLLECTION);
  const timestamp = () => new Date(now()).toISOString();
  const fromHash = value => createHmac('sha256', key).update('studio-agent-from.v1:' + value).digest('hex');
  const ref = id => { if (!AGENT_ID.test(id || '')) gone(); return collection.doc(id); };
  async function read(runtimeId, transaction) { const reference = ref(runtimeId), doc = transaction ? await transaction.get(reference) : await reference.get(); return checkRecord(runtimeId, doc.exists ? doc.data() : null); }
  function pack(row, kind, content) {
    const bytes = jsonBytes(content), pointer = { id: uuid(), kind, bytes: bytes.length, parts: Math.ceil(bytes.length / AGENT_PART_BYTES), sha256: sha(bytes) };
    if (!AGENT_ID.test(pointer.id)) throw new Error('Invalid runtime payload UUID');
    const root = ref(row.runtimeId).collection('payloads').doc(pointer.id);
    const parts = Array.from({ length: pointer.parts }, (_, index) => {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(JSON.stringify(['studio-agent-runtime.v1', identity(row), pointer, index])));
      return { ref: root.collection('parts').doc(String(index).padStart(3, '0')), value: { iv, ciphertext: Buffer.concat([cipher.update(bytes.subarray(index * AGENT_PART_BYTES, (index + 1) * AGENT_PART_BYTES)), cipher.final()]), tag: cipher.getAuthTag() } };
    });
    return { pointer, root, parts };
  }
  function put(transaction, packed) { transaction.create(packed.root, packed.pointer); for (const part of packed.parts) transaction.create(part.ref, part.value); }
  async function unpack(row, pointer, kind, transaction) {
    try {
      if (!object(pointer) || !AGENT_ID.test(pointer.id || '') || pointer.kind !== kind || !positive(pointer.bytes) || pointer.bytes > MAX_STATE_BYTES || pointer.parts !== Math.ceil(pointer.bytes / AGENT_PART_BYTES) || !/^[a-f0-9]{64}$/u.test(pointer.sha256 || '')) throw new Error('Invalid pointer');
      const meta = pointerMeta(pointer), root = ref(row.runtimeId).collection('payloads').doc(pointer.id), get = value => transaction ? transaction.get(value) : value.get();
      const header = await get(root); if (!header.exists || JSON.stringify(pointerMeta(header.data())) !== JSON.stringify(meta)) throw new Error('Invalid payload header');
      const parts = await Promise.all(Array.from({ length: pointer.parts }, (_, index) => get(root.collection('parts').doc(String(index).padStart(3, '0')))));
      const bytes = Buffer.concat(parts.map((part, index) => {
        if (!part.exists) throw new Error('Missing part');
        const box = part.data(), iv = Buffer.from(box.iv || []), tag = Buffer.from(box.tag || []), ciphertext = Buffer.from(box.ciphertext || []);
        if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length || ciphertext.length > AGENT_PART_BYTES) throw new Error('Invalid part');
        const decipher = createDecipheriv('aes-256-gcm', key, iv); decipher.setAAD(Buffer.from(JSON.stringify(['studio-agent-runtime.v1', identity(row), meta, index]))); decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      }));
      if (bytes.length !== pointer.bytes || sha(bytes) !== pointer.sha256) throw new Error('Integrity mismatch');
      return JSON.parse(bytes.toString('utf8'));
    } catch { corrupt(); }
  }
  function assertLease(row, lease) { if (!object(lease) || !row.lease || row.lease.token !== lease.token || row.lease.eventId !== lease.eventId || row.lease.expiresAt <= now()) busy(); }
  function owned(row, agentId, owner) { ownerId(owner); if (row.agentId !== agentId || row.owner !== owner) gone(); }
  const eventsRef = (runtimeId, eventId) => ref(runtimeId).collection('events').doc(eventKey(eventId));
  const store = {
    async create(input) {
      const details = initial(input), runtimeId = input.runtimeId || uuid(); if (!AGENT_ID.test(runtimeId)) invalid('La conversación necesita un identificador válido.');
      const workspace = validateAgentWorkspace(input.workspace), createdAt = timestamp();
      const base = { schemaVersion: 1, runtimeId, ...details, fromHash: fromHash(input.from), contactPreview: input.simulation ? 'Prueba de agente' : `•••• ${input.from.slice(-4)}`, createdAt, updatedAt: createdAt, status: 'new', messageCount: 0, lease: null, pendingEventId: null };
      const fixed = pack(base, 'workspace', { workspace, from: input.from }), state = pack(base, 'state', { state: {}, history: [] });
      const record = { ...base, workspacePointer: fixed.pointer, statePointer: state.pointer };
      const result = await database.runTransaction(async transaction => {
        const existing = await transaction.get(ref(runtimeId));
        if (existing.exists) {
          const live = checkRecord(runtimeId, existing.data());
          if (Object.entries(details).some(([name, value]) => live[name] !== value) || live.fromHash !== base.fromHash || live.workspacePointer.sha256 !== fixed.pointer.sha256) throw new StudioHttpError(409, 'La conversación existente pertenece a otro snapshot u origen.');
          return live;
        }
        put(transaction, fixed); put(transaction, state); transaction.create(ref(runtimeId), record); return record;
      });
      return publicSession(result);
    },
    async load(runtimeId) {
      return database.runTransaction(async transaction => {
        const row = await read(runtimeId, transaction), fixed = await unpack(row, row.workspacePointer, 'workspace', transaction), current = await unpack(row, row.statePointer, 'state', transaction);
        return { ...publicSession(row), owner: row.owner, from: fixed.from, workspace: fixed.workspace, state: current.state, history: current.history };
      });
    },
    async loadContext(runtimeId) {
      return database.runTransaction(async transaction => {
        const row = await read(runtimeId, transaction), fixed = await unpack(row, row.workspacePointer, 'workspace', transaction);
        return { runtimeId, owner: row.owner, agentId: row.agentId, snapshotId: row.snapshotId, version: row.version, revision: row.revision, simulation: row.simulation, phoneNumberId: row.phoneNumberId, prompts: fixed.workspace.prompts };
      });
    },
    async claim(runtimeId, eventId) {
      const ledger = eventsRef(runtimeId, eventId);
      return database.runTransaction(async transaction => {
        const row = await read(runtimeId, transaction), completed = await transaction.get(ledger);
        if (completed.exists) return { duplicate: true, result: await unpack(row, completed.data().resultPointer, 'result', transaction) };
        if (row.lease && row.lease.expiresAt > now() || row.pendingEventId && row.pendingEventId !== eventId) busy();
        const lease = { token: uuid(), eventId, expiresAt: now() + AGENT_RUNTIME_LEASE_MS };
        transaction.set(ref(runtimeId), { ...row, lease, pendingEventId: eventId, updatedAt: timestamp() });
        return { duplicate: false, lease };
      });
    },
    async checkpoint(runtimeId, lease, state) {
      if (!object(state)) invalid('El estado del turno debe ser un objeto.');
      return database.runTransaction(async transaction => {
        const row = await read(runtimeId, transaction); assertLease(row, lease);
        const current = await unpack(row, row.statePointer, 'state', transaction);
        const packed = pack(row, 'state', { state, history: current.history });
        const renewed = { ...row.lease, expiresAt: now() + AGENT_RUNTIME_LEASE_MS };
        put(transaction, packed); transaction.set(ref(runtimeId), { ...row, statePointer: packed.pointer, lease: renewed, updatedAt: timestamp() });
        return { runtimeId, lease: renewed };
      });
    },
    async complete(runtimeId, lease, input) {
      if (!object(input) || !object(input.state) || input.eventId !== lease?.eventId || !['awaiting_input', 'finished', 'error', 'blocked'].includes(input.status) || input.userMessage !== undefined && (typeof input.userMessage !== 'string' || input.userMessage.length > 4096)) invalid('El resultado del turno no es válido.');
      const handoff=validateAgentNewReservationHandoff(input.handoff),stateHandoff=validateAgentNewReservationHandoff(input.state.lastTurn?.handoff);
      if(stateHandoff&&JSON.stringify(stateHandoff)!==JSON.stringify(handoff))invalid('El cierre comercial no coincide con el turno guardado.');
      const messages = visibleMessages(input.messages), ledger = eventsRef(runtimeId, input.eventId);
      return database.runTransaction(async transaction => {
        const row = await read(runtimeId, transaction), completed = await transaction.get(ledger);
        if (completed.exists) return unpack(row, completed.data().resultPointer, 'result', transaction);
        assertLease(row, lease);
        const current = await unpack(row, row.statePointer, 'state', transaction), completedAt = timestamp();
        const history = [...current.history, ...(input.userMessage ? [{ role: 'user', text: input.userMessage, eventId: input.eventId, createdAt: completedAt }] : []), ...messages.map(message => ({ ...message, role: 'assistant', eventId: input.eventId, createdAt: completedAt }))];
        const result = { runtimeId, eventId: input.eventId, messages, status: input.status,...(handoff?{handoff}: {}) };
        const state = pack(row, 'state', { state: input.state, history }), saved = pack(row, 'result', result);
        put(transaction, state); put(transaction, saved); transaction.create(ledger, { eventHash: eventKey(input.eventId), completedAt, resultPointer: saved.pointer });
        transaction.set(ref(runtimeId), { ...row, statePointer: state.pointer, lease: null, pendingEventId: null, updatedAt: completedAt, status: input.status, messageCount: history.length });
        return result;
      });
    },
    async release(runtimeId, lease) {
      return database.runTransaction(async transaction => {
        const row = await read(runtimeId, transaction);
        if (row.lease?.token !== lease?.token || row.lease?.eventId !== lease?.eventId) return false;
        transaction.set(ref(runtimeId), { ...row, lease: null, updatedAt: timestamp() }); return true;
      });
    },
    async list(agentId, owner) {
      ownerId(owner); if (!AGENT_ID.test(agentId || '')) gone();
      const found = await collection.where('agentId', '==', agentId).limit(501).get();
      if (found.docs.length > 500) throw new StudioHttpError(413, 'La lista de conversaciones supera el límite de esta vista.');
      return found.docs.flatMap(doc => { const row = checkRecord(doc.id, doc.data()); return row.owner === owner ? [publicSession(row)] : []; }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async messages(runtimeId, agentId, owner) {
      return database.runTransaction(async transaction => {
        const row = await read(runtimeId, transaction); owned(row, agentId, owner);
        const current = await unpack(row, row.statePointer, 'state', transaction);
        return current.history;
      });
    },
  };
  return store;
}
