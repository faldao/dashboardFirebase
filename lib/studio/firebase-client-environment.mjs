const PUBLIC_FIELDS = ['apiKey', 'projectId', 'authDomain', 'appId', 'storageBucket'];
const PRODUCTION_PROJECT = 'chatbot-viproomer';

export const demoConfig = Object.freeze({
  apiKey: 'preview',
  projectId: 'demo-agent-studio',
  authDomain: 'localhost',
  appId: 'demo-agent-studio',
  storageBucket: 'demo-agent-studio.appspot.com',
});

const fallback = issue => ({ config: { ...demoConfig }, mode: 'emulator', emulators: true, issue });
const value = text => typeof text === 'string' && text.length > 0 && text.length <= 2048 && !/[\s\u0000-\u001f\u007f]/u.test(text);

/** Pure selection for Vite/browser callers. Config is public; never accept a
 * service account, access token or an arbitrary JSON object through VITE vars.
 * This validates structure and known production identities, not remote access.
 */
export function firebaseClientEnvironment(env = {}, productionConfig) {
  // The task VM always wins over any inherited hosted-panel build option.
  if (env.VITE_STUDIO_PREVIEW === 'sandbox') return fallback(null);
  if (env.VITE_STUDIO_PREVIEW !== 'isolated') {
    return { config: productionConfig, mode: 'production', emulators: false, issue: null };
  }
  if (env.VITE_STUDIO_USE_EXISTING_AUTH === '1') {
    return { config: productionConfig, mode: 'existing', emulators: false, issue: null };
  }
  const raw = env.VITE_STUDIO_FIREBASE_CONFIG;
  if (raw == null || raw === '') return fallback(null);
  const invalid = 'VITE_STUDIO_FIREBASE_CONFIG debe contener únicamente la configuración pública válida de un proyecto Firebase de desarrollo.';
  if (typeof raw !== 'string' || raw.length > 8192) return fallback(invalid);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return fallback(invalid); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || Object.keys(parsed).length !== PUBLIC_FIELDS.length
    || Object.keys(parsed).some(key => !PUBLIC_FIELDS.includes(key))
    || PUBLIC_FIELDS.some(key => !Object.hasOwn(parsed, key) || !value(parsed[key]))) {
    return fallback(invalid);
  }
  const { apiKey, projectId, authDomain, appId, storageBucket } = parsed;
  const productionProject = productionConfig?.projectId || PRODUCTION_PROJECT;
  if (!/^AIza[A-Za-z0-9_-]{35}$/u.test(apiKey)
    || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(projectId)
    || !/^1:[1-9]\d{4,20}:web:[a-f0-9]{16,64}$/u.test(appId)) return fallback(invalid);
  if (projectId === PRODUCTION_PROJECT || projectId === productionProject || projectId.startsWith('demo-')
    || apiKey === productionConfig?.apiKey
    || appId === productionConfig?.appId
    || (productionConfig?.appId && appId.split(':')[1] === productionConfig.appId.split(':')[1])) {
    return fallback('El Firebase de preview debe ser un proyecto de desarrollo distinto del productivo; un proyecto demo usa emuladores.');
  }
  // Default Firebase domains bind these fields to the explicitly chosen project.
  // Custom domains/buckets require a separate reviewed configuration contract.
  if (![`${projectId}.firebaseapp.com`, `${projectId}.web.app`].includes(authDomain)
    || ![`${projectId}.appspot.com`, `${projectId}.firebasestorage.app`].includes(storageBucket)
    || authDomain === productionConfig?.authDomain || storageBucket === productionConfig?.storageBucket
    || authDomain === `${PRODUCTION_PROJECT}.firebaseapp.com` || authDomain === `${PRODUCTION_PROJECT}.web.app`
    || storageBucket === `${PRODUCTION_PROJECT}.appspot.com` || storageBucket === `${PRODUCTION_PROJECT}.firebasestorage.app`) {
    return fallback('authDomain y storageBucket deben corresponder al proyecto Firebase de desarrollo, sin dominios o buckets productivos.');
  }
  return { config: { apiKey, projectId, authDomain, appId, storageBucket }, mode: 'development', emulators: false, issue: null };
}
