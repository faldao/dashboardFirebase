import { StudioHttpError } from './http-api-secrets.mjs';
import { validateHttpApiConfig } from './http-api.mjs';
import { validateAgentRuntimeWorkspace, agentEntryFlow } from './agent-flow-runtime.mjs';

export const AGENTS_COLLECTION = 'studio_agents';
export const AGENT_SNAPSHOTS_COLLECTION = 'studio_agent_snapshots';
export const AGENT_CHANNELS_COLLECTION = 'studio_agent_channels';
export const MAX_AGENT_BYTES = 8 * 1024 * 1024;
export const AGENT_PART_BYTES = 384 * 1024;
export const AGENT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const SECRET = /^(?:password|passwd|token|access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|private[_-]?key|secret|authorization)$/iu;
const SECRET_HEADER = /^(?:authorization|proxy-authorization|x-api-key|api-key|x-auth-token|cookie|set-cookie)$/iu;
const REFERENCE = /^\s*(?:Bearer\s+|Basic\s+)?\{\{[^{}]+\}\}\s*$/iu;
const RESOURCE_ID = /^[\p{L}\p{N}_.:-]{1,160}$/u;
export const invalid = message => { throw new StudioHttpError(400, message); };

export function ownerId(owner) {
  if (typeof owner !== 'string' || !owner || owner.length > 128 || /[\x00-\x1f/]/u.test(owner)) throw new StudioHttpError(403, 'La cuenta no está habilitada para administrar agentes.');
  return owner;
}
export function phoneNumberId(value, { empty = true } = {}) {
  if (empty && (value == null || value === '')) return '';
  if (typeof value !== 'string' || !/^\d{5,30}$/u.test(value)) invalid('Indicá un identificador numérico válido del número de WhatsApp.');
  return value;
}
function text(value, maximum, label, required = false) {
  if (typeof value !== 'string' || value.length > maximum || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value) || required && !value.trim()) invalid(`Revisá ${label} del agente.`);
  return value.trim();
}
export function agentDetails(input, previous) {
  if (!object(input)) invalid('Completá la configuración del agente.');
  const whatsapp = input.whatsapp === undefined ? previous?.whatsapp || {} : input.whatsapp;
  if (!object(whatsapp)) invalid('Revisá la configuración de WhatsApp.');
  return {
    name: text(input.name === undefined ? previous?.name || '' : input.name, 120, 'el nombre', true),
    description: text(input.description === undefined ? previous?.description || '' : input.description, 2000, 'la descripción'),
    whatsapp: { phoneNumberId: phoneNumberId(whatsapp.phoneNumberId), displayPhoneNumber: text(whatsapp.displayPhoneNumber ?? '', 80, 'el número visible') },
  };
}
function resourceIds(resources, label, max) {
  if (!Array.isArray(resources) || resources.length > max || resources.some(row => !object(row) || !RESOURCE_ID.test(row.id || '') || ['__proto__', 'constructor', 'prototype'].includes(row.id)) || new Set(resources.map(row => row.id)).size !== resources.length) invalid(`Revisá los IDs y la cantidad de ${label} del agente.`);
}
function validateUrl(value, allowedOrigins, request = false) {
  if (value === '') return;
  if (typeof value !== 'string' || value.length > 4096) invalid('Revisá las URLs del espacio de trabajo.');
  // Paths may contain variables, but the protocol and origin must be literal.
  const resolved = value.replace(/\{\{[^{}]+\}\}/gu, 'placeholder');
  const relative = value.startsWith('/') && !value.startsWith('//');
  let url;
  try { url = new URL(resolved, relative ? 'https://studio.invalid' : undefined); }
  catch { invalid('Las URLs deben ser HTTPS públicas o rutas internas.'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || /[\\\x00-\x20]/u.test(value) || (!relative && /\{\{|\}\}/u.test(value.split('/').slice(0, 3).join('/'))) || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.') || host.includes(':') || /^127\.|^10\.|^0\.|^192\.168\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\./u.test(host)) invalid('Las URLs deben usar un origen HTTPS público sin credenciales.');
  if ([...url.searchParams.keys()].some(name => SECRET.test(name))) invalid('Las URLs no admiten secretos; usá referencias a credenciales.');
  if (request && !relative && allowedOrigins && !allowedOrigins.has(url.origin)) invalid('El origen de una API del agente no está habilitado en el servidor.');
}
function references(value, allowedOrigins, depth = 0, seen = new WeakSet()) {
  if (depth > 48) invalid('El espacio de trabajo tiene demasiados niveles.');
  if (value == null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object' || seen.has(value) || !Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) invalid('El espacio de trabajo debe contener únicamente datos JSON.');
  seen.add(value);
  for (const [name, item] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(name)) invalid('El espacio de trabajo contiene un campo reservado.');
    if (SECRET.test(name) && item != null && item !== '' && !(typeof item === 'string' && REFERENCE.test(item))) invalid('El agente admite referencias a credenciales, nunca secretos incluidos.');
    if (name === 'credentialId' && item != null && item !== '' && (typeof item !== 'string' || !AGENT_ID.test(item))) invalid('La referencia de credencial no es válida.');
    if ((name === 'url' || name === 'imageUrl') && item != null && item !== '') validateUrl(item, allowedOrigins);
    if (name === 'body' && typeof item === 'string') {
      try { references(JSON.parse(item), allowedOrigins, depth + 1, seen); }
      catch (error) { if (error instanceof StudioHttpError) throw error; }
    }
    references(item, allowedOrigins, depth + 1, seen);
  }
  if (typeof value.key === 'string' && SECRET_HEADER.test(value.key.trim()) && value.value && !(typeof value.value === 'string' && REFERENCE.test(value.value))) invalid('Los headers sensibles deben usar referencias a credenciales.');
  if (object(value.request) && value.request.url) {
    validateUrl(value.request.url, allowedOrigins, true);
    if (validateHttpApiConfig(value.request).length) invalid('Una solicitud HTTP del agente no tiene una configuración válida.');
  }
  seen.delete(value);
}

/** Preserve all JSON content, including prompts, resource history and flow versions. */
export function validateAgentWorkspace(input, { allowedOrigins } = {}) {
  if (!object(input)) invalid('Revisá el espacio de trabajo del agente.');
  resourceIds(input.flows, 'flujos', 200);
  resourceIds(input.genericApis, 'APIs', 500);
  resourceIds(input.prompts, 'prompts', 1000);
  for (const flow of input.flows) {
    resourceIds(flow.steps, 'pasos', 2000);
    if (flow.apis !== undefined) resourceIds(flow.apis, 'APIs del flujo', 500);
  }
  references(input, allowedOrigins);
  const bytes = Buffer.from(JSON.stringify(input));
  if (bytes.length > MAX_AGENT_BYTES) throw new StudioHttpError(413, 'El espacio de trabajo del agente supera los 8 MiB.');
  return JSON.parse(bytes.toString('utf8'));
}

export const emptyAgentWorkspace = () => ({ flows: [], genericApis: [], prompts: [] });

export function validateAgentImplementation(workspace) {
  const errors = validateAgentRuntimeWorkspace(workspace);
  if (errors.length) invalid('Revisá los flujos antes de implementar el agente: ' + errors.slice(0, 3).join(' '));
  return agentEntryFlow(workspace).id;
}
