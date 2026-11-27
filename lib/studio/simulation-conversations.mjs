const SIMULATION_ID = /^studio_[A-Za-z0-9_-]{1,121}$/u;
const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const LIST_PREFIX = 'simlist_';
const MESSAGE_PREFIX = 'simmsg_';
const LIST_LIMIT = 40;
const LIST_SCAN_LIMIT = 400;
const MESSAGE_LIMIT = 60;
const ARCHIVE_BLOCK_LIMIT = 100;
const METADATA_FIELDS = [
  'conversacion_simple.actualizado', 'conversacion_simple.contexto.nombre_usuario',
  'conversacion_simple.contexto.nombre_titular', 'conversacion_simple.contexto.telefono_conversacion',
  'conversacion_simple.contexto.telefono', 'conversacion_simple.historial_conversacion',
  'conversacion_simple.historial_archivo.total', 'conversation_profile.contact_name',
  'conversation_profile.phone', 'timestamp_inicio',
];
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

export class SimulationConversationError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.statusCode = status; this.code = code; }
}
const invalid = (message = 'La página de simulaciones solicitada no es válida.') => { throw new SimulationConversationError(400, 'INVALID_CURSOR', message); };
const notFound = () => { throw new SimulationConversationError(404, 'NOT_FOUND', 'No se encontró esa conversación de simulación.'); };

function millis(value) {
  let result;
  if (typeof value?.toMillis === 'function') { try { result = value.toMillis(); } catch { return null; } }
  else if (value instanceof Date) result = value.getTime();
  else if (typeof value === 'number') result = value;
  else if (typeof value === 'string' && value) result = Date.parse(value);
  else if (object(value) && Number.isFinite(value.seconds ?? value._seconds)) result = (value.seconds ?? value._seconds) * 1000 + Math.floor((value.nanoseconds ?? value._nanoseconds ?? 0) / 1_000_000);
  return Number.isFinite(result) && result > 0 && result <= 8_640_000_000_000_000 ? result : null;
}

function name(value) {
  if (typeof value !== 'string') return '';
  const result = value.trim();
  return result.length <= 160 && /^[\p{L}\p{M}][\p{L}\p{M} .’'\-]{0,159}$/u.test(result) ? result : '';
}
function phone(value) {
  if (typeof value !== 'string') return '';
  const result = value.trim(), digits = result.replace(/\D/gu, '');
  return /^[+\d\s().-]{7,80}$/u.test(result) && digits.length >= 7 && digits.length <= 15 ? result : '';
}

function message(value, sequence, conversationId) {
  if (!object(value) || !['user', 'assistant'].includes(value.role) || typeof value.content !== 'string' || !value.content.trim() || !Number.isSafeInteger(sequence) || sequence < 0) return null;
  return {
    id: `simulation:${conversationId}:${sequence}`, sequence,
    source: value.role === 'user' ? 'guest' : 'bot',
    direction: value.role === 'user' ? 'inbound' : 'outbound', text: value.content,
    // Archive blocks have a creation time, not a timestamp for every utterance.
    createdAt: millis(value.createdAt) ?? millis(value.timestamp) ?? millis(value.creado_en),
  };
}
function inlineMessages(data, id) {
  const raw = data?.conversacion_simple?.historial_conversacion;
  return Array.isArray(raw) ? raw.map((value, index) => message(value, index, id)).filter(Boolean) : [];
}
function metadata(id, data, latest) {
  const state = object(data?.conversacion_simple) ? data.conversacion_simple : {};
  const context = object(state.contexto) ? state.contexto : {};
  const profile = object(data?.conversation_profile) ? data.conversation_profile : {};
  const last = latest || inlineMessages(data, id).at(-1);
  return {
    id, contactName: name(context.nombre_usuario) || name(context.nombre_titular) || name(profile.contact_name),
    phone: phone(context.telefono_conversacion) || phone(context.telefono) || phone(profile.phone),
    preview: last?.text.slice(0, 200) || '', updatedAt: millis(state.actualizado) ?? millis(data?.timestamp_inicio),
    lastDirection: last?.direction || null, source: 'simulation', readOnly: true,
  };
}
function hasHistory(data, id) {
  return inlineMessages(data, id).length > 0 || (Number.isSafeInteger(data?.conversacion_simple?.historial_archivo?.total) && data.conversacion_simple.historial_archivo.total > 0);
}
function encodeCursor(snapshot) {
  return LIST_PREFIX + Buffer.from(JSON.stringify({ v: 1, id: snapshot.id }), 'utf8').toString('base64url');
}
function decodeCursor(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > 512 || !value.startsWith(LIST_PREFIX) || !/^[A-Za-z0-9_-]+$/u.test(value.slice(LIST_PREFIX.length))) invalid();
  let decoded;
  try { decoded = JSON.parse(Buffer.from(value.slice(LIST_PREFIX.length), 'base64url').toString('utf8')); } catch { invalid(); }
  if (!object(decoded) || decoded.v !== 1 || !DOCUMENT_ID.test(decoded.id || '')) invalid();
  return decoded.id;
}
function messageBoundary(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^simmsg_\d{1,16}$/u.test(value)) invalid('La página de mensajes de simulación no es válida.');
  const boundary = Number(value.slice(MESSAGE_PREFIX.length));
  if (!Number.isSafeInteger(boundary) || boundary < 0) invalid();
  return boundary;
}
function archivedMessages(blocks, id, boundary = Infinity) {
  const values = new Map();
  for (const document of blocks) {
    const block = document.data();
    if (!Number.isSafeInteger(block?.desde) || !Number.isSafeInteger(block?.hasta) || block.desde < 0 || block.hasta < block.desde || !Array.isArray(block.mensajes)) continue;
    for (const raw of block.mensajes) {
      const index = raw?.indice;
      if (!Number.isSafeInteger(index) || index < block.desde || index > block.hasta || index >= boundary || values.has(index)) continue;
      const visible = message(raw, index, id);
      if (visible) values.set(index, visible);
    }
  }
  return [...values.values()].sort((a, b) => b.sequence - a.sequence);
}

/** Existing persisted simulator transcripts only. This store never writes data,
 * imports browser state, resumes a session, or exposes a real WhatsApp session.
 * Sessions without conversacion_simple.actualizado are excluded by Firestore's
 * ordered query; browser-only/older handlers do not have a persisted transcript.
 */
export function createSimulationConversationStore({ firestore }) {
  const sessions = firestore.collection('sesiones_temp');
  return {
    async list({ cursor } = {}) {
      const cursorId = decodeCursor(cursor);
      let after = null;
      if (cursorId) {
        after = await sessions.doc(cursorId).get();
        if (!after.exists || !object(after.data()?.conversacion_simple) || millis(after.data().conversacion_simple.actualizado) == null) invalid();
      }
      const base = sessions.select(...METADATA_FIELDS).orderBy('conversacion_simple.actualizado', 'desc');
      const conversations = [];
      let scanned = 0, last = after, more = false;
      while (scanned < LIST_SCAN_LIMIT && conversations.length < LIST_LIMIT) {
        const batchSize = Math.min(50, LIST_SCAN_LIMIT - scanned);
        const result = await (last ? base.startAfter(last) : base).limit(batchSize + 1).get();
        let consumed = 0;
        for (const document of result.docs.slice(0, batchSize)) {
          last = document; consumed++; scanned++;
          if (SIMULATION_ID.test(document.id) && hasHistory(document.data(), document.id)) conversations.push(metadata(document.id, document.data()));
          if (conversations.length === LIST_LIMIT) break;
        }
        more = result.docs.length > consumed;
        if (!more) break;
      }
      return { conversations, nextCursor: more && last ? encodeCursor(last) : null };
    },

    async messages({ conversationId, before } = {}) {
      // Check before any database read; arbitrary real session IDs are rejected.
      if (typeof conversationId !== 'string' || !SIMULATION_ID.test(conversationId)) notFound();
      const boundary = messageBoundary(before);
      const ref = sessions.doc(conversationId), snapshot = await ref.get();
      if (!snapshot.exists || !object(snapshot.data()?.conversacion_simple)) notFound();
      const data = snapshot.data();
      const archive = ref.collection('mensajes_conversacion').select('desde', 'hasta', 'mensajes').orderBy('desde', 'desc');
      const latest = await archive.limit(1).get();
      let values, hasMore = false;
      if (latest.docs.length) {
        const result = await (boundary == null ? archive : archive.where('desde', '<', boundary)).limit(ARCHIVE_BLOCK_LIMIT + 1).get();
        values = archivedMessages(result.docs.slice(0, ARCHIVE_BLOCK_LIMIT), conversationId, boundary ?? Infinity);
        hasMore = result.docs.length > ARCHIVE_BLOCK_LIMIT;
        const selected = values.slice(0, MESSAGE_LIMIT), oldest = selected.at(-1)?.sequence;
        const lastScannedStart = result.docs[Math.min(result.docs.length, ARCHIVE_BLOCK_LIMIT) - 1]?.data()?.desde;
        const next = values.length > MESSAGE_LIMIT ? oldest : hasMore ? (oldest ?? lastScannedStart) : null;
        const lastVisible = archivedMessages(latest.docs, conversationId)[0];
        return { conversation: metadata(conversationId, data, lastVisible), messages: selected.reverse(), nextCursor: Number.isSafeInteger(next) && next >= 0 ? `${MESSAGE_PREFIX}${next}` : null };
      }
      // Legacy transcripts live wholly in the document; never append this recent
      // window to an archive, which would duplicate the newest messages.
      values = inlineMessages(data, conversationId).filter(value => boundary == null || value.sequence < boundary).reverse();
      const selected = values.slice(0, MESSAGE_LIMIT);
      return { conversation: metadata(conversationId, data), messages: selected.reverse(), nextCursor: values.length > MESSAGE_LIMIT ? `${MESSAGE_PREFIX}${selected[0].sequence}` : null };
    },
  };
}
