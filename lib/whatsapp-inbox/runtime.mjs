import { createFirestoreInboxStore } from './store.mjs';
import { createInboxService } from './service.mjs';

export function createRuntimeInbox({ firestore, env = process.env, fetchImpl = fetch, clock = Date.now, send } = {}) {
  const transport = send || (async ({ to, text, contextId, phoneNumberId }) => {
    if (!env.WHATSAPP_ACCESS_TOKEN || !/^v\d+\.\d+$/u.test(env.WHATSAPP_API_VERSION || '') || phoneNumberId !== env.WHATSAPP_PHONE_NUMBER_ID) throw Object.assign(new Error('WhatsApp no está configurado.'), { definitiveRejection: true });
    const response = await fetchImpl(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${phoneNumberId}/messages`, {
      method: 'POST', headers: { Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text }, ...(contextId ? { context: { message_id: contextId } } : {}) }),
      signal: AbortSignal.timeout(6500), redirect: 'error', cache: 'no-store',
    });
    if (!response.ok) {
      const error = Object.assign(new Error('WhatsApp rechazó el envío.'), { definitiveRejection: response.status >= 400 && response.status < 500 });
      const details = await response.json().catch(() => null);
      if (Number.isInteger(details?.error?.code)) error.graphCode = details.error.code;
      throw error;
    }
    const data = await response.json();
    if (!data?.messages?.[0]?.id) throw new Error('No se pudo confirmar el envío.');
    return data.messages[0].id;
  });
  return createInboxService({ store: createFirestoreInboxStore({ firestore, clock }), send: transport, phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID, clock });
}
