import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { isTransportHttpHeader, validHttpHeader } from "./http-api.mjs";

export const CREDENTIAL_COLLECTION = "studio_http_credentials";
const authTypes = new Set(["bearer", "apiKey", "basic"]);
const credentialIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fieldName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const forbiddenHeaders = new Set(["cookie", "set-cookie", "proxy-authorization"]);

export class StudioHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function readCredentialEncryptionKey(value) {
  const normalized = value?.trim() || "";
  const key = Buffer.from(normalized, "base64");
  if (key.length !== 32 || key.toString("base64") !== normalized) {
    throw new StudioHttpError(503, "El depósito de credenciales de Studio necesita configuración.");
  }
  return key;
}

export function httpsOrigin(value) {
  if (typeof value !== "string" || value.length > 256) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password &&
      url.pathname === "/" && !url.search && !url.hash ? url.origin : null;
  } catch {
    return null;
  }
}

function secretText(value, limit = 4096) {
  return typeof value === "string" && Boolean(value.trim()) && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value);
}

function associatedData(metadata) {
  return JSON.stringify(["studio-http-credential.v1", metadata.id, metadata.name, metadata.type, metadata.origin]);
}

function encryptSecret(secret, metadata, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(associatedData(metadata)));
  const box = Buffer.concat([cipher.update(JSON.stringify(secret), "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    ciphertext: box.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}

function decryptSecret(box, metadata, key) {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64"));
    decipher.setAAD(Buffer.from(associatedData(metadata)));
    decipher.setAuthTag(Buffer.from(box.tag, "base64"));
    const content = Buffer.concat([decipher.update(Buffer.from(box.ciphertext, "base64")), decipher.final()]);
    return JSON.parse(content.toString("utf8"));
  } catch {
    throw new StudioHttpError(409, "La credencial guardada no se puede abrir. Guardá una credencial nueva para esta API.");
  }
}

function readSecret(credential) {
  const { type } = credential;
  if (type === "bearer" && secretText(credential.token) && /^[\x21-\x7e]+$/.test(credential.token)) {
    return { token: credential.token };
  }
  if (type === "basic" && secretText(credential.username, 512) && !credential.username.includes(":") && secretText(credential.password)) {
    return { username: credential.username, password: credential.password };
  }
  if (type === "apiKey") {
    const { location, keyName, value } = credential;
    if ((location === "header" || location === "query") && typeof keyName === "string" && keyName.length <= 120 &&
        fieldName.test(keyName) && secretText(value) &&
        (location === "query" || (!forbiddenHeaders.has(keyName.toLowerCase()) &&
          !isTransportHttpHeader(keyName) && validHttpHeader(keyName, value)))) {
      return { location, keyName, value };
    }
  }
  throw new StudioHttpError(400, "Completá los campos de autenticación con valores válidos.");
}

function publicMetadata(id, record) {
  if (!credentialIdPattern.test(id) || !authTypes.has(record?.type) || !secretText(record?.name, 80) ||
      httpsOrigin(record.origin) !== record.origin) return null;
  return { id, name: record.name, type: record.type, origin: record.origin };
}

export function createCredentialStore(collection, encryptionKey, allowedOrigins) {
  return {
    // Called only by server configuration, never with browser-supplied IDs or secrets.
    async ensureManaged(id, owner, credential) {
      const origin = httpsOrigin(credential?.origin);
      const metadata = publicMetadata(id, { ...credential, origin });
      if (!metadata || !allowedOrigins.has(origin) || typeof owner !== "string" || !owner) {
        throw new StudioHttpError(503, "La credencial del servicio necesita configuración.");
      }
      const secret = readSecret(credential);
      const ref = collection.doc(id);
      const previous = await ref.get();
      if (previous.exists) {
        const record = previous.data();
        if (record.managedBy !== owner || JSON.stringify(publicMetadata(id, record)) !== JSON.stringify(metadata)) {
          throw new StudioHttpError(409, "La referencia del servicio ya está ocupada por otra credencial.");
        }
        if (JSON.stringify(decryptSecret(record.box, metadata, encryptionKey)) === JSON.stringify(secret)) return metadata;
        await ref.update({ box: encryptSecret(secret, metadata, encryptionKey), updatedAt: Date.now() });
      } else {
        try {
          await ref.create({ name: metadata.name, type: metadata.type, origin, managedBy: owner,
            box: encryptSecret(secret, metadata, encryptionKey), createdAt: Date.now() });
        } catch (error) {
          if (error?.code !== 6 && error?.code !== "already-exists") throw error;
          const concurrent = await ref.get();
          const record = concurrent.data();
          if (!concurrent.exists || record.managedBy !== owner ||
              JSON.stringify(publicMetadata(id, record)) !== JSON.stringify(metadata) ||
              JSON.stringify(decryptSecret(record.box, metadata, encryptionKey)) !== JSON.stringify(secret)) {
            throw new StudioHttpError(409, "La configuración del servicio cambió. Volvé a intentar.");
          }
        }
      }
      return metadata;
    },

    async list() {
      const snapshot = await collection.orderBy("createdAt", "desc").get();
      return snapshot.docs.flatMap((doc) => {
        const metadata = publicMetadata(doc.id, doc.data());
        return metadata && allowedOrigins.has(metadata.origin) ? [metadata] : [];
      });
    },

    async create(credential) {
      const id = randomUUID();
      const origin = httpsOrigin(credential?.origin);
      if (!origin || !allowedOrigins.has(origin)) {
        throw new StudioHttpError(400, "Elegí un origen HTTPS habilitado para esta credencial.");
      }
      const submittedName = typeof credential.name === "string" ? credential.name.trim() : null;
      const metadata = publicMetadata(id, { ...credential, name: submittedName, origin });
      if (!metadata) throw new StudioHttpError(400, "Ingresá un nombre y un tipo de autenticación válidos.");
      const { name, type } = metadata;
      const box = encryptSecret(readSecret(credential), metadata, encryptionKey);
      await collection.doc(id).create({ name, type, origin, box, createdAt: Date.now() });
      return metadata;
    },

    async get(id, expectedType) {
      if (typeof id !== "string" || !credentialIdPattern.test(id)) {
        throw new StudioHttpError(400, "Seleccioná una credencial guardada.");
      }
      const snapshot = await collection.doc(id).get();
      const record = snapshot.exists ? snapshot.data() : null;
      const metadata = publicMetadata(id, record);
      if (!metadata || metadata.type !== expectedType || !allowedOrigins.has(metadata.origin)) {
        throw new StudioHttpError(400, "La credencial elegida no está disponible para esta autenticación.");
      }
      return { ...metadata, ...decryptSecret(record.box, metadata, encryptionKey) };
    },
  };
}
