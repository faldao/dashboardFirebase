// Server-only: deployment metadata is trusted; request headers never choose an origin.
const enabled = env => env.VERCEL_ENV === 'preview' && env.VITE_STUDIO_USE_EXISTING_AUTH === '1' && env.DEVELOPMENT_ISOLATED_PREVIEW !== '1';
const hostPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/u;
export function hostedDevelopmentOrigin(env = process.env) {
  if (!enabled(env)) return null;
  const host = env.VERCEL_URL;
  if (typeof host !== 'string' || !hostPattern.test(host)) return null;
  return `https://${host}`;
}

function explicitAdminOrigin(env) {
  if (!enabled(env)) return null;
  const origin = env.STUDIO_DEVELOPMENT_ADMIN_ORIGIN;
  return typeof origin === 'string' && origin.startsWith('https://') && hostPattern.test(origin.slice(8)) ? origin : null;
}

export function hostedDevelopmentOrigins(env = process.env) {
  return [...new Set([hostedDevelopmentOrigin(env), explicitAdminOrigin(env)].filter(Boolean))];
}

export function withHostedDevelopmentOrigin(origins, env = process.env) {
  const result = new Set(origins);
  for (const origin of hostedDevelopmentOrigins(env)) result.add(origin);
  return result;
}

export function developmentAdminOrigin({ allowedOrigins, internalOrigin }, env = process.env) {
  const explicit = explicitAdminOrigin(env), hosted = hostedDevelopmentOrigin(env);
  if (explicit && allowedOrigins.has(explicit)) return explicit;
  return hosted && allowedOrigins.has(hosted) ? hosted : [...allowedOrigins].find(origin => origin !== internalOrigin) || [...allowedOrigins][0];
}
