import { createHash, randomUUID } from 'node:crypto';

export const INBOX_COLLECTION = 'whatsapp_conversations';
export const DELIVERY_COLLECTION = 'whatsapp_message_deliveries';
export const LEASE_MS = 45_000;
export const REPLY_WINDOW_MS = 86_400_000;
const hash = value => createHash('sha256').update(value).digest('hex');
export const conversationIdFor = (phoneNumberId, from) => hash(`${phoneNumberId}:${from}`);
const messageIdFor = (source, requestId) => hash(`${source}:${requestId}`);
const clone = value => structuredClone(value);
const fail = (status, code, error) => ({ error: { status, code, error } });
const rank = { sending: 0, uncertain: 1, sent: 2, failed: 3, delivered: 4, read: 5 };
const handoffReasons=new Set(['guest_requested','pending_management','conversation_closed']);
const handoffStates=new Set(['pending','in_progress','resolved']);
const handoffNotifications=new Set(['pending_configuration','sent','uncertain','rejected','not_required']);
function publicHandoff(value){
  if(!value||!/^[a-f0-9]{64}$/u.test(value.id||'')||!handoffReasons.has(value.reason)||!handoffStates.has(value.status))return null;
  const replies=Array.isArray(value.replies)?value.replies.filter(reply=>reply&&/^[a-f0-9]{64}$/u.test(reply.id||'')&&typeof reply.text==='string').slice(-5).map(reply=>({id:reply.id,text:reply.text.slice(0,2000),receivedAt:Number.isFinite(reply.receivedAt)?reply.receivedAt:null,propertyLabel:typeof reply.propertyLabel==='string'?reply.propertyLabel.slice(0,240):'',unitLabels:Array.isArray(reply.unitLabels)?reply.unitLabels.filter(label=>typeof label==='string').slice(0,24).map(label=>label.slice(0,240)):[],guestStatus:['pending_manual','sent','uncertain','rejected','pending_configuration'].includes(reply.guestStatus)?reply.guestStatus:'pending_manual'})):[];
  return{id:value.id,reason:value.reason,status:value.status,requestedAt:Number.isFinite(value.requestedAt)?value.requestedAt:null,summary:typeof value.summary==='string'?value.summary.slice(0,3500):'',notificationStatus:handoffNotifications.has(value.notificationStatus)?value.notificationStatus:'pending_configuration',propertyLabels:Array.isArray(value.propertyLabels)?value.propertyLabels.filter(label=>typeof label==='string').slice(0,24).map(label=>label.slice(0,240)):[],...(replies.length?{replies}:{})};
}

// Delivery callbacks may arrive out of order, including before the send response.
export function mergeDeliveryStatus(previous, next) {
  return (rank[next] ?? -1) > (rank[previous] ?? -1) ? next : previous;
}

export function publicConversation(value) {
  if (!value) return null;
  const { id, contactName, phone, preview, updatedAt, botPaused, lastDirection, lastInboundAt, phoneNumberId } = value;
  const handoff=publicHandoff(value.handoff);
  return { id, contactName: contactName || '', phone, preview: preview || '', updatedAt, botPaused: Boolean(botPaused), lastDirection, lastInboundAt: lastInboundAt || null, phoneNumberId,...(handoff?{handoff}:{}) };
}

export function publicMessage(value) {
  if (!value) return null;
  const { id, requestId, direction, text, createdAt, source, status, externalId, errorCode, operatorId, type, media } = value;
  return { id, requestId, direction, text, createdAt, source, status, ...(externalId ? { externalId } : {}), ...(Number.isInteger(errorCode) ? { errorCode } : {}), ...(operatorId ? { operatorId } : {}), ...(type ? { type } : {}), ...(media ? { media: clone(media) } : {}) };
}

export function createFirestoreInboxStore({ firestore, clock = Date.now, randomId = randomUUID }) {
  const collection = firestore.collection(INBOX_COLLECTION);
  const conversationRef = id => collection.doc(id);
  const messageRef = (id, messageId) => conversationRef(id).collection('messages').doc(messageId);
  const deliveryRef = externalId => firestore.collection(DELIVERY_COLLECTION).doc(hash(externalId));
  const messageForRead = value => publicMessage(value.status === 'sending' && value.sendStartedAt + LEASE_MS <= clock() ? { ...value, status: 'uncertain' } : value);

  async function expiredSending(tx, conversation) {
    const lease = conversation?.lease;
    if (lease?.stage !== 'sending' || !lease.messageId || lease.until > clock()) return null;
    const ref = messageRef(conversation.id, lease.messageId), snapshot = await tx.get(ref);
    return snapshot.exists && snapshot.data().status === 'sending' ? ref : null;
  }

  return {
    async get(id) {
      const snapshot = await conversationRef(id).get();
      return snapshot.exists ? clone(snapshot.data()) : null;
    },

    async ensureConversation({ from, phoneNumberId, contactName }) {
      const id = conversationIdFor(phoneNumberId, from), ref = conversationRef(id);
      return firestore.runTransaction(async tx => {
        const snapshot = await tx.get(ref);
        if (snapshot.exists) return { conversation: publicConversation(snapshot.data()) };
        const conversation = { id, phone: from, phoneNumberId, contactName: contactName || '', botPaused: false, createdAt: clock(), updatedAt: clock(), preview: '', lastDirection: null };
        tx.set(ref, conversation);
        return { conversation: publicConversation(conversation) };
      });
    },

    async list({ cursor, limit = 40, phoneNumberId } = {}) {
      let query = collection.orderBy('updatedAt', 'desc');
      if (cursor) {
        const snapshot = await conversationRef(cursor).get();
        if (!snapshot.exists) return fail(400, 'INVALID_CURSOR', 'La página de conversaciones ya no está disponible.');
        query = query.startAfter(snapshot);
      }
      if (phoneNumberId !== undefined) {
        if (typeof phoneNumberId !== 'string' || !/^\d{5,30}$/u.test(phoneNumberId)) return fail(400, 'INVALID_PHONE', 'El número operativo no es válido.');
        // Scan the existing ordered index in bounded pages. Filtering only the
        // first global page could hide every conversation of this number.
        const conversations = [];
        let scanned = 0, last = null, more = false, page = query;
        while (scanned < 400 && conversations.length < limit) {
          const size = Math.min(50, 400 - scanned), result = await page.limit(size + 1).get();
          let consumed = 0;
          for (const document of result.docs.slice(0, size)) {
            consumed++; scanned++; last = document;
            if (document.data().phoneNumberId === phoneNumberId) conversations.push(publicConversation(document.data()));
            if (conversations.length === limit) break;
          }
          more = result.docs.length > consumed;
          if (!more || !last) break;
          page = collection.orderBy('updatedAt', 'desc').startAfter(last);
        }
        return { conversations, nextCursor: more && last ? last.id : null };
      }
      const snapshot = await query.limit(limit + 1).get(), documents = snapshot.docs.slice(0, limit);
      return { conversations: documents.map(doc => publicConversation(doc.data())), nextCursor: snapshot.docs.length > limit ? documents.at(-1).id : null };
    },

    async messages({ conversationId, before, limit = 60 }) {
      const conversation = await this.get(conversationId);
      if (!conversation) return fail(404, 'NOT_FOUND', 'No se encontró la conversación.');
      let query = conversationRef(conversationId).collection('messages').orderBy('createdAt', 'desc');
      if (before) {
        const snapshot = await messageRef(conversationId, before).get();
        if (!snapshot.exists) return fail(400, 'INVALID_CURSOR', 'La página de mensajes ya no está disponible.');
        query = query.startAfter(snapshot);
      }
      const snapshot = await query.limit(limit + 1).get(), documents = snapshot.docs.slice(0, limit);
      return { conversation: publicConversation(conversation), messages: documents.map(doc => messageForRead(doc.data())).reverse(), nextCursor: snapshot.docs.length > limit ? documents.at(-1).id : null };
    },

    async recordInbound(event) {
      const id = conversationIdFor(event.phoneNumberId, event.from), ref = conversationRef(id);
      const messageId = messageIdFor('guest', event.id), msgRef = messageRef(id, messageId);
      return firestore.runTransaction(async tx => {
        const [current, previous] = await Promise.all([tx.get(ref), tx.get(msgRef)]);
        const data = current.exists ? current.data() : { id, phone: event.from, phoneNumberId: event.phoneNumberId, botPaused: false, createdAt: clock() };
        if (previous.exists) return { conversation: publicConversation(data), message: publicMessage(previous.data()), duplicate: true };
        const createdAt = event.timestamp * 1000;
        const message = { id: messageId, requestId: event.id, externalId: event.id, direction: 'inbound', source: 'guest', status: 'received', text: event.text, type: event.type || 'text', createdAt, receivedAt: clock(), ...(event.media ? { media: clone(event.media) } : {}) };
        const conversation = { ...data, lastInboundAt: Math.max(data.lastInboundAt || 0, createdAt), ...(event.contactName ? { contactName: event.contactName } : {}) };
        if (!data.updatedAt || createdAt >= data.updatedAt) Object.assign(conversation, { updatedAt: createdAt, preview: event.text.slice(0, 200), lastDirection: 'inbound' });
        tx.set(msgRef, message); tx.set(ref, conversation);
        return { conversation: publicConversation(conversation), message: publicMessage(message), duplicate: false };
      });
    },

    async setPaused(id, paused, operatorId) {
      return firestore.runTransaction(async tx => {
        const ref = conversationRef(id), snapshot = await tx.get(ref);
        if (!snapshot.exists) return fail(404, 'NOT_FOUND', 'No se encontró la conversación.');
        const next = { ...snapshot.data(), botPaused: paused, pauseChangedAt: clock(), pauseChangedBy: operatorId || null };
        if(paused&&next.handoff?.status==='pending'){
          const caseRef=ref.collection('handoffs').doc(next.handoff.id),caseSnapshot=await tx.get(caseRef);
          next.handoff={...next.handoff,status:'in_progress'};
          if(caseSnapshot.exists)tx.set(caseRef,{status:'in_progress',takenBy:operatorId,takenAt:clock()},{merge:true});
        }
        tx.set(ref, next);
        return { conversation: publicConversation(next) };
      });
    },

    async resolveHandoff({conversationId,handoffId,operatorId}){
      return firestore.runTransaction(async tx=>{
        const ref=conversationRef(conversationId),caseRef=ref.collection('handoffs').doc(handoffId);
        const[snapshot,caseSnapshot]=await Promise.all([tx.get(ref),tx.get(caseRef)]);
        if(!snapshot.exists)return fail(404,'NOT_FOUND','No se encontró la conversación.');
        const current=snapshot.data();
        if(current.handoff?.id!==handoffId||!caseSnapshot.exists)return fail(409,'HANDOFF_CHANGED','El seguimiento cambió. Actualizá la conversación antes de resolverlo.');
        const next={...current,handoff:{...current.handoff,status:'resolved'}};
        tx.set(ref,next);tx.set(caseRef,{status:'resolved',resolvedAt:clock(),resolvedBy:operatorId},{merge:true});
        return{conversation:publicConversation(next)};
      });
    },

    async pauseForHandoff({conversationId,handoffId}){
      return firestore.runTransaction(async tx=>{
        const ref=conversationRef(conversationId),snapshot=await tx.get(ref);
        if(!snapshot.exists)return fail(404,'NOT_FOUND','No se encontró la conversación.');
        const current=snapshot.data();
        if(current.handoff?.id!==handoffId||current.handoff.reason!=='guest_requested'||current.handoff.status!=='pending')return fail(409,'HANDOFF_CHANGED','El seguimiento cambió.');
        if(current.botPaused)return{conversation:publicConversation(current)};
        const next={...current,botPaused:true,pauseChangedAt:clock(),pauseChangedBy:`handoff:${handoffId}`};
        tx.set(ref,next);return{conversation:publicConversation(next)};
      });
    },

    async claimBot(id) {
      const token = randomId();
      return firestore.runTransaction(async tx => {
        const ref = conversationRef(id), snapshot = await tx.get(ref);
        if (!snapshot.exists) return fail(404, 'NOT_FOUND', 'No se encontró la conversación.');
        const current = snapshot.data();
        if (current.botPaused) return { status: 'paused' };
        if (current.lease?.until > clock()) return { status: 'busy' };
        const expired = await expiredSending(tx, current);
        const lease = { conversationId: id, token, until: clock() + LEASE_MS, source: 'bot', stage: 'processing' };
        if (expired) tx.set(expired, { status: 'uncertain', updatedAt: clock() }, { merge: true });
        tx.set(ref, { lease }, { merge: true });
        return { status: 'claimed', lease };
      });
    },

    async releaseBot(lease) {
      return firestore.runTransaction(async tx => {
        const ref = conversationRef(lease.conversationId), snapshot = await tx.get(ref);
        if (snapshot.data()?.lease?.token !== lease.token) return false;
        tx.set(ref, { lease: null }, { merge: true });
        return true;
      });
    },

    async renewBot(lease){
      return firestore.runTransaction(async tx=>{
        const ref=conversationRef(lease.conversationId),snapshot=await tx.get(ref);
        if(!snapshot.exists)return{status:'lost'};
        const current=snapshot.data();
        if(current.botPaused)return{status:'paused'};
        if(current.lease?.token!==lease.token||current.lease.stage!=='processing'||current.lease.until<=clock())return{status:'lost'};
        const renewed={...current.lease,until:clock()+LEASE_MS};
        tx.set(ref,{lease:renewed},{merge:true});return{status:'claimed',lease:renewed};
      });
    },

    async beginOutbound({ conversationId, requestId, text, source, operatorId, lease, allowOutsideWindow = false, handoffId, pauseAfterSend = false, payloadHash, type, media }) {
      const messageId = messageIdFor(source, requestId), token = source === 'bot' ? lease?.token : randomId();
      return firestore.runTransaction(async tx => {
        const ref = conversationRef(conversationId), msgRef = messageRef(conversationId, messageId);
        const [snapshot, previous, handoffSnapshot] = await Promise.all([tx.get(ref), tx.get(msgRef),handoffId?tx.get(ref.collection('handoffs').doc(handoffId)):Promise.resolve(null)]);
        if (!snapshot.exists) return fail(404, 'NOT_FOUND', 'No se encontró la conversación.');
        const current = snapshot.data();
        if (previous.exists) {
          const existing = previous.data();
          if (existing.text !== text || existing.source !== source || (existing.payloadHash||null)!==(payloadHash||null)) return fail(409, 'REQUEST_CONFLICT', 'Ese identificador de envío ya se usó para otro mensaje.');
          // A retried human notice may already be accepted while an operator
          // has since resumed the bot. Restore that same pending case's pause
          // in this transaction without sending the notice again.
          let duplicateConversation=current;
          if(pauseAfterSend&&source==='bot'&&!current.botPaused&&current.handoff?.id===handoffId&&current.handoff.reason==='guest_requested'&&current.handoff.status==='pending'&&handoffSnapshot?.exists&&handoffSnapshot.data().guestNotice===text&&requestId===`handoff:notice:${handoffId}`){
            duplicateConversation={...current,botPaused:true,pauseChangedAt:clock(),pauseChangedBy:`handoff:${handoffId}`};
            tx.set(ref,duplicateConversation);
          }
          if (existing.status === 'sending' && existing.sendStartedAt + LEASE_MS <= clock()) {
            existing.status = 'uncertain'; tx.set(msgRef, { status: 'uncertain', updatedAt: clock() }, { merge: true });
          }
          return { conversation: publicConversation(duplicateConversation), message: publicMessage(existing), duplicate: true };
        }
        // Human ownership and pause persist even when a bot send is already
        // running. Read the private case before either success or rejection.
        let takenCaseRef=null;
        if(source==='operator'&&current.handoff?.status==='pending'){
          const caseRef=ref.collection('handoffs').doc(current.handoff.id),caseSnapshot=handoffSnapshot?.id===current.handoff.id?handoffSnapshot:await tx.get(caseRef);
          if(caseSnapshot?.exists)takenCaseRef=caseRef;
        }
        let paused = source === 'operator' ? { ...current, botPaused: true, pauseChangedAt: clock(), pauseChangedBy: operatorId || null,...(current.handoff?.status==='pending'?{handoff:{...current.handoff,status:'in_progress'}}:{}) } : current;
        const reject = (status, code, error) => {
          if (source === 'operator') {
            if(takenCaseRef)tx.set(takenCaseRef,{status:'in_progress',takenBy:operatorId,takenAt:clock()},{merge:true});
            tx.set(ref, paused);
          }
          return fail(status, code, error);
        };
        if (source === 'bot') {
          if (current.botPaused) return reject(409, 'BOT_PAUSED', 'El bot está pausado en esta conversación.');
          if (!lease || current.lease?.token !== lease.token || current.lease.until <= clock()) return reject(409, 'LEASE_LOST', 'El turno del bot ya no está disponible.');
          if (current.lease.stage === 'sending') return reject(409, 'CONVERSATION_BUSY', 'Hay un envío en curso.');
        } else if (current.lease?.until > clock()) return reject(409, 'CONVERSATION_BUSY', 'El bot ya tiene un turno en curso. Quedó pausado; esperá unos segundos antes de enviar.');
        if (!(source === 'bot' && allowOutsideWindow) && (!Number.isFinite(current.lastInboundAt) || clock() - current.lastInboundAt >= REPLY_WINDOW_MS)) return reject(409, 'WINDOW_CLOSED', 'Pasaron 24 horas desde el último mensaje del contacto. Para responder por acá, esperá un nuevo mensaje suyo.');
        if(pauseAfterSend){
          if(source!=='bot'||current.handoff?.id!==handoffId||current.handoff.reason!=='guest_requested'||current.handoff.status!=='pending'||!handoffSnapshot?.exists||handoffSnapshot.data().guestNotice!==text||requestId!==`handoff:notice:${handoffId}`)return reject(409,'HANDOFF_CHANGED','El aviso de derivación no coincide con el seguimiento actual.');
          paused={...current,botPaused:true,pauseChangedAt:clock(),pauseChangedBy:`handoff:${handoffId}`};
        }
        const expired = source === 'operator' ? await expiredSending(tx, current) : null;
        const message = { id: messageId, requestId, direction: 'outbound', source, text, status: 'sending', createdAt: clock(), sendStartedAt: clock(), ...(operatorId ? { operatorId } : {}),...(payloadHash?{payloadHash,type,...(media?{media:clone(media)}:{})}:{}) };
        const sendingLease = { conversationId, token, until: clock() + LEASE_MS, source, stage: 'sending', messageId };
        if(takenCaseRef)tx.set(takenCaseRef,{status:'in_progress',takenBy:operatorId,takenAt:clock()},{merge:true});
        if (expired) tx.set(expired, { status: 'uncertain', updatedAt: clock() }, { merge: true });
        tx.set(msgRef, message);
        tx.set(ref, { ...paused, lease: sendingLease, updatedAt: clock(), preview: text.slice(0, 200), lastDirection: 'outbound' });
        return { conversation: publicConversation({ ...paused, updatedAt: clock(), preview: text.slice(0, 200), lastDirection: 'outbound' }), message: publicMessage(message), lease: sendingLease, duplicate: false };
      });
    },

    async finishOutbound({ conversationId, messageId, lease, status, externalId, errorCode }) {
      return firestore.runTransaction(async tx => {
        const ref = conversationRef(conversationId), msgRef = messageRef(conversationId, messageId);
        const [snapshot, messageSnapshot, deliverySnapshot] = await Promise.all([tx.get(ref), tx.get(msgRef), externalId ? tx.get(deliveryRef(externalId)) : Promise.resolve(null)]);
        if (!snapshot.exists || !messageSnapshot.exists) return fail(404, 'NOT_FOUND', 'No se encontró el envío.');
        const current = snapshot.data(), message = messageSnapshot.data(), delivery = deliverySnapshot?.exists ? deliverySnapshot.data() : null;
        const validCallback = delivery?.phoneNumberId === current.phoneNumberId && delivery?.recipientId === current.phone;
        const nextStatus = mergeDeliveryStatus(message.status, validCallback ? mergeDeliveryStatus(status, delivery.status) : status);
        const updated = { ...message, status: nextStatus, updatedAt: clock(), ...(externalId ? { externalId } : {}), ...(Number.isInteger(errorCode) ? { errorCode } : {}) };
        tx.set(msgRef, updated);
        if (externalId) tx.set(deliveryRef(externalId), { conversationId, messageId, phoneNumberId: current.phoneNumberId, recipientId: current.phone, status: nextStatus, updatedAt: clock() });
        if (current.lease?.token === lease?.token) tx.set(ref, { lease: null }, { merge: true });
        return { conversation: publicConversation(current), message: publicMessage(updated) };
      });
    },

    async recordDelivery({ id, recipientId, phoneNumberId, status, timestamp, errorCode }) {
      return firestore.runTransaction(async tx => {
        const ref = deliveryRef(id), snapshot = await tx.get(ref), previous = snapshot.exists ? snapshot.data() : null;
        if (previous && (previous.phoneNumberId !== phoneNumberId || previous.recipientId !== recipientId)) return false;
        const msgRef = previous?.conversationId && previous?.messageId ? messageRef(previous.conversationId, previous.messageId) : null;
        const messageSnapshot = msgRef ? await tx.get(msgRef) : null;
        const next = { ...previous, phoneNumberId, recipientId, status: mergeDeliveryStatus(previous?.status, status), updatedAt: clock(), statusAt: timestamp * 1000, ...(Number.isInteger(errorCode) ? { errorCode } : {}) };
        tx.set(ref, next);
        if (messageSnapshot?.exists) tx.set(msgRef, { status: mergeDeliveryStatus(messageSnapshot.data().status, next.status), updatedAt: clock(), ...(Number.isInteger(errorCode) ? { errorCode } : {}) }, { merge: true });
        return true;
      });
    },
  };
}
