import { getVercelOidcTokenSync } from '@vercel/oidc';

const unavailable = reason => ({ available: false, projectId: null, teamId: null, reason });
const scopeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);

// Read only the official SDK's request context (with its documented env fallback).
// These claims describe local availability/scope; the Vercel APIs verify the JWT.
// Never retain the token, refresh through CLI credentials, or read caller headers.
export function readVercelRuntimeIdentity({ now = Date.now } = {}) {
  let token;
  try { token = getVercelOidcTokenSync(); }
  catch { return unavailable('oidc_unavailable'); }
  if (typeof token !== 'string' || token.length > 32768 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return unavailable('oidc_invalid');
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    if (!claims || typeof claims !== 'object' || Array.isArray(claims) || !scopeId(claims.project_id) || !scopeId(claims.owner_id) || !Number.isFinite(claims.exp)) return unavailable('oidc_invalid');
    const seconds = now() / 1000;
    if (!Number.isFinite(seconds) || claims.exp <= seconds) return unavailable('oidc_expired');
    if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > seconds)) return unavailable('oidc_not_yet_valid');
    return { available: true, projectId: claims.project_id, teamId: claims.owner_id, reason: null };
  } catch { return unavailable('oidc_invalid'); }
}
