import fs from 'node:fs/promises';
import { cert, initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createSimulationConversationStore } from '../lib/studio/simulation-conversations.mjs';

const account = JSON.parse(await fs.readFile('C:/Users/falda/OneDrive/projects/Firebase/chatbot-viproomer-firebase-adminsdk-fbsvc-e1b69ab2a8.json', 'utf8'));
if (account.project_id !== 'chatbot-viproomer') throw new Error('Proyecto Firebase inesperado.');
const app = initializeApp({ credential: cert(account) }, 'simulation-inbox-read-verifier');
try {
  const store = createSimulationConversationStore({ firestore: getFirestore(app) });
  const evidence = await fs.readFile(new URL('../docs/pruebas-10-conversaciones-20261120.json', import.meta.url), 'utf8');
  const historicalIds = [...new Set([...evidence.matchAll(/"id_sesion"\s*:\s*"(studio_[^"]+)"/gu)].map(match => match[1]))];
  let cursor, pages = 0;
  const conversations = [];
  do {
    const result = await store.list({ cursor });
    conversations.push(...result.conversations); cursor = result.nextCursor; pages++;
    if (pages > 25) throw new Error('La verificación excedió el límite de páginas.');
  } while (cursor);
  if (new Set(conversations.map(item => item.id)).size !== conversations.length || conversations.some(item => !item.id.startsWith('studio_') || item.source !== 'simulation' || item.readOnly !== true)) throw new Error('La lista mezcla fuentes o repite sesiones.');
  if (conversations.some((item, index) => index > 0 && item.updatedAt > conversations[index - 1].updatedAt)) throw new Error('La lista no está ordenada por actividad.');
  const historicalFound = historicalIds.filter(id => conversations.some(item => item.id === id)).length;
  if (historicalFound !== 10) throw new Error(`Faltan sesiones históricas en el listado: ${historicalFound}/10.`);
  let historicalMessages = 0;
  for (const conversationId of historicalIds) {
    const result = await store.messages({ conversationId });
    if (result.conversation.readOnly !== true || !result.messages.length) throw new Error('Una sesión histórica no tiene historial consultable.');
    historicalMessages += result.messages.length;
  }
  const report = { verifiedAt: new Date().toISOString(), source: 'simulations', listedConversations: conversations.length, pages, historicalSessionsFound: historicalFound, historicalMessagesOnFirstPages: historicalMessages, sortedByLatestActivity: true, privateDetailsPrinted: false, remoteWrites: false, whatsappMessagesSent: false };
  await fs.writeFile(new URL('../.integration-staging/whatsapp-inbox-20261123/simulation-view-verification.json', import.meta.url), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally { await deleteApp(app); }
