import {
  CREDENTIAL_COLLECTION,
  createCredentialStore,
  httpsOrigin,
  readCredentialEncryptionKey,
  StudioHttpError,
} from "../lib/studio/http-api-secrets.mjs";
import { getHttpHeaderCredentialIds } from "../lib/studio/http-api.mjs";
import { ensureGuestAssistancePromptCatalog } from "../lib/studio/guest-assistance-catalog.mjs";
import { createMobileTestStore, MOBILE_TEST_COLLECTION, prepareMobileExecution } from "../lib/studio/mobile-tests.mjs";
import { createInitialMobileWorkspace } from "../lib/studio/mobile-default.mjs";
import { createSimpleConversationWorkspace } from '../lib/studio/simple-conversation-flows.mjs';
import { prepareMobileConsultasRequest } from '../lib/studio/mobile-consultas-request.mjs';
import { prepareConversationHttpRequest } from "../lib/studio/conversation-http.mjs";
import { createResguardoStore, RESGUARDOS_COLLECTION, MAX_RESGUARDO_BYTES } from "../lib/studio/resguardos.mjs";
import { allowsTemporarySimulatorAccess, TEMPORARY_SIMULATOR_ACCESS } from '../lib/studio/simulator-test-access.mjs';
import { adaptSimpleSnapshotRuntime } from '../lib/studio/mobile-runtime-compatibility.mjs';
import { getIsolatedPreviewAdminApp, isolatedPreviewEnabled } from '../lib/studio/isolated-preview.mjs';

const MAX_BODY_BYTES = 192 * 1024;
const MAX_SNAPSHOT_BODY_BYTES = 768 * 1024;
const MAX_RESGUARDO_REQUEST_BYTES = MAX_RESGUARDO_BYTES + 64 * 1024;
const APP_NAME = "studio-http-operator";
const RESERVATION_CREDENTIAL_ID = "ca5e57db-2e79-4cfb-a51b-d6ca17e96363";
const RESERVATION_BACKEND_ORIGIN = "https://viproomertest5.vercel.app";
const tokenErrors = new Set([
  "auth/argument-error", "auth/invalid-id-token", "auth/id-token-expired", "auth/id-token-revoked",
  "auth/user-disabled", "auth/user-not-found",
]);
const assistanceCatalogs = new WeakMap();

function csv(value) {
  return (value || "").split(",").map((item) => item.trim()).filter(Boolean);
}

export async function loadStudioHttpServices() {
  const uids = new Set(csv(process.env.STUDIO_HTTP_OPERATOR_UIDS));
  const origins = csv(process.env.STUDIO_HTTP_ALLOWED_ORIGINS);
  const allowedOrigins = new Set(origins.map(httpsOrigin));
  const internalOrigin = httpsOrigin(process.env.STUDIO_HTTP_INTERNAL_ORIGIN);
  const serviceConfig = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const isolated = isolatedPreviewEnabled();
  if ((!serviceConfig && !isolated) || !uids.size || !allowedOrigins.size || allowedOrigins.has(null)) {
    throw new StudioHttpError(503, "Las solicitudes HTTP de Studio necesitan configuración en el servidor.");
  }
  const encryptionKey = readCredentialEncryptionKey(process.env.STUDIO_HTTP_CREDENTIAL_KEY_B64);
  const [apps, auth, firestore] = await Promise.all([
    import("firebase-admin/app"), import("firebase-admin/auth"), import("firebase-admin/firestore"),
  ]);
  try {
    const app = isolated ? getIsolatedPreviewAdminApp(apps) : apps.getApps().find((item) => item.name === APP_NAME) ?? apps.initializeApp({
      credential: apps.cert(JSON.parse(serviceConfig)),
    }, APP_NAME);
    const database = firestore.getFirestore(app);
    const credentials = createCredentialStore(database.collection(CREDENTIAL_COLLECTION), encryptionKey, allowedOrigins);
    return {
      auth: auth.getAuth(app),
      uids,
      allowedOrigins,
      internalOrigin,
      credentials,
      resguardos: createResguardoStore(database.collection(RESGUARDOS_COLLECTION), encryptionKey, {
        loadPrompts: async () => {
          const snapshot = await database.collection('configuracion_prompts_IA').limit(501).get();
          if (snapshot.docs.length > 500) throw new StudioHttpError(503, 'La colección de prompts supera el límite del resguardo.');
          return snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
        },
      }),
      mobileTests: createMobileTestStore(database.collection(MOBILE_TEST_COLLECTION), encryptionKey, { createDefault: createInitialMobileWorkspace }),
      simpleMobileTests: createMobileTestStore(database.collection(MOBILE_TEST_COLLECTION), encryptionKey, {
        createDefault: createSimpleConversationWorkspace, defaultVersion: 'inicio-datos-busqueda-futura-consultas-simple-v4',
      }),
      ensureAssistancePrompts: async () => {
        if (!assistanceCatalogs.has(database)) {
          const pending = import("../lib/guest-assistance/prompts.mjs").then(({ DEFAULT_GUEST_ASSISTANCE_PROMPTS }) =>
            ensureGuestAssistancePromptCatalog(database, DEFAULT_GUEST_ASSISTANCE_PROMPTS));
          assistanceCatalogs.set(database, pending);
          pending.catch(() => assistanceCatalogs.delete(database));
        }
        return assistanceCatalogs.get(database);
      },
      ensureManagedCredential: !isolated && process.env.RESERVATION_IDENTIFICATION_TOKEN ? () => credentials.ensureManaged(
        RESERVATION_CREDENTIAL_ID, "reservation-identification", {
          name: "Identificación de reservas · Backend", type: "bearer", origin: RESERVATION_BACKEND_ORIGIN,
          token: process.env.RESERVATION_IDENTIFICATION_TOKEN,
        },
      ) : undefined,
    };
  } catch {
    throw new StudioHttpError(503, "Studio no pudo conectarse al depósito de credenciales.");
  }
}

function operatorToken(rawAuthorization) {
  if (typeof rawAuthorization !== "string" || rawAuthorization.length > 16384 || !/^Bearer [^\s]+$/.test(rawAuthorization)) {
    throw new StudioHttpError(401, "Iniciá sesión como operador para usar solicitudes HTTP.");
  }
  return rawAuthorization.slice(7);
}

async function verifyOperator(token, { auth, uids }) {
  let operator;
  try {
    operator = await auth.verifyIdToken(token, true);
  } catch (error) {
    if (tokenErrors.has(error?.code)) {
      throw new StudioHttpError(401, "La sesión de operador venció o quedó invalidada. Volvé a iniciar sesión.");
    }
    throw new StudioHttpError(503, "Studio no pudo verificar la sesión de operador.");
  }
  if (!uids.has(operator.uid)) {
    throw new StudioHttpError(403, "Esta cuenta no está habilitada para usar solicitudes HTTP.");
  }
  return operator;
}

async function readPayload(req) {
  if (typeof req.headers?.["content-type"] !== "string" || !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"])) {
    throw new StudioHttpError(415, "Enviá la solicitud de Studio en formato JSON.");
  }
  const tooLarge = () => new StudioHttpError(413, "La configuración o los valores de prueba superan el tamaño admitido.");
  if (Number(req.headers?.["content-length"]) > MAX_RESGUARDO_REQUEST_BYTES) throw tooLarge();

  let body = req.body;
  if (body == null) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer = Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_RESGUARDO_REQUEST_BYTES) throw tooLarge();
      chunks.push(buffer);
    }
    body = Buffer.concat(chunks);
  }
  if (Buffer.isBuffer(body)) body = body.toString("utf8");
  if (typeof body === "string") {
    if (Buffer.byteLength(body) > MAX_RESGUARDO_REQUEST_BYTES) throw tooLarge();
    try {
      body = JSON.parse(body);
    } catch {
      throw new StudioHttpError(400, "La solicitud contiene JSON inválido.");
    }
  } else if (Buffer.byteLength(JSON.stringify(body)) > MAX_RESGUARDO_REQUEST_BYTES) {
    throw tooLarge();
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new StudioHttpError(400, "La solicitud necesita un objeto JSON.");
  }
  const limit = body.action === 'resguardo_crear' ? MAX_RESGUARDO_REQUEST_BYTES : body.action === 'mobile_create' ? MAX_SNAPSHOT_BODY_BYTES : MAX_BODY_BYTES;
  if (Buffer.byteLength(JSON.stringify(body)) > limit) throw tooLarge();
  return body;
}

async function executeRequest(config, options) {
  const { executeHttpApi } = await import("../lib/studio/http-api-execution.mjs");
  return executeHttpApi(config, options);
}

export function createStudioHttpHandler({ services = loadStudioHttpServices, execute = executeRequest, clock = Date.now, simulatorTestAccess = TEMPORARY_SIMULATOR_ACCESS } = {}) {
  return async function studioHttp(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Usá POST para acceder a las solicitudes HTTP de Studio." });
    }

    try {
      const token = operatorToken(req.headers?.authorization);
      const dependencies = await services();
      const operator = await verifyOperator(token, dependencies);
      const payload = await readPayload(req);
      if (!["password", "google.com"].includes(operator.firebase?.sign_in_provider) &&
          !allowsTemporarySimulatorAccess(operator, payload, clock(), simulatorTestAccess)) {
        throw new StudioHttpError(403, "Esta cuenta no está habilitada para usar solicitudes HTTP.");
      }
      const { credentials, allowedOrigins, internalOrigin } = dependencies;
      if (['resguardo_crear', 'resguardo_listar', 'resguardo_cargar'].includes(payload.action)) {
        if (!dependencies.resguardos) throw new StudioHttpError(503, 'Los resguardos privados no están disponibles.');
        if (payload.action === 'resguardo_crear') return res.status(201).json({ resguardo: await dependencies.resguardos.create({ nombre: payload.nombre, workspace: payload.workspace, manifiesto: payload.manifiesto }, operator.uid) });
        if (payload.action === 'resguardo_listar') return res.status(200).json({ resguardos: await dependencies.resguardos.list(operator.uid) });
        return res.status(200).json(await dependencies.resguardos.load(payload.id, operator.uid));
      }
      if (["setup", "list", "mobile_execute", "mobile_consultas_poll", "mobile_consultas_reply"].includes(payload.action) || payload.action === "mobile_load" && ['default', 'simple'].includes(payload.id) || payload.action === "test" && payload.config?.credentialId === RESERVATION_CREDENTIAL_ID) {
        await dependencies.ensureManagedCredential?.();
        const promptIds = await dependencies.ensureAssistancePrompts?.();
        if (payload.action === "setup") return res.status(200).json({ ready: true, prompt_ids: promptIds || [] });
      }

      if (["mobile_consultas_poll", "mobile_consultas_reply"].includes(payload.action)) {
        if (!dependencies.mobileTests) throw new StudioHttpError(503, 'La prueba para celular no está disponible.');
        const snapshot = await dependencies.mobileTests.load(payload.id, operator.uid);
        const config = prepareMobileConsultasRequest(snapshot, payload);
        const credential = await credentials.get(RESERVATION_CREDENTIAL_ID, 'bearer');
        const result = await execute(config, { variables: {}, allowedOrigins, internalOrigin, credential, headerCredentials: new Map() });
        if (!result.ok) throw new StudioHttpError([400,403,404,409,422].includes(result.status)?result.status:503,
          payload.action === 'mobile_consultas_reply' ? 'No se pudo guardar la respuesta de prueba. Revisá que la consulta siga pendiente y pertenezca a esta sesión.' : 'No se pudieron recuperar las respuestas pendientes.');
        return res.status(200).json({ result: result.body });
      }

      if (["mobile_create", "mobile_load", "mobile_execute"].includes(payload.action)) {
        if (!dependencies.mobileTests) throw new StudioHttpError(503, "La prueba para celular no está disponible.");
        if (payload.action === "mobile_create") return res.status(201).json({ snapshot: await dependencies.mobileTests.create(payload.snapshot, operator.uid) });
        const loadedSnapshot = payload.id === 'simple'
          ? await dependencies.simpleMobileTests.default(operator.uid)
          : payload.id === "default" ? await dependencies.mobileTests.default(operator.uid) : await dependencies.mobileTests.load(payload.id, operator.uid);
        const snapshot=adaptSimpleSnapshotRuntime(loadedSnapshot).snapshot;
        if (payload.action === "mobile_load") return res.status(200).json({ snapshot });
        const prepared = prepareMobileExecution(snapshot, payload.config, payload.variables, { internalOrigin });
        const { config, variables } = prepared;
        const [credential, headerCredentials] = await Promise.all([
          config.authType === "none" ? undefined : credentials.get(config.credentialId, config.authType),
          Promise.all(getHttpHeaderCredentialIds(config).map(async (id) => [id, await credentials.get(id, "apiKey")])).then((items) => new Map(items)),
        ]);
        const result = await execute(config, { variables, allowedOrigins, internalOrigin, credential, headerCredentials });
        return res.status(200).json({ result });
      }

      if (payload.action === "list") return res.status(200).json({ credentials: await credentials.list() });
      if (payload.action === "create") {
        return res.status(201).json({ credential: await credentials.create(payload.credential) });
      }
      if (payload.action !== "test") throw new StudioHttpError(400, "La acción de Studio no es válida.");

      const { config, variables = {} } = payload;
      if (!config || typeof config !== "object" || Array.isArray(config) ||
          !variables || typeof variables !== "object" || Array.isArray(variables)) {
        throw new StudioHttpError(400, "Revisá la configuración y los valores de prueba.");
      }
      const { authType, credentialId } = config;
      if (!["none", "bearer", "apiKey", "basic"].includes(authType)) {
        throw new StudioHttpError(400, "Elegí un tipo de autenticación válido.");
      }
      const [credential, headerCredentials] = await Promise.all([
        authType === "none" ? undefined : credentials.get(credentialId, authType),
        Promise.all(getHttpHeaderCredentialIds(config).map(async (id) => [id, await credentials.get(id, "apiKey")])).then((items) => new Map(items)),
      ]);
      const contextual = prepareConversationHttpRequest(config, variables, { internalOrigin });
      const result = await execute(contextual.config, { variables: contextual.variables, allowedOrigins, internalOrigin, credential, headerCredentials });
      return res.status(200).json({ result });
    } catch (error) {
      if (error instanceof StudioHttpError) return res.status(error.status).json({ error: error.message });
      return res.status(503).json({ error: "Studio no pudo completar la operación del backend. Intentá de nuevo." });
    }
  };
}

export default createStudioHttpHandler();
