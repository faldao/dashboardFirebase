import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { StudioHttpError } from './http-api-secrets.mjs';
import { AGENTS_COLLECTION, AGENT_SNAPSHOTS_COLLECTION, AGENT_CHANNELS_COLLECTION, AGENT_ID, MAX_AGENT_BYTES, AGENT_PART_BYTES,
  object, invalid, ownerId, phoneNumberId, agentDetails, validateAgentWorkspace, validateAgentImplementation, emptyAgentWorkspace } from './agents-model.mjs';

export { AGENTS_COLLECTION, AGENT_SNAPSHOTS_COLLECTION, AGENT_CHANNELS_COLLECTION };
const hash = value => createHash('sha256').update(value).digest('hex');
const missing = () => { throw new StudioHttpError(404, 'No se encontró este agente para tu cuenta.'); };
const altered = () => { throw new StudioHttpError(409, 'La copia guardada del agente está incompleta o fue alterada.'); };
const conflict = () => { throw new StudioHttpError(409, 'Otra sesión guardó cambios. Volvé a cargar el agente antes de continuar.'); };
const partId = index => String(index).padStart(3, '0');
const integer = value => Number.isSafeInteger(value) && value > 0;
const timestamp = value => typeof value === 'string' && !Number.isNaN(Date.parse(value));
export function legacyAgentId(owner) {
  const digest = hash(`studio-agent-legacy-import.v1:${ownerId(owner)}`).slice(0, 32);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20)}`;
}
function metadata(id, record) {
  if (!AGENT_ID.test(id || '') || !object(record) || record.schemaVersion !== 1 || !AGENT_ID.test(record.agentId || '') || typeof record.owner !== 'string' || !record.owner || !['draft', 'version', 'production'].includes(record.kind) || !integer(record.version) || !integer(record.revision) || !timestamp(record.createdAt) || !integer(record.bytes) || record.bytes > MAX_AGENT_BYTES || !integer(record.parts) || record.parts !== Math.ceil(record.bytes / AGENT_PART_BYTES) || !/^[a-f0-9]{64}$/u.test(record.sha256 || '')) altered();
  return { id, agentId: record.agentId, owner: record.owner, kind: record.kind, version: record.version, revision: record.revision, createdAt: record.createdAt, bytes: record.bytes, parts: record.parts, sha256: record.sha256 };
}
const publicSnapshot = meta => { const { owner, ...result } = meta; return { ...result, snapshotId: meta.id }; };
function agentRecord(id, record, owner) {
  if (!AGENT_ID.test(id || '') || !record || owner !== undefined && record.owner !== owner) missing();
  if (record.schemaVersion !== 1 || typeof record.owner !== 'string' || !record.owner || !AGENT_ID.test(record.draftSnapshotId || '') || !integer(record.draftVersion) || !integer(record.draftRevision) || !timestamp(record.createdAt) || !timestamp(record.updatedAt)) altered();
  const details = agentDetails(record);
  if (details.name !== record.name || details.description !== record.description || details.whatsapp.phoneNumberId !== record.whatsapp.phoneNumberId || details.whatsapp.displayPhoneNumber !== record.whatsapp.displayPhoneNumber) altered();
  if (record.production != null && (!object(record.production) || !AGENT_ID.test(record.production.snapshotId || '') || !integer(record.production.version) || !integer(record.production.revision) || !timestamp(record.production.publishedAt) || record.production.phoneNumberId !== '' && !/^\d{5,30}$/u.test(record.production.phoneNumberId || ''))) altered();
  return { ...record, id };
}
function visibleAgent(record, workspace) {
  return { id: record.id, name: record.name, description: record.description, whatsapp: structuredClone(record.whatsapp), draftVersion: record.draftVersion, draftRevision: record.draftRevision,
    production: record.production ? structuredClone(record.production) : null, createdAt: record.createdAt, updatedAt: record.updatedAt,
    ...(workspace === undefined ? {} : { workspace }) };
}
function encrypt(bytes, meta, index, key) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(['studio-agent.v1', meta, index])));
  return { iv, ciphertext: Buffer.concat([cipher.update(bytes), cipher.final()]), tag: cipher.getAuthTag() };
}
function decrypt(box, meta, index, key) {
  const iv = Buffer.from(box?.iv || []), tag = Buffer.from(box?.tag || []), ciphertext = Buffer.from(box?.ciphertext || []);
  if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length || ciphertext.length > AGENT_PART_BYTES) throw new Error('Invalid encrypted part');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(JSON.stringify(['studio-agent.v1', meta, index]))); decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** All writes are CAS transactions; snapshots and their encrypted chunks are create-only. */
export function createAgentStore(database, encryptionKey, { now = Date.now, createId = randomUUID, allowedOrigins, loadLegacyPrompts, createLegacyWorkspace } = {}) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32 || typeof database?.runTransaction !== 'function') throw new Error('Invalid private agent store configuration');
  const agents = database.collection(AGENTS_COLLECTION), snapshots = database.collection(AGENT_SNAPSHOTS_COLLECTION), channels = database.collection(AGENT_CHANNELS_COLLECTION);
  const stamp = () => new Date(now()).toISOString();
  const archiveProof = (meta, source) => createHmac('sha256', encryptionKey).update(JSON.stringify(['studio-agent-version-reference.v1', meta, source])).digest('hex');
  function snapshot(content, { agentId, owner, kind, version, revision, createdAt }) {
    const bytes = Buffer.from(JSON.stringify(content));
    if (bytes.length > MAX_AGENT_BYTES) throw new StudioHttpError(413, 'La copia completa del agente supera los 8 MiB.');
    const id = createId(), stored = { schemaVersion: 1, agentId, owner, kind, version, revision, createdAt, bytes: bytes.length, parts: Math.ceil(bytes.length / AGENT_PART_BYTES), sha256: hash(bytes) };
    const meta = metadata(id, stored), ref = snapshots.doc(id);
    const parts = Array.from({ length: meta.parts }, (_, index) => ({ ref: ref.collection('parts').doc(partId(index)), box: encrypt(bytes.subarray(index * AGENT_PART_BYTES, (index + 1) * AGENT_PART_BYTES), meta, index, encryptionKey) }));
    return { id, ref, stored, parts, meta };
  }
  function writeSnapshot(transaction, value) {
    transaction.create(value.ref, value.stored);
    for (const part of value.parts) transaction.create(part.ref, part.box);
  }
  function versionArchive(record, saved, createdAt) {
    // The old draft and all its parts are already create-only. Authenticate a
    // reference rather than writing a second 8 MiB payload in this transaction.
    const id = createId(), stored = { schemaVersion: 1, agentId: record.id, owner: record.owner, kind: 'version', version: record.draftVersion,
      revision: record.draftRevision, createdAt, bytes: saved.bytes, parts: saved.parts, sha256: saved.sha256, sourceSnapshotId: record.draftSnapshotId };
    const meta = metadata(id, stored); stored.archiveProof = archiveProof(meta, stored.sourceSnapshotId);
    return { id, ref: snapshots.doc(id), stored, meta, parts: [] };
  }
  async function readSnapshot(id, expected, transaction, allowArchive = true) {
    if (!AGENT_ID.test(id || '')) missing();
    const ref = snapshots.doc(id), get = reference => transaction ? transaction.get(reference) : reference.get();
    const doc = await get(ref), stored = doc.exists ? doc.data() : null;
    if (!stored || stored.agentId !== expected.agentId || expected.owner !== undefined && stored.owner !== expected.owner) missing();
    try {
      const meta = metadata(id, stored);
      if (stored.sourceSnapshotId !== undefined) {
        if (!allowArchive || meta.kind !== 'version' || !AGENT_ID.test(stored.sourceSnapshotId) || stored.sourceSnapshotId === id || !/^[a-f0-9]{64}$/u.test(stored.archiveProof || '') || !timingSafeEqual(Buffer.from(stored.archiveProof), Buffer.from(archiveProof(meta, stored.sourceSnapshotId)))) throw new Error('Invalid version reference');
        const source = await readSnapshot(stored.sourceSnapshotId, expected, transaction, false);
        if (source.kind !== 'draft' || source.version !== meta.version || source.revision !== meta.revision || source.sha256 !== meta.sha256 || source.bytes !== meta.bytes || source.parts !== meta.parts) throw new Error('Version reference mismatch');
        return { ...publicSnapshot(meta), name: source.name, description: source.description, whatsapp: source.whatsapp, workspace: source.workspace };
      }
      const parts = await Promise.all(Array.from({ length: meta.parts }, (_, index) => get(ref.collection('parts').doc(partId(index)))));
      const bytes = Buffer.concat(parts.map((part, index) => { if (!part.exists) throw new Error('Missing part'); return decrypt(part.data(), meta, index, encryptionKey); }));
      if (bytes.length !== meta.bytes || hash(bytes) !== meta.sha256) throw new Error('Integrity mismatch');
      const content = JSON.parse(bytes.toString('utf8'));
      if (!object(content) || !object(content.workspace) || !object(content.whatsapp) || typeof content.name !== 'string' || typeof content.description !== 'string') throw new Error('Invalid saved content');
      return { ...publicSnapshot(meta), ...content };
    } catch { altered(); }
  }
  async function owned(id, owner, transaction) {
    ownerId(owner); if (!AGENT_ID.test(id || '')) missing();
    const ref = agents.doc(id), doc = transaction ? await transaction.get(ref) : await ref.get();
    return agentRecord(id, doc.exists ? doc.data() : null, owner);
  }
  function cas(record, input) {
    if (!integer(input?.expectedRevision)) invalid('Indicá la revisión que estás editando.');
    if (record.draftRevision !== input.expectedRevision || input.expectedVersion !== undefined && record.draftVersion !== input.expectedVersion) conflict();
  }
  async function current(id, owner) {
    const record = await owned(id, owner), saved = await readSnapshot(record.draftSnapshotId, { agentId: id, owner });
    if (saved.kind !== 'draft' || saved.version !== record.draftVersion || saved.revision !== record.draftRevision || saved.name !== record.name || saved.description !== record.description || saved.whatsapp.phoneNumberId !== record.whatsapp.phoneNumberId || saved.whatsapp.displayPhoneNumber !== record.whatsapp.displayPhoneNumber) altered();
    return { record, saved };
  }
  const contentOf = saved => ({ name: saved.name, description: saved.description, whatsapp: saved.whatsapp, workspace: saved.workspace });
  const store = {
    async create(input, owner) {
      ownerId(owner); const details = agentDetails(input);
      const imported = input.importLegacyPrompts === true;
      const id = imported ? legacyAgentId(owner) : createId();
      if (imported) {
        const existing = await agents.doc(id).get();
        if (existing.exists) { agentRecord(id, existing.data(), owner); return store.load(id, owner); }
      }
      let workspace = input.workspace === undefined ? emptyAgentWorkspace() : input.workspace;
      if (input.importLegacyPrompts !== undefined && typeof input.importLegacyPrompts !== 'boolean') invalid('La importación inicial debe ser explícita.');
      if (input.importLegacyPrompts === true) {
        if (typeof loadLegacyPrompts !== 'function') throw new StudioHttpError(503, 'No está disponible la importación de prompts existentes.');
        if (Array.isArray(workspace.flows) && workspace.flows.length === 0 && Array.isArray(workspace.genericApis) && workspace.genericApis.length === 0 && typeof createLegacyWorkspace === 'function') workspace = { ...workspace, ...await createLegacyWorkspace() };
        const prompts = await loadLegacyPrompts();
        workspace = { ...workspace, prompts };
      }
      workspace = validateAgentWorkspace({ ...workspace, prompts: workspace.prompts ?? [] }, { allowedOrigins });
      const createdAt = stamp(), saved = snapshot({ ...details, workspace }, { agentId: id, owner, kind: 'draft', version: 1, revision: 1, createdAt });
      const record = { schemaVersion: 1, owner, ...details, draftVersion: 1, draftRevision: 1, draftSnapshotId: saved.id, production: null, createdAt, updatedAt: createdAt };
      const created = await database.runTransaction(async transaction => {
        if (imported) {
          const existing = await transaction.get(agents.doc(id));
          if (existing.exists) { agentRecord(id, existing.data(), owner); return false; }
        }
        writeSnapshot(transaction, saved); transaction.create(agents.doc(id), record); return true;
      });
      if (!created) return store.load(id, owner);
      return visibleAgent({ ...record, id }, workspace);
    },
    async list(owner) {
      ownerId(owner); const found = await agents.where('owner', '==', owner).limit(201).get();
      if (found.docs.length > 200) throw new StudioHttpError(413, 'La lista de agentes supera el límite de esta vista.');
      return found.docs.map(doc => visibleAgent(agentRecord(doc.id, doc.data(), owner))).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    },
    async load(id, owner) { const { record, saved } = await current(id, owner); return visibleAgent(record, saved.workspace); },
    async save(id, input, owner) {
      if (input?.importLegacyPrompts !== undefined) invalid('Los prompts globales sólo se importan al crear explícitamente un agente.');
      const { record, saved } = await current(id, owner); cas(record, input);
      const details = agentDetails(input, record), workspace = validateAgentWorkspace(input.workspace === undefined ? saved.workspace : input.workspace, { allowedOrigins });
      const updatedAt = stamp(), revision = record.draftRevision + 1;
      const next = snapshot({ ...details, workspace }, { agentId: id, owner, kind: 'draft', version: record.draftVersion, revision, createdAt: updatedAt });
      const result = await database.runTransaction(async transaction => {
        const live = await owned(id, owner, transaction); cas(live, input); if (live.draftSnapshotId !== record.draftSnapshotId) conflict();
        const update = { ...live, ...details, draftRevision: revision, draftSnapshotId: next.id, updatedAt }; delete update.id;
        writeSnapshot(transaction, next); transaction.set(agents.doc(id), update);
        return visibleAgent({ ...update, id }, workspace);
      });
      return result;
    },
    async newVersion(id, input, owner) {
      const { record, saved } = await current(id, owner); cas(record, input);
      const createdAt = stamp(), content = contentOf(saved), version = record.draftVersion + 1, revision = record.draftRevision + 1;
      const archive = versionArchive(record, saved, createdAt);
      const draft = snapshot(content, { agentId: id, owner, kind: 'draft', version, revision, createdAt });
      return database.runTransaction(async transaction => {
        const live = await owned(id, owner, transaction); cas(live, input); if (live.draftSnapshotId !== record.draftSnapshotId) conflict();
        const update = { ...live, draftVersion: version, draftRevision: revision, draftSnapshotId: draft.id, updatedAt: createdAt }; delete update.id;
        writeSnapshot(transaction, archive); writeSnapshot(transaction, draft); transaction.set(agents.doc(id), update);
        return visibleAgent({ ...update, id }, content.workspace);
      });
    },
    async implement(id, input, owner) {
      const { record, saved } = await current(id, owner); cas(record, input);
      validateAgentImplementation(saved.workspace);
      const content = contentOf(saved), phone = phoneNumberId(saved.whatsapp.phoneNumberId, { empty: false }), publishedAt = stamp();
      const published = snapshot(content, { agentId: id, owner, kind: 'production', version: record.draftVersion, revision: record.draftRevision, createdAt: publishedAt });
      return database.runTransaction(async transaction => {
        const live = await owned(id, owner, transaction); cas(live, input); if (live.draftSnapshotId !== record.draftSnapshotId) conflict();
        const oldPhone = live.production?.phoneNumberId || '';
        const nextChannel = phone ? await transaction.get(channels.doc(phone)) : null;
        const oldChannel = oldPhone && oldPhone !== phone ? await transaction.get(channels.doc(oldPhone)) : null;
        if (nextChannel?.exists && nextChannel.data().agentId !== id) throw new StudioHttpError(409, 'Este número de WhatsApp ya tiene otro agente implementado.');
        if (oldChannel?.exists && (oldChannel.data().agentId !== id || oldChannel.data().snapshotId !== live.production.snapshotId)) throw new StudioHttpError(409, 'La vinculación operativa cambió. Volvé a cargar el agente.');
        const production = { snapshotId: published.id, version: live.draftVersion, revision: live.draftRevision, publishedAt, phoneNumberId: phone };
        const update = { ...live, production, updatedAt: publishedAt }; delete update.id;
        writeSnapshot(transaction, published);
        if (oldChannel?.exists) transaction.delete(channels.doc(oldPhone));
        if (phone) transaction.set(channels.doc(phone), { schemaVersion: 1, agentId: id, owner, ...production });
        transaction.set(agents.doc(id), update);
        return visibleAgent({ ...update, id }, content.workspace);
      });
    },
    async history(id, owner) {
      await owned(id, owner); const found = await snapshots.where('agentId', '==', id).limit(1001).get();
      if (found.docs.length > 1000) throw new StudioHttpError(413, 'El historial supera el límite de esta vista.');
      return found.docs.map(doc => { const meta = metadata(doc.id, doc.data()); if (meta.owner !== owner) altered(); return publicSnapshot(meta); }).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.revision - a.revision || a.id.localeCompare(b.id));
    },
    async loadSnapshot(id, snapshotId, owner) { await owned(id, owner); return readSnapshot(snapshotId, { agentId: id, owner }); },
    /** Internal only: caller must already have verified the WhatsApp webhook signature. */
    async loadPublishedAgent(phone) {
      phoneNumberId(phone, { empty: false });
      return database.runTransaction(async transaction => {
        const channelDoc = await transaction.get(channels.doc(phone)); if (!channelDoc.exists) return null;
        const channel = channelDoc.data();
        if (channel.schemaVersion !== 1 || !AGENT_ID.test(channel.agentId || '') || !AGENT_ID.test(channel.snapshotId || '') || channel.phoneNumberId !== phone) altered();
        const agentDoc = await transaction.get(agents.doc(channel.agentId));
        const record = agentRecord(channel.agentId, agentDoc.exists ? agentDoc.data() : null);
        if (!record.production || record.production.phoneNumberId !== phone || record.production.snapshotId !== channel.snapshotId || record.production.version !== channel.version || record.production.revision !== channel.revision || record.production.publishedAt !== channel.publishedAt || record.owner !== channel.owner) altered();
        const saved = await readSnapshot(channel.snapshotId, { agentId: record.id, owner: record.owner }, transaction);
        if (saved.kind !== 'production' || saved.version !== channel.version || saved.revision !== channel.revision || saved.createdAt !== record.production.publishedAt || saved.whatsapp.phoneNumberId !== phone) altered();
        return { agentId: record.id, id: record.id, owner: record.owner, snapshotId: saved.id, version: saved.version, revision: saved.revision, publishedAt: record.production.publishedAt, phoneNumberId: phone, ...contentOf(saved) };
      });
    },
  };
  return store;
}
