import { createHash, timingSafeEqual } from 'node:crypto';
const digest = value => createHash('sha256').update(value).digest();
const actions = new Set(['list', 'messages', 'pause', 'resume', 'reply','handoff_resolve']);

export function createInboxEndpoint({ token = () => process.env.RESERVATION_IDENTIFICATION_TOKEN, createService } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Método no permitido.' }); }
    const expected = token();
    if (typeof expected !== 'string' || !/^[\x21-\x7e]{32,2048}$/u.test(expected)) return res.status(503).json({ error: 'Conversaciones no está configurado.' });
    const supplied = /^Bearer ([\x21-\x7e]{1,2048})$/u.exec(req.headers?.authorization || '')?.[1];
    if (!supplied || !timingSafeEqual(digest(supplied), digest(expected))) return res.status(401).json({ error: 'No autorizado.' });
    const input = req.body;
    if (!input || typeof input !== 'object' || Array.isArray(input) || Buffer.byteLength(JSON.stringify(input)) > 24000 || !actions.has(input.action) || typeof input.operatorId !== 'string' || !/^[A-Za-z0-9_.:@-]{1,128}$/u.test(input.operatorId)) return res.status(400).json({ error: 'Solicitud de conversaciones inválida.' });
    if (input.phoneNumberId !== undefined && (typeof input.phoneNumberId !== 'string' || !/^\d{5,30}$/u.test(input.phoneNumberId))) return res.status(400).json({ error: 'El número operativo de conversaciones no es válido.' });
    try {
      const inbox = await createService(input.phoneNumberId === undefined ? {} : { phoneNumberId: input.phoneNumberId });
      const { action, operatorId, conversationId, text, requestId, cursor, before,handoffId } = input;
      const result = action === 'list' ? await inbox.list({ cursor })
        : action === 'messages' ? await inbox.messages({ conversationId, before })
        : action === 'pause' ? await inbox.pause({ conversationId, operatorId })
        : action === 'resume' ? await inbox.resume({ conversationId, operatorId })
        : action === 'handoff_resolve' ? await inbox.resolveHandoff({conversationId,handoffId,operatorId})
        : await inbox.reply({ conversationId, text, requestId, operatorId });
      return res.status(200).json(result);
    } catch (error) {
      const status = error.statusCode || error.status;
      return res.status([400, 403, 404, 409, 413, 422, 429].includes(status) ? status : 503).json({ error: status ? error.message : 'No se pudo completar la operación de conversaciones.', ...(typeof error.code === 'string' && /^[A-Za-z_]{1,50}$/u.test(error.code) ? { code: error.code } : {}) });
    }
  };
}
