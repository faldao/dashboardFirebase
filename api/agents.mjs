import { StudioHttpError } from '../lib/studio/http-api-secrets.mjs';
import { MAX_AGENT_BYTES } from '../lib/studio/agents-model.mjs';
import { loadAgentServices } from '../lib/studio/agents-server.mjs';
export { loadAgentServices } from '../lib/studio/agents-server.mjs';

const MAX_BODY_BYTES = MAX_AGENT_BYTES + 64 * 1024;
const TOKEN_ERRORS = new Set(['auth/argument-error', 'auth/invalid-id-token', 'auth/id-token-expired', 'auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found']);
async function payload(req) {
  if (typeof req.headers?.['content-type'] !== 'string' || !/^application\/json(?:\s*;|$)/iu.test(req.headers['content-type'])) throw new StudioHttpError(415, 'Enviá la solicitud de agentes en formato JSON.');
  const tooLarge = () => new StudioHttpError(413, 'El espacio de trabajo supera el tamaño admitido.');
  if (Number(req.headers?.['content-length']) > MAX_BODY_BYTES) throw tooLarge();
  let body = req.body;
  if (body == null) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { const bytes = Buffer.from(chunk); size += bytes.length; if (size > MAX_BODY_BYTES) throw tooLarge(); chunks.push(bytes); }
    body = Buffer.concat(chunks);
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw tooLarge();
    try { body = JSON.parse(body); } catch { throw new StudioHttpError(400, 'La solicitud contiene JSON inválido.'); }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new StudioHttpError(400, 'La solicitud necesita un objeto JSON.');
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) throw tooLarge();
  return body;
}

export function createAgentsHandler({ services = loadAgentServices } = {}) {
  return async function agentsHandler(req, res) {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Usá POST para administrar agentes.' }); }
    try {
      const authorization = req.headers?.authorization;
      if (typeof authorization !== 'string' || authorization.length > 16384 || !/^Bearer [^\s]+$/u.test(authorization)) throw new StudioHttpError(401, 'Iniciá sesión como operador para administrar agentes.');
      const dependencies = await services();
      let operator;
      try { operator = await dependencies.auth.verifyIdToken(authorization.slice(7), true); }
      catch (error) { throw new StudioHttpError(TOKEN_ERRORS.has(error?.code) ? 401 : 503, TOKEN_ERRORS.has(error?.code) ? 'La sesión del operador venció o quedó invalidada.' : 'No se pudo verificar la sesión del operador.'); }
      if (!dependencies.uids.has(operator?.uid) || !['password', 'google.com'].includes(operator.firebase?.sign_in_provider)) throw new StudioHttpError(403, 'Esta cuenta no está habilitada para administrar agentes.');
      const input = await payload(req), { store } = dependencies, owner = operator.uid;
      switch (input.action) {
        case 'list': return res.status(200).json({ agents: await store.list(owner) });
        case 'create': return res.status(201).json({ agent: await store.create(input, owner) });
        case 'load': return res.status(200).json({ agent: await store.load(input.id, owner) });
        case 'save': return res.status(200).json({ agent: await store.save(input.id, input, owner) });
        case 'new_version': return res.status(200).json({ agent: await store.newVersion(input.id, input, owner) });
        case 'implement': return res.status(200).json({ agent: await store.implement(input.id, input, owner) });
        case 'history': return res.status(200).json({ snapshots: await store.history(input.id, owner) });
        case 'load_snapshot': return res.status(200).json({ snapshot: await store.loadSnapshot(input.id, input.snapshotId, owner) });
        default: throw new StudioHttpError(400, 'La acción de agentes no está disponible.');
      }
    } catch (error) {
      return res.status(error instanceof StudioHttpError ? error.status : 503).json({ error: error instanceof StudioHttpError ? error.message : 'No se pudo completar la operación de agentes. Volvé a intentar.' });
    }
  };
}

export default createAgentsHandler();
