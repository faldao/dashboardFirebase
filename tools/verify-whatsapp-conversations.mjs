import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createFirestoreInboxStore } from '../lib/whatsapp-inbox/store.mjs';
const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backend = 'https://viproomertest5.vercel.app';
const panel = 'https://dashboard-firebase-wine.vercel.app';
const report = {};
async function request(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(25000), redirect: 'error', cache: 'no-store' });
  return { status: response.status, data: await response.json().catch(() => null) };
}
const denied = await request(`${backend}/api/whatsappConversations.mjs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
report.backendUnauthenticated = denied.status;
if (denied.status !== 401) throw new Error(`El endpoint interno no rechazó el acceso: HTTP ${denied.status}`);
// Production's integration value is sensitive and not exportable. Do not change
// credentials or authentication to manufacture an authenticated acceptance run.
report.authenticatedApiAcceptance = 'not_run_no_operator_session';
const account = JSON.parse(await fs.readFile('C:/Users/falda/OneDrive/projects/Firebase/chatbot-viproomer-firebase-adminsdk-fbsvc-e1b69ab2a8.json', 'utf8'));
if (account.project_id !== 'chatbot-viproomer') throw new Error('Proyecto Firebase inesperado.');
const app = initializeApp({ credential: cert(account) }, 'whatsapp-inbox-read-verifier');
try {
  const result = await createFirestoreInboxStore({ firestore: getFirestore(app) }).list({ limit: 1 });
  if (!Array.isArray(result.conversations)) throw new Error('No se pudo leer el archivo de conversaciones.');
  report.firestoreQuery = 'passed';
  report.hasRecordedConversations = result.conversations.length > 0;
} finally { await deleteApp(app); }
const webhook = await request(`${backend}/api/whatsappWebhook.mjs`);
report.webhook = webhook.status; report.webhookConfigured = webhook.data?.configured === true;
if (webhook.status !== 200 || !report.webhookConfigured) throw new Error('El webhook no está configurado.');
const operator = await request(`${panel}/api/conversations?action=list`);
report.panelUnauthenticated = operator.status;
if (operator.status !== 401) throw new Error(`El panel no rechazó el acceso sin operador: HTTP ${operator.status}`);
const page = await fetch(`${panel}/conversaciones`, { signal: AbortSignal.timeout(25000), cache: 'no-store' });
report.panelPage = page.status;
const html = await page.text();
if (page.status !== 200 || !html.includes('/assets/')) throw new Error('La página de Conversaciones no está publicada.');
report.verifiedAt = new Date().toISOString();
await fs.writeFile(path.join(workspace, '.integration-staging/whatsapp-inbox-20261123/verification.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
