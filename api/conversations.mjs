import { createSimulationConversationStore } from '../lib/studio/simulation-conversations.mjs';
import { loadAgentServices } from '../lib/studio/agents-server.mjs';
import { createAgentRuntimeStore } from '../lib/studio/agent-runtime-store.mjs';
import { createAgentConversationView } from '../lib/studio/agents-conversations.mjs';
import { getIsolatedPreviewAdminApp, isolatedPreviewEnabled, ISOLATED_PREVIEW_PROJECT } from '../lib/studio/isolated-preview.mjs';

const BACKEND_URL = 'https://viproomertest5.vercel.app/api/whatsappConversations.mjs';
const APP_NAME = 'studio-http-operator';
const ACTIONS = new Set(['list', 'messages', 'pause', 'resume', 'reply','handoff_resolve']);
const TOKEN_ERRORS = new Set(['auth/argument-error', 'auth/invalid-id-token', 'auth/id-token-expired', 'auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found']);
const fail = (status, message) => Object.assign(new Error(message), { status });

export async function loadConversationServices() {
  const uids = new Set((process.env.STUDIO_HTTP_OPERATOR_UIDS || '').split(',').map(value => value.trim()).filter(Boolean));
  const config = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const isolated = isolatedPreviewEnabled();
  const backendToken = isolated ? undefined : process.env.RESERVATION_IDENTIFICATION_TOKEN;
  if ((!config && !isolated) || !uids.size) throw fail(503, 'Conversaciones necesita configuración en el servidor.');
  const account = isolated ? null : JSON.parse(config);
  const projectId = isolated ? ISOLATED_PREVIEW_PROJECT : account.project_id || account.projectId;
  if (!isolated && projectId !== 'chatbot-viproomer') throw fail(503, 'El archivo de conversaciones necesita la configuración de Firebase del panel.');
  const [apps, auth, database] = await Promise.all([import('firebase-admin/app'), import('firebase-admin/auth'), import('firebase-admin/firestore')]);
  const app = isolated ? getIsolatedPreviewAdminApp(apps) : apps.getApps().find(item => item.name === APP_NAME) ?? apps.initializeApp({ credential: apps.cert(account), projectId }, APP_NAME);
  const shared = await loadAgentServices();
  return { auth: auth.getAuth(app), uids, backendToken, simulations: createSimulationConversationStore({ firestore: database.getFirestore(app) }), agents: shared.store,
    agentRuntimes: createAgentRuntimeStore(shared.database, shared.key) };
}

async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/iu.test(req.headers?.['content-type'] || '')) throw fail(415, 'Enviá la solicitud en formato JSON.');
  if (Number(req.headers?.['content-length']) > 24000) throw fail(413, 'El mensaje es demasiado largo.');
  let body = req.body;
  if (body == null) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) { const data = Buffer.from(chunk); size += data.length; if (size > 24000) throw fail(413, 'El mensaje es demasiado largo.'); chunks.push(data); }
    body = Buffer.concat(chunks);
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') { if (Buffer.byteLength(body) > 24000) throw fail(413, 'El mensaje es demasiado largo.'); try { body = JSON.parse(body); } catch { throw fail(400, 'La solicitud no es válida.'); } }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.byteLength(JSON.stringify(body)) > 24000) throw fail(400, 'La solicitud no es válida.');
  return body;
}

export function createConversationsHandler({ services = loadConversationServices, fetchImpl = fetch } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!['GET', 'POST'].includes(req.method)) { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ error: 'Método no permitido.' }); }
    try {
      const token = /^Bearer ([^\s]{1,16384})$/u.exec(req.headers?.authorization || '')?.[1];
      if (!token) throw fail(401, 'Ingresá con una cuenta de operador para acceder a las conversaciones.');
      const dependencies = await services();
      let operator;
      try { operator = await dependencies.auth.verifyIdToken(token, true); }
      catch (error) { throw fail(TOKEN_ERRORS.has(error?.code) ? 401 : 503, 'No se pudo verificar tu sesión de operador.'); }
      if (!dependencies.uids.has(operator.uid) || !['password', 'google.com'].includes(operator.firebase?.sign_in_provider)) throw fail(403, 'Esta cuenta no está habilitada para acceder a las conversaciones.');
      const url = new URL(req.url || '/', 'https://studio.local');
      const input = req.method === 'GET' ? Object.fromEntries(url.searchParams) : await readBody(req);
      if (!ACTIONS.has(input.action) || (req.method === 'GET' ? !['list', 'messages'].includes(input.action) : ['list', 'messages'].includes(input.action))) throw fail(400, 'La acción no es válida.');
      const source = input.source ?? 'whatsapp';
      if (!['whatsapp', 'simulations'].includes(source)) throw fail(400, 'Elegí chats reales o simulaciones.');
      const scoped = Object.hasOwn(input, 'agentId');
      let agent;
      if (scoped) {
        if (!dependencies.agents) throw fail(503, 'Los agentes no están disponibles.');
        agent = await dependencies.agents.load(input.agentId, operator.uid);
      }
      if (source === 'simulations') {
        if (req.method !== 'GET') throw fail(403, 'Las simulaciones guardadas se pueden consultar en modo de solo lectura.');
        if (scoped) {
          if (!dependencies.agentRuntimes) throw fail(503, 'El historial del agente no está disponible.');
          const view = createAgentConversationView(dependencies.agentRuntimes);
          const result = input.action === 'list' ? await view.list(agent.id, operator.uid, { cursor: input.cursor })
            : await view.messages(agent.id, operator.uid, { conversationId: input.conversationId, before: input.before });
          return res.status(200).json(result);
        }
        if (!dependencies.simulations) throw fail(503, 'El historial de simulaciones no está disponible.');
        const result = input.action === 'list'
          ? await dependencies.simulations.list({ cursor: input.cursor })
          : await dependencies.simulations.messages({ conversationId: input.conversationId, before: input.before });
        return res.status(200).json(result);
      }
      const phoneNumberId = scoped ? agent.production?.phoneNumberId || '' : undefined;
      if (scoped && !phoneNumberId) {
        if (input.action === 'list') return res.status(200).json({ conversations: [], nextCursor: null });
        throw fail(404, 'Este agente no tiene una conversación de WhatsApp implementada.');
      }
      if (scoped && !/^\d{5,30}$/u.test(phoneNumberId)) throw fail(409, 'El canal implementado del agente no es válido.');
      if (!dependencies.backendToken) throw fail(503, 'La conexión con WhatsApp necesita configuración en el servidor.');
      const payload = { action: input.action, operatorId: operator.uid };
      if (scoped) payload.phoneNumberId = phoneNumberId;
      for (const field of ['conversationId', 'cursor', 'before', 'text', 'requestId','handoffId']) if (input[field] !== undefined) payload[field] = input[field];
      // The browser cannot select an endpoint, recipient, transport or operator identity.
      let response;
      try {
        response = await fetchImpl(BACKEND_URL, { method: 'POST', headers: { Authorization: `Bearer ${dependencies.backendToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000), redirect: 'error', cache: 'no-store' });
      } catch { throw fail(503, input.action === 'reply' ? 'No se pudo confirmar el envío. Comprobá el historial antes de volver a intentarlo.' : 'No se pudo contactar al servidor de conversaciones.'); }
      const data = await response.json().catch(() => null);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail(503, 'El servidor de conversaciones no está disponible.');
      if (!response.ok) {
        const status = [400, 403, 404, 409, 413, 422, 429].includes(response.status) ? response.status : 503;
        return res.status(status).json({ error: typeof data.error === 'string' ? data.error : 'No se pudo completar la operación.', ...(typeof data.code === 'string' ? { code: data.code } : {}) });
      }
      return res.status(200).json(data);
    } catch (error) {
      const status = error.status || error.statusCode;
      return res.status(status || 503).json({ error: status ? error.message : 'Conversaciones no está disponible en este momento.' });
    }
  };
}

export default createConversationsHandler();
