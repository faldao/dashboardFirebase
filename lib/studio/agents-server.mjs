import { readCredentialEncryptionKey, httpsOrigin, StudioHttpError } from './http-api-secrets.mjs';
import { createAgentStore } from './agents-store.mjs';
import { createSimpleConversationWorkspace } from './simple-conversation-flows.mjs';
import { getIsolatedPreviewAdminApp, isolatedPreviewEnabled } from './isolated-preview.mjs';
import { hostedDevelopmentOrigins, withHostedDevelopmentOrigin } from './hosted-development-origin.mjs';

let services;
let serviceScope;
const csv = value => (value || '').split(',').map(item => item.trim()).filter(Boolean);

/** Server-only shared initialization; never serialize the returned key/database/auth. */
export async function loadAgentServices() {
  const isolated = isolatedPreviewEnabled();
  const hostedOrigins = hostedDevelopmentOrigins();
  const scope = isolated ? 'isolated-preview' : hostedOrigins.length ? `hosted-development:${hostedOrigins.join(',')}` : 'production';
  if (services && serviceScope !== scope) throw new StudioHttpError(503, 'La configuración de Firebase cambió de entorno. Reiniciá el proceso antes de continuar.');
  if (!services) {
    serviceScope = scope;
    services = (async () => {
      const uids = new Set(csv(process.env.STUDIO_HTTP_OPERATOR_UIDS));
      const originalOrigins = new Set(csv(process.env.STUDIO_HTTP_ALLOWED_ORIGINS).map(httpsOrigin));
      const internalOrigin = httpsOrigin(process.env.STUDIO_HTTP_INTERNAL_ORIGIN);
      const serviceConfig = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      if ((!serviceConfig && !isolated) || !uids.size || !originalOrigins.size || originalOrigins.has(null)) throw new StudioHttpError(503, 'La administración de agentes necesita la configuración privada de Studio.');
      const allowedOrigins = withHostedDevelopmentOrigin(originalOrigins);
      const key = readCredentialEncryptionKey(process.env.STUDIO_HTTP_CREDENTIAL_KEY_B64);
      try {
        const [apps, auth, firestore] = await Promise.all([import('firebase-admin/app'), import('firebase-admin/auth'), import('firebase-admin/firestore')]);
        const app = isolated ? getIsolatedPreviewAdminApp(apps) : apps.getApps().find(item => item.name === 'studio-http-operator') ?? apps.initializeApp({ credential: apps.cert(JSON.parse(serviceConfig)) }, 'studio-http-operator');
        const database = firestore.getFirestore(app);
        const store = createAgentStore(database, key, { allowedOrigins, createLegacyWorkspace: createSimpleConversationWorkspace, loadLegacyPrompts: async () => {
          const snapshot = await database.collection('configuracion_prompts_IA').limit(1001).get();
          if (snapshot.docs.length > 1000) throw new StudioHttpError(413, 'La colección original supera el límite de importación de prompts.');
          return snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
        } });
        return { database, store, auth: auth.getAuth(app), uids, key, allowedOrigins, internalOrigin };
      } catch (error) {
        if (error instanceof StudioHttpError) throw error;
        throw new StudioHttpError(503, 'Studio no pudo conectar con el depósito privado de agentes.');
      }
    })();
    services.catch(() => { services = undefined; });
  }
  return services;
}

/** Trusted runtime only, after validating the provider webhook signature. */
export async function loadPublishedAgent(phoneNumberId) {
  return (await loadAgentServices()).store.loadPublishedAgent(phoneNumberId);
}
