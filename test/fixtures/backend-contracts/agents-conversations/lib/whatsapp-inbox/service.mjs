import { publicConversation } from './store.mjs';
import {normalizeWhatsAppPayload,whatsAppPayloadMetadata} from '../whatsapp-simple/reservation-outbound.mjs';

const ID = /^[a-f0-9]{64}$/u;
const PHONE = /^[1-9]\d{6,14}$/u;
const SOURCES = new Set(['bot', 'operator']);
export class InboxError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.statusCode = status; this.code = code; }
}
const invalid = (message = 'Revisá los datos de la conversación.') => { throw new InboxError(400, 'INVALID_INPUT', message); };
const checked = result => { if (result?.error) throw new InboxError(result.error.status, result.error.code, result.error.error); return result; };
const checkId = value => { if (!ID.test(value || '')) invalid(); return value; };
const checkCursor = value => { if (value != null && value !== '' && !ID.test(value)) invalid('La página solicitada no es válida.'); return value || undefined; };
const checkRequestId = value => { if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f]/u.test(value)) invalid('El identificador de envío no es válido.'); return value; };
const checkText = value => { if (typeof value !== 'string' || !value.trim() || value.length > 4096) invalid('Escribí un mensaje de hasta 4096 caracteres.'); return value.trim(); };
const operator = value => { if (typeof value !== 'string' || !value || value.length > 128) invalid('No se pudo identificar al operador.'); return value; };
const mediaMetadata = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const result = {};
  for (const [key, limit] of [['type', 64], ['mediaId', 1024], ['mimeType', 160], ['filename', 1024], ['caption', 4096]]) if (typeof value[key] === 'string' && value[key]) result[key] = value[key].slice(0, limit);
  return Object.keys(result).length ? result : undefined;
};

export function createInboxService({ store, send, phoneNumberId, clock = Date.now }) {
  if (!/^\d+$/u.test(phoneNumberId || '')) throw new InboxError(503, 'NOT_CONFIGURED', 'El número de WhatsApp todavía no está configurado.');
  async function getConversation(id) {
    const value = await store.get(checkId(id));
    if (!value || value.phoneNumberId !== phoneNumberId) throw new InboxError(404, 'NOT_FOUND', 'No se encontró la conversación.');
    return value;
  }

  async function outbound({ conversationId, requestId, text, source, operatorId, lease, contextId, allowOutsideWindow = false, handoffId, pauseAfterSend = false, whatsapp }) {
    checkId(conversationId); checkRequestId(requestId); text = checkText(text);
    if (!SOURCES.has(source)) invalid();
    const payload=whatsapp?normalizeWhatsAppPayload(whatsapp):null;
    if(payload&&source!=='bot')invalid();
    // Reservation media never opens a marketing or outside-window exception.
    const metadata=payload?whatsAppPayloadMetadata(payload):{};
    const conversation = await getConversation(conversationId);
    const started = checked(await store.beginOutbound({ conversationId, requestId, text, source, operatorId, lease, allowOutsideWindow:payload?false:allowOutsideWindow,...metadata,...(handoffId?{handoffId,pauseAfterSend}: {}) }));
    if (started.duplicate) return { conversation: started.conversation, message: started.message, duplicate: true };
    let status = 'uncertain', externalId = null, errorCode;
    try {
      const result = await send({ to: conversation.phone, phoneNumberId, text, requestId,...(payload?{whatsapp:payload}:{}), ...(typeof contextId === 'string' && contextId ? { contextId } : {}) });
      externalId = typeof result === 'string' && result ? result : typeof result?.message_id === 'string' && result.message_id ? result.message_id : null;
      if (externalId) status = 'sent';
    } catch (error) {
      status = error?.definitiveRejection ? 'failed' : 'uncertain';
      if (Number.isInteger(error?.graphCode)) errorCode = error.graphCode;
    }
    // A persistence failure after the network call is deliberately never retried.
    return checked(await store.finishOutbound({ conversationId, messageId: started.message.id, lease: started.lease, status, externalId, errorCode }));
  }

  return {
    async list({ cursor, limit } = {}) {
      checkCursor(cursor);
      const result = checked(await store.list({ cursor: cursor || undefined, limit: Number.isInteger(limit) ? Math.max(1, Math.min(limit, 100)) : 40, phoneNumberId }));
      // This panel is scoped to the configured business number, even after rotation.
      return { ...result, conversations: result.conversations.filter(value => value.phoneNumberId === phoneNumberId) };
    },
    async messages({ conversationId, before, limit } = {}) {
      await getConversation(conversationId); checkCursor(before);
      return checked(await store.messages({ conversationId, before: before || undefined, limit: Number.isInteger(limit) ? Math.max(1, Math.min(limit, 100)) : 60 }));
    },
    async pause({ conversationId, operatorId }) { await getConversation(conversationId); return checked(await store.setPaused(conversationId, true, operator(operatorId))); },
    async resume({ conversationId, operatorId }) { await getConversation(conversationId); return checked(await store.setPaused(conversationId, false, operator(operatorId))); },
    async resolveHandoff({conversationId,handoffId,operatorId}){await getConversation(conversationId);checkId(handoffId);return checked(await store.resolveHandoff({conversationId,handoffId,operatorId:operator(operatorId)}));},
    async pauseForHandoff({conversationId,handoffId}){await getConversation(conversationId);checkId(handoffId);return checked(await store.pauseForHandoff({conversationId,handoffId}));},
    async reply({ conversationId, text, requestId, operatorId }) { return outbound({ conversationId, text, requestId, source: 'operator', operatorId: operator(operatorId) }); },
    async receive(event) {
      if (event?.phoneNumberId !== phoneNumberId || !PHONE.test(event?.from || '') || typeof event.id !== 'string' || !event.id || event.id.length > 1024 || typeof event.text !== 'string' || event.text.length > 16384 || !Number.isFinite(event.timestamp) || event.timestamp <= 0 || event.timestamp * 1000 > clock() + 120000) return false;
      return checked(await store.recordInbound({ id: event.id, from: event.from, phoneNumberId, text: event.text, timestamp: event.timestamp, type: typeof event.type === 'string' ? event.type.slice(0, 64) : 'text', contactName: typeof event.contactName === 'string' ? event.contactName.trim().slice(0, 160) : '', media: mediaMetadata(event.media) }));
    },
    async ensureConversation(event) {
      if (event?.phoneNumberId !== phoneNumberId || !PHONE.test(event?.from || '')) invalid();
      return checked(await store.ensureConversation({ from: event.from, phoneNumberId, contactName: typeof event.contactName === 'string' ? event.contactName.trim().slice(0, 160) : '' }));
    },
    async claimBotTurn(conversationId) { await getConversation(conversationId); return checked(await store.claimBot(conversationId)); },
    async renewBotTurn(lease){if(!lease||!ID.test(lease.conversationId||'')||typeof lease.token!=='string')invalid();await getConversation(lease.conversationId);return checked(await store.renewBot(lease));},
    async releaseBotTurn(lease) { if (!lease || !ID.test(lease.conversationId || '') || typeof lease.token !== 'string') return false; return store.releaseBot(lease); },
    async sendBot({ lease, requestId, text, contextId, allowOutsideWindow = false, handoffId, pauseAfterSend = false, whatsapp }) {
      if (!lease || !ID.test(lease.conversationId || '') || typeof lease.token !== 'string') invalid();
      if(handoffId!=null)checkId(handoffId);
      if(pauseAfterSend&&!handoffId)invalid();
      return outbound({ conversationId: lease.conversationId, requestId, text, contextId, lease, source: 'bot', allowOutsideWindow: allowOutsideWindow === true,handoffId,pauseAfterSend:pauseAfterSend===true,whatsapp });
    },
    async recordDelivery(event) {
      if (event?.phoneNumberId !== phoneNumberId || !PHONE.test(event?.recipientId || '') || typeof event.id !== 'string' || !event.id || event.id.length > 1024 || !['sent', 'delivered', 'read', 'failed'].includes(event.status) || !Number.isFinite(event.timestamp) || event.timestamp <= 0 || event.timestamp * 1000 > clock() + 120000) return false;
      return store.recordDelivery(event);
    },
    async get(conversationId) { return { conversation: publicConversation(await getConversation(conversationId)) }; },
  };
}
