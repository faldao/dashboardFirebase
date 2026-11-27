import { StudioHttpError } from './http-api-secrets.mjs';

export const ISOLATED_PREVIEW_PROJECT = 'demo-agent-studio';
export const ISOLATED_PREVIEW_APP_NAME = 'studio-isolated-preview';

/** The only credential-free Admin mode. Never infer it from emulator env alone. */
export function isolatedPreviewEnabled(env = process.env) {
  if (env.DEVELOPMENT_ISOLATED_PREVIEW !== '1') return false;
  if (env.GCLOUD_PROJECT !== ISOLATED_PREVIEW_PROJECT
    || env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9099'
    || env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8080'
    || (env.GOOGLE_CLOUD_PROJECT && env.GOOGLE_CLOUD_PROJECT !== ISOLATED_PREVIEW_PROJECT)
    || env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    throw new StudioHttpError(503, 'La vista previa aislada necesita el proyecto de prueba y los emuladores locales de Auth y Firestore, sin credenciales productivas.');
  }
  return true;
}

/** Receives the real firebase-admin/app module. No certificate or remote fallback. */
export function getIsolatedPreviewAdminApp(apps, env = process.env) {
  if (!isolatedPreviewEnabled(env)) throw new StudioHttpError(503, 'La vista previa aislada no está habilitada.');
  const existing = apps.getApps().find(item => item.name === ISOLATED_PREVIEW_APP_NAME);
  if (existing && existing.options?.projectId !== ISOLATED_PREVIEW_PROJECT) throw new StudioHttpError(503, 'La aplicación de prueba no corresponde al proyecto aislado.');
  return existing ?? apps.initializeApp({ projectId: ISOLATED_PREVIEW_PROJECT }, ISOLATED_PREVIEW_APP_NAME);
}
