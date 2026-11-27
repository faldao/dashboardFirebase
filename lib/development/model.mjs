import { createHash } from 'node:crypto';
import path from 'node:path';
export class DevelopmentError extends Error {
  constructor(status, message, code = 'development_error') { super(message); this.status = status; this.code = code; }
}
export const fail = (status, message, code) => { throw new DevelopmentError(status, message, code); };
export const hash = value => createHash('sha256').update(value).digest('hex');
export const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
export const SHA = /^[a-f\d]{40}$/;
export function identifier(value) { if (!UUID.test(value || '')) fail(400, 'El identificador de la operación no es válido.'); return value; }
export function filePath(value) {
  if (typeof value !== 'string' || !value || value.length > 500 || /[\\\x00-\x1f\x7f]/u.test(value) || path.posix.isAbsolute(value) || value.split('/').some(p => !p || p === '..' || p === '.')) fail(400, 'La ruta debe estar dentro del proyecto.');
  if (value.split('/').some(p => ['.git', 'node_modules', '.vercel', '.integration-staging', 'resguardos'].includes(p)) || /(^|\/)\.env(?:\.|$)/.test(value) && !value.endsWith('.env.example')) fail(403, 'Este archivo está reservado al servidor.');
  return value;
}
export function instruction(value) { if (typeof value !== 'string' || !value.trim() || value.length > 30000) fail(400, 'Escribí una instrucción de hasta 30.000 caracteres.'); return value.trim(); }
export function publicTask(task) {
  const { owner, connection, lease, operation, seenItems, ...visible } = task;
  // The provider connection URL is server-only, including its possible signed query.
  return {...visible,activeOperation:operation?{id:operation}:null};
}
export function redact(value, secrets = []) {
  let text = String(value ?? '');
  for (const secret of secrets.filter(s => typeof s === 'string' && s.length > 6)) text = text.split(secret).join('[secreto oculto]');
  return text.replace(/(?:sk-(?:proj-|svcacct-)?[\w-]{12,}|gh[pousr]_[\w]{16,}|Bearer\s+[^\s"']+)/g, '[secreto oculto]').slice(-48000);
}
export function invalidate(task, tree) {
  if (task.revision !== tree) { task.revision = tree; task.verifiedRevision = null; task.checks = (task.checks || []).map(c => ({ ...c, stale: true })); }
  return task;
}
export function assertDeployable(task, sha) {
  if (!SHA.test(sha || '') || task.currentSha !== sha || task.savedRevision !== task.revision) fail(409, 'Guardá una versión del código actual y elegí ese commit.');
  if (task.verifiedRevision !== task.revision || !task.checks?.some(c => c.required) || task.checks.some(c => c.required && (c.state !== 'passed' || c.revision !== task.revision || c.stale))) fail(409, 'Esta revisión necesita verificaciones aprobadas antes de desplegar.');
  const version = task.versions?.find(v => v.sha === sha && v.revision === task.verifiedRevision);
  if (!version) fail(409, 'El commit elegido no corresponde al contenido verificado.');
  return version;
}
