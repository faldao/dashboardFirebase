import dns from "node:dns/promises";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { HttpApiRequestError, isSensitiveHttpHeader, isTransportHttpHeader, prepareHttpRequest, validHttpHeader } from "./http-api.mjs";

const MAX_RESPONSE_BYTES = 256 * 1024;
const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) blocked.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  blocked.addSubnet(address, prefix, "ipv6");
}
const globalIPv6 = new BlockList();
globalIPv6.addSubnet("2000::", 3, "ipv6");

function publicAddress({ address, family }) {
  if (family === 4) return !blocked.check(address, "ipv4");
  return family === 6 && globalIPv6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

function checkOrigin(origin, allowedOrigins) {
  const configured = typeof allowedOrigins === "string" ? allowedOrigins.split(/[\s,]+/) : allowedOrigins ?? [];
  for (const allowed of configured) {
    try {
      const url = new URL(allowed);
      if (url.origin === origin && url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash) return;
    } catch {
      // Ignore malformed allowlist entries.
    }
  }
  throw new HttpApiRequestError("El origen HTTPS de esta API no está autorizado en el backend.");
}

function abortable(promise, signal) {
  signal.throwIfAborted();
  let abort;
  const aborted = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener("abort", abort));
}

async function resolvePublicAddress(url, signal) {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(hostname);
  const records = family ? [{ address: hostname, family }] : await abortable(dns.lookup(hostname, { all: true, order: "verbatim" }), signal);
  if (!records.length || records.some((record) => !publicAddress(record))) {
    throw new HttpApiRequestError("El dominio de la API tiene que resolver a una dirección pública autorizada.");
  }
  return records.find((record) => record.family === 4) ?? records[0];
}

function applyCredential(request, authType, credential) {
  if (authType === "none") return [];
  if (!credential || credential.type !== authType || credential.origin !== request.url.origin) {
    throw new HttpApiRequestError("La credencial no está disponible para el origen y el tipo de autenticación elegidos.");
  }
  const { headers, url } = request;
  const validSecret = (value) => typeof value === "string" && value.length > 0 && value.length <= 4096 && !/[\r\n\0]/.test(value);

  if (authType === "bearer" && validSecret(credential.token) && validHttpHeader("authorization", credential.token)) {
    headers.authorization = `Bearer ${credential.token}`;
    return [credential.token, headers.authorization];
  }
  if (authType === "basic" && validSecret(credential.username) && validSecret(credential.password) && !credential.username.includes(":")) {
    const combined = `${credential.username}:${credential.password}`;
    const encoded = Buffer.from(combined, "utf8").toString("base64");
    headers.authorization = `Basic ${encoded}`;
    return [credential.username, credential.password, combined, encoded, headers.authorization];
  }
  if (authType === "apiKey" && validSecret(credential.value) && validSecret(credential.keyName)) {
    const name = credential.keyName;
    if (credential.location === "query") {
      if (url.searchParams.has(name)) throw new HttpApiRequestError("El parámetro de la credencial ya existe en la solicitud.");
      url.searchParams.set(name, credential.value);
      if (url.href.length > 8192) throw new HttpApiRequestError("La URL resuelta supera los 8192 caracteres.");
      return [credential.value];
    }
    if (credential.location === "header" && validHttpHeader(name, credential.value) && !isTransportHttpHeader(name)) {
      const header = name.toLowerCase();
      if (Object.hasOwn(headers, header)) throw new HttpApiRequestError("El header de la credencial ya existe en la solicitud.");
      headers[header] = credential.value;
      return [credential.value];
    }
  }
  throw new HttpApiRequestError("La credencial guardada está incompleta o tiene un formato inválido.");
}

function applyHeaderCredentials(request, headerCredentials) {
  const secrets = [];
  for (const [header, credentialId] of Object.entries(request.secretHeaders)) {
    const credential = headerCredentials.get(credentialId);
    if (credential?.type !== "apiKey" || credential.location !== "header" || credential.keyName?.toLowerCase() !== header) {
      throw new HttpApiRequestError("Un header sensible requiere una credencial API Key para ese mismo nombre de header.");
    }
    secrets.push(...applyCredential(request, "apiKey", credential));
  }
  return secrets;
}

function redact(body, secrets) {
  if (!secrets.length) return body;
  const sensitive = [...new Set(secrets.flatMap((value) => [
    value, encodeURIComponent(value.toWellFormed()), new URLSearchParams([["value", value]]).toString().slice(6),
  ]))].sort((a, b) => b.length - a.length);
  const matcher = new RegExp(sensitive.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  const strip = (value) => value.replace(matcher, "[credencial oculta]");
  const walk = (value) => {
    if (typeof value === "string") return strip(value);
    if ((typeof value === "number" || typeof value === "boolean") && sensitive.includes(String(value))) return "[credencial oculta]";
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [strip(key), walk(item)]));
    }
    return value;
  };
  return walk(body);
}

function visibleHeaders(headers, secrets, hiddenHeaders) {
  return redact(Object.fromEntries(Object.entries(headers).map(([name, value]) => [
    name,
    isSensitiveHttpHeader(name) || Object.hasOwn(hiddenHeaders, name.toLowerCase()) ? "[credencial oculta]" : value,
  ])), secrets);
}

function responseBody(text, contentType) {
  if (!text) return null;
  const type = String(contentType ?? "").split(";", 1)[0].trim();
  if (/[/+]json$/i.test(type) || /^\s*[[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

function sendRequest(request, address, signal, setStatus) {
  const headers = { ...request.headers, "accept-encoding": "identity" };
  if (request.body !== undefined) headers["content-length"] = Buffer.byteLength(request.body);
  return new Promise((resolve, reject) => {
    const req = https.request(request.url, {
      method: request.method,
      headers,
      agent: false,
      rejectUnauthorized: true,
      signal,
      // Keep the TLS hostname and use the same address checked by the DNS policy.
      lookup(_hostname, options, callback) {
        if (options.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
    }, (response) => {
      setStatus(response.statusCode);
      const buffers = [];
      let size = 0;
      response.on("error", reject);
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          response.destroy(new HttpApiRequestError("La respuesta supera los 256 KiB."));
        } else {
          buffers.push(chunk);
        }
      });
      response.on("end", () => {
        const encoding = response.headers["content-encoding"];
        if (encoding && encoding.toLowerCase() !== "identity") {
          reject(new HttpApiRequestError("La API respondió con una compresión no admitida."));
          return;
        }
        resolve({ text: Buffer.concat(buffers).toString("utf8"), headers: response.headers });
      });
    });
    req.on("error", reject);
    req.end(request.body);
  });
}

export async function executeHttpApi(config, { variables = {}, allowedOrigins, credential, headerCredentials = new Map(), internalOrigin } = {}) {
  const started = performance.now();
  let status = null;
  let signal;
  let preview = null;
  try {
    const request = prepareHttpRequest(config, variables, { internalOrigin });
    signal = AbortSignal.timeout(request.timeoutMs);
    checkOrigin(request.url.origin, allowedOrigins);
    const secrets = [...applyCredential(request, config.authType, credential), ...applyHeaderCredentials(request, headerCredentials)];
    const headerSize = Object.entries(request.headers).reduce((sum, [key, value]) => sum + key.length + value.length, 0);
    if (headerSize > 32 * 1024) throw new HttpApiRequestError("Los headers resueltos superan los 32 KiB.");
    const hiddenHeaders = { ...request.secretHeaders };
    if (credential?.type === "apiKey" && credential.location === "header") hiddenHeaders[credential.keyName.toLowerCase()] = true;
    preview = {
      method: request.method,
      url: redact(request.url.href, secrets),
      headers: visibleHeaders(request.headers, secrets, hiddenHeaders),
      body: redact(request.multipartPreview ?? (config.bodyFormat === "json" ? JSON.parse(request.body) : request.body ?? null), secrets),
    };
    const address = await resolvePublicAddress(request.url, signal);
    const received = await sendRequest(request, address, signal, (code) => { status = code; });
    const body = redact(responseBody(received.text, received.headers["content-type"]), secrets);
    const headers = visibleHeaders(received.headers, secrets, hiddenHeaders);
    const ok = status >= 200 && status < 300;
    const error = ok ? null : status >= 300 && status < 400
      ? `La API devolvió una redirección (HTTP ${status}). Configurá su URL de destino directamente.`
      : `La API respondió HTTP ${status}.`;
    return { ok, status, durationMs: Math.round(performance.now() - started), body, headers, request: preview, error };
  } catch (failure) {
    const error = signal?.aborted ? "La API no respondió dentro del tiempo máximo configurado."
      : failure instanceof HttpApiRequestError ? failure.message : "No se pudo conectar con la API. Revisá el dominio y su certificado HTTPS.";
    return { ok: false, status, durationMs: Math.round(performance.now() - started), body: null, headers: {}, request: preview, error };
  }
}
