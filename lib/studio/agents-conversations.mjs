import { createHash } from 'node:crypto';
import { StudioHttpError } from './http-api-secrets.mjs';

const fail = () => { throw new StudioHttpError(400, 'La página de conversaciones del agente no es válida.'); };
const notFound = () => { throw new StudioHttpError(404, 'No se encontró esta conversación del agente.'); };
function cursor(value, context) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > 512 || !/^agentconv_[A-Za-z0-9_-]+$/u.test(value)) fail();
  let decoded; try { decoded = JSON.parse(Buffer.from(value.slice(10), 'base64url').toString('utf8')); } catch { fail(); }
  if (!decoded || Object.entries(context).some(([key, expected]) => decoded[key] !== expected)) fail();
  return decoded;
}
const encode = value => 'agentconv_' + Buffer.from(JSON.stringify(value)).toString('base64url');
function metadata(row) {
  return { id: row.runtimeId, agentId: row.agentId, contactName: 'Prueba del agente', phone: row.contactPreview || '', preview: row.preview || 'Conversación de prueba guardada.',
    updatedAt: row.updatedAt, createdAt: row.createdAt, source: 'simulation', readOnly: true, botPaused: false, lastDirection: null };
}
function messageId(runtimeId, sequence) {
  const hash = createHash('sha256').update(`agent-visible-message.v1:${runtimeId}:${sequence}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** Converts only visible per-agent runtime history to the existing Inbox UI contract. */
export function createAgentConversationView(runtimes) {
  return {
    async list(agentId, owner, { cursor: value } = {}) {
      const decoded = cursor(value, { kind: 'list', agentId }), all = (await runtimes.list(agentId, owner)).filter(row => row.simulation === true);
      const index = decoded ? all.findIndex(row => row.runtimeId === decoded.id) : -1;
      if (decoded && index < 0) fail();
      const page = all.slice(index + 1, index + 41);
      return { conversations: page.map(metadata), nextCursor: all.length > index + 41 ? encode({ kind: 'list', agentId, id: page.at(-1).runtimeId }) : null };
    },
    async messages(agentId, owner, { conversationId, before } = {}) {
      const all = await runtimes.list(agentId, owner), row = all.find(item => item.runtimeId === conversationId && item.simulation === true);
      if (!row) notFound();
      const decoded = cursor(before, { kind: 'messages', agentId, runtimeId: conversationId }), history = await runtimes.messages(conversationId, agentId, owner);
      const boundary = decoded ? decoded.before : history.length;
      if (!Number.isSafeInteger(boundary) || boundary < 0 || boundary > history.length) fail();
      const start = Math.max(0, boundary - 60);
      const messages = history.slice(start, boundary).map((item, offset) => ({
        id: messageId(conversationId, start + offset), sequence: start + offset, direction: item.role === 'user' ? 'inbound' : 'outbound', source: item.role === 'user' ? 'guest' : 'bot',
        text: item.text, createdAt: item.createdAt, ...(item.attachments ? { attachments: item.attachments } : {}), ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
      }));
      return { conversation: metadata(row), messages, nextCursor: start ? encode({ kind: 'messages', agentId, runtimeId: conversationId, before: start }) : null };
    },
  };
}
