import { loadMediaServices } from '../lib/media/runtime.mjs';
import { MediaError } from '../lib/media/policy.mjs';
import { StudioHttpError } from '../lib/studio/http-api-secrets.mjs';

const fail = (status, message) => { throw new StudioHttpError(status, message); };
const TOKEN_ERRORS = new Set(['auth/argument-error', 'auth/invalid-id-token', 'auth/id-token-expired', 'auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found']);
async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/iu.test(req.headers?.['content-type'] || '')) fail(415, 'Enviá la solicitud de fotos en formato JSON.');
  if (Number(req.headers?.['content-length']) > 16000) fail(413, 'La solicitud de fotos supera el tamaño admitido.');
  let body = req.body;
  if (body == null) {
    const chunks = []; let count = 0;
    for await (const chunk of req) { const bytes = Buffer.from(chunk); count += bytes.length; if (count > 16000) fail(413, 'La solicitud supera el tamaño admitido.'); chunks.push(bytes); }
    body = Buffer.concat(chunks);
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') { if (Buffer.byteLength(body) > 16000) fail(413, 'La solicitud supera el tamaño admitido.'); try { body = JSON.parse(body); } catch { fail(400, 'La solicitud de fotos contiene JSON inválido.'); } }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.byteLength(JSON.stringify(body)) > 16000) fail(400, 'La solicitud de fotos no es válida.');
  return body;
}
export function createMediaHandler({ services = loadMediaServices } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Usá POST para consultar o procesar fotos del catálogo.' }); }
    try {
      const token = /^Bearer ([^\s]{1,16384})$/u.exec(req.headers?.authorization || '')?.[1];
      if (!token) fail(401, 'Ingresá como operador para administrar fotos.');
      const dependencies = await services(); let operator;
      try { operator = await dependencies.auth.verifyIdToken(token, true); }
      catch (error) { fail(TOKEN_ERRORS.has(error?.code) ? 401 : 503, 'No se pudo verificar la sesión del operador.'); }
      if (!dependencies.uids.has(operator?.uid) || !['password', 'google.com'].includes(operator.firebase?.sign_in_provider)) fail(403, 'Esta cuenta no está habilitada para administrar fotos.');
      const input = await readBody(req);
      if (input.action === 'health') return res.status(200).json({ storage: await dependencies.storage.check() });
      if (!['list', 'status', 'optimize'].includes(input.action)) fail(400, 'La acción de fotos no está disponible.');
      const result = await dependencies.media[input.action](input, operator.uid);
      return res.status(input.action === 'optimize' && result.asset?.status !== 'ready' ? 202 : 200).json(result);
    } catch (error) {
      const safe = error instanceof MediaError || error instanceof StudioHttpError;
      return res.status(safe ? error.status : 503).json({ error: safe ? error.message : 'No se pudo completar la operación de fotos. Revisá la configuración del servicio.',
        ...(error instanceof MediaError ? { code: error.code } : {}) });
    }
  };
}
export default createMediaHandler();
