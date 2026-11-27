import path from 'node:path';

export class DevelopmentProviderError extends Error {
  constructor(code, message, { status = 502, provider, retryable = false } = {}) {
    super(message);
    this.name = 'DevelopmentProviderError';
    this.code = code;
    this.status = status;
    this.provider = provider;
    this.retryable = retryable;
  }
}

export function invalid(code = 'INVALID_PROVIDER_INPUT', message = 'La solicitud de desarrollo no es válida.') {
  throw new DevelopmentProviderError(code, message, { status: 400 });
}

export function stringValue(value, { max = 512, empty = false } = {}) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/u.test(value) || (!empty && !value.trim())) invalid();
  return value;
}

export function identifier(value) {
  stringValue(value, { max: 200 });
  if (!/^[a-zA-Z0-9_-]+$/u.test(value)) invalid();
  return value;
}

export function absoluteWorkspace(value = '/vercel/sandbox') {
  stringValue(value, { max: 512 });
  if (!value.startsWith('/') || value === '/' || value.includes('\\') || value.split('/').some(p => p === '..' || p === '.')) invalid('INVALID_WORKSPACE_PATH');
  return path.posix.normalize(value);
}

export function workspacePath(workspace, value = '.') {
  stringValue(value, { max: 1024 });
  if (value.includes('\\') || value.split('/').some(p => p === '..')) invalid('PATH_OUTSIDE_WORKSPACE');
  const resolved = path.posix.resolve(workspace, value);
  if (resolved !== workspace && !resolved.startsWith(`${workspace}/`)) invalid('PATH_OUTSIDE_WORKSPACE');
  return resolved;
}

export function developmentBranch(value) {
  stringValue(value, { max: 160 });
  if (!/^codex\/[a-zA-Z0-9][a-zA-Z0-9/_-]*$/u.test(value) || value.includes('//') || value.endsWith('/') || value.endsWith('.lock')) invalid('INVALID_DEVELOPMENT_BRANCH');
  return value;
}

export function repositoryUrl(value) {
  stringValue(value, { max: 2048 });
  let url;
  try { url = new URL(value); } catch { invalid('INVALID_REPOSITORY_URL'); }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.search || url.hash || !/^\/[\w.-]+\/[\w.-]+(?:\.git)?$/u.test(url.pathname)) invalid('INVALID_REPOSITORY_URL');
  return value;
}

export function integer(value, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value;
}

export function redact(value, secrets = []) {
  let text = String(value ?? '');
  for (const secret of secrets.filter(s => typeof s === 'string' && s.length)) text = text.split(secret).join('[REDACTED]');
  return text;
}

export function configurationStatus(provider, missing) {
  return Object.freeze({ provider, configured: missing.length === 0, label: missing.length ? 'Sin configurar' : 'Configurado', reasonCode: missing.length ? 'MISSING_PROVIDER_CONFIGURATION' : null, missing: [...missing] });
}

export function requireConfiguration(status) {
  if (!status.configured) throw new DevelopmentProviderError(status.reasonCode, 'Sin configurar: faltan credenciales o parámetros del proveedor.', { status: 503, provider: status.provider });
}

// Never forward SDK messages, request/response bodies, headers, URLs or causes.
export function providerFailure(provider, error) {
  if (error instanceof DevelopmentProviderError) return error;
  const status = Number(error?.status ?? error?.statusCode);
  const code = status === 401 ? 'PROVIDER_AUTHENTICATION_FAILED'
    : status === 403 ? 'PROVIDER_ACCESS_DENIED'
      : status === 404 ? 'PROVIDER_RESOURCE_NOT_FOUND_OR_UNAVAILABLE'
        : status === 409 ? 'PROVIDER_CONFLICT'
          : status === 429 ? 'PROVIDER_RATE_LIMITED'
            : error?.name === 'AbortError' ? 'PROVIDER_REQUEST_ABORTED' : 'PROVIDER_REQUEST_FAILED';
  return new DevelopmentProviderError(code, 'El proveedor no pudo completar la operación. Verificá el estado antes de reintentar.', { provider, status: status >= 400 && status <= 599 ? status : 502, retryable: false });
}

export function requestOptions(options = {}) {
  return { ...(options.signal ? { signal: options.signal } : {}), maxRetries: 0 };
}
