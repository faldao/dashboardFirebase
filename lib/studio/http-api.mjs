import { asText, getVariable, PLACEHOLDER } from "./flow-variables.mjs";
import { resourceId } from "./model.mjs";

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
export const HTTP_BODY_FORMATS = ["none", "json", "form", "multipart", "text"];
export const HTTP_AUTH_TYPES = ["none", "bearer", "apiKey", "basic"];
export const HTTP_TIMEOUT_MIN = 100;
export const HTTP_TIMEOUT_MAX = 45000;

const MAX_BODY = 64 * 1024;
const MAX_PARAMS = 60;
const attachmentVariable = /^\{\{\s*([^{}]+?)\s*\}\}$/;
const headerName = /^[!#$%&'*+.^_`|~\-0-9A-Za-z]+$/;
const headerValue = /^[\t\x20-\x7e\x80-\xff]*$/;
const querySecretNames = new Set(["authorization", "apikey", "accesstoken", "refreshtoken", "token", "password", "clientsecret"]);
const sensitiveHeaders = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie", "api-key", "x-api-key", "x-auth-token"]);
const transportHeaders = new Set([
  "host", "connection", "content-length", "transfer-encoding", "te", "trailer", "upgrade", "expect",
  "proxy-connection", "accept-encoding", "keep-alive", "forwarded", "x-forwarded-for", "x-forwarded-host",
  "x-forwarded-proto", "x-http-method-override", "x-method-override",
]);

export class HttpApiRequestError extends Error {}

export function createHttpApiConfig() {
  return {
    url: "", method: "GET", query: [], headers: [], bodyFormat: "none", body: "", form: [],
    authType: "none", credentialId: "", timeoutMs: 10000,
  };
}

function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function replaceVars(template, readVariable, transform = asText) {
  let size = template.length;
  return template.replace(PLACEHOLDER, (token, name) => {
    const replacement = transform(readVariable(name.trim()));
    size += replacement.length - token.length;
    if (size > MAX_BODY) throw new HttpApiRequestError("El valor resuelto supera el tamaño máximo permitido.");
    return replacement;
  });
}

function dummy(template) {
  return replaceVars(template, () => "valor");
}

function hasSecretParam(name) {
  return querySecretNames.has(name.toLowerCase().replace(/[^a-z]/g, ""));
}

export function validHttpHeader(name, value) {
  return headerName.test(name) && headerValue.test(value);
}

export function isTransportHttpHeader(name) {
  return transportHeaders.has(name.toLowerCase());
}

function parseEndpoint(template, readVariable, options = {}) {
  if (typeof template !== "string" || template.length > 4096) {
    throw new HttpApiRequestError("Ingresá una URL HTTPS o una ruta interna de hasta 4096 caracteres.");
  }
  const input = template.trim();
  const relative = input.startsWith("/") && !input.startsWith("//");
  let endpoint = input;
  if (relative) {
    const base = options.validateOnly ? "https://example.invalid" : options.internalOrigin;
    let origin;
    try {
      origin = new URL(base);
    } catch {
      throw new HttpApiRequestError("El backend necesita configurar el origen HTTPS para las rutas internas.");
    }
    if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
      throw new HttpApiRequestError("El origen de las rutas internas debe ser un origen HTTPS válido.");
    }
    endpoint = origin.origin + input;
  }
  const match = /^(https:\/\/[^/?#]+)(\/[^?#]*)?(\?[^#]*)?$/i.exec(endpoint);
  if (!match || /[\s\x00-\x1f\x7f\\{}@]/.test(match[1])) {
    throw new HttpApiRequestError("Ingresá una URL HTTPS sin credenciales ni variables en el dominio.");
  }
  const [, origin, pathname = "", search = ""] = match;
  const remaining = (pathname + search).replace(PLACEHOLDER, "");
  if (/[\s\x00-\x1f\x7f\\{}]/.test(remaining)) {
    throw new HttpApiRequestError("Revisá el formato de la ruta y los parámetros de la URL.");
  }

  const escaped = (templatePart) => replaceVars(templatePart, readVariable, (value) => {
    try {
      return encodeURIComponent(asText(value));
    } catch {
      throw new HttpApiRequestError("Una variable de la URL contiene caracteres que no se pueden codificar.");
    }
  });
  const path = pathname.split("/").map((segment) => {
    const value = escaped(segment);
    if (segment !== value && /^(?:\.|%2e){1,2}$/i.test(value)) {
      throw new HttpApiRequestError("Una variable produjo un segmento de ruta inválido.");
    }
    return value;
  }).join("/");
  const resolvedSearch = escaped(search);
  let url;
  try {
    url = new URL(origin + path + resolvedSearch);
  } catch {
    throw new HttpApiRequestError("Ingresá una URL HTTPS válida.");
  }
  if ([...url.searchParams.keys()].some(hasSecretParam)) {
    throw new HttpApiRequestError("Configurá los parámetros de autenticación en una credencial guardada.");
  }
  return url;
}

function transformJson(template, substitute) {
  let inString = false;
  let escaped = false;
  let cursor = 0;
  let size = 0;
  const fragments = [];
  const append = (text) => {
    size += text.length;
    if (size > MAX_BODY) throw new HttpApiRequestError("El body JSON resuelto supera los 64 KiB.");
    fragments.push(text);
  };
  for (const token of template.matchAll(PLACEHOLDER)) {
    const prefix = template.slice(cursor, token.index);
    append(prefix);
    for (const char of prefix) {
      if (escaped) escaped = false;
      else if (inString && char === "\\") escaped = true;
      else if (char === '"') inString = !inString;
    }
    if (escaped) throw new HttpApiRequestError("Revisá la barra invertida antes de la variable en el body JSON.");
    append(substitute(token, inString));
    cursor = token.index + token[0].length;
  }
  append(template.slice(cursor));
  try {
    return JSON.parse(fragments.join(""));
  } catch {
    throw new HttpApiRequestError("El body JSON no es válido. Usá comillas para texto y {{variable}} sin comillas para conservar el tipo.");
  }
}

function renderJson(template, readVariable) {
  return JSON.stringify(transformJson(template, (token, inString) => {
    const variable = readVariable(token[1].trim());
    const literal = JSON.stringify(inString ? asText(variable) : variable);
    if (literal === undefined) throw new HttpApiRequestError("Una variable del body no tiene un valor JSON válido.");
    return inString ? literal.slice(1, -1) : literal;
  }));
}

export function formatHttpJsonBody(template) {
  // Choose a marker absent from both raw and Unicode-escaped original text.
  const plainText = template.replace(/\\u([a-fA-F0-9]{4})/g, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));
  let prefix = "__studio_http_var_";
  while (plainText.includes(prefix)) prefix += "_";
  const variables = [];
  const body = transformJson(template, (token, inString) => {
    const marker = `${prefix}${variables.length}__`;
    variables.push({ token: token[0], inString });
    return inString ? marker : JSON.stringify(marker);
  });
  return JSON.stringify(body, null, 2).replace(new RegExp(`"${prefix}(\\d+)__"|${prefix}(\\d+)__`, "g"), (match, quoted, raw) => {
    const entry = variables[Number(quoted ?? raw)];
    return entry.inString && quoted !== undefined ? `"${entry.token}"` : entry.token;
  });
}

function validateRows(rows, label, errors, validateRow) {
  if (!Array.isArray(rows) || rows.length > MAX_PARAMS) {
    errors.push(`${label} admite hasta ${MAX_PARAMS} filas.`);
    return;
  }
  rows.forEach((row, index) => {
    if (row?.enabled === false) {
      if (row.sensitive === true && row.value) errors.push(`${label}, fila ${index + 1}. Guardá el secreto como credencial.`);
      return;
    }
    if (typeof row?.key !== "string" || !row.key.trim() || typeof row?.value !== "string" ||
        row.key.length > 512 || row.value.length > 8192) {
      errors.push(`${label}, fila ${index + 1}. Revisá la clave y el valor.`);
    } else {
      const error = validateRow?.(row);
      if (error) errors.push(`${label}, fila ${index + 1}. ${error}`);
    }
  });
}

export function isSensitiveHttpHeader(key) {
  return sensitiveHeaders.has(key.toLowerCase());
}

function headerProblem(key, value, storedSecret = false) {
  const name = key.toLowerCase();
  if (!storedSecret && isSensitiveHttpHeader(name)) return "Usá una credencial guardada para este header.";
  if (isTransportHttpHeader(name) || !validHttpHeader(name, value)) return "El header tiene un nombre o valor que no está permitido.";
  return "";
}

function validCredentialId(value) {
  if (typeof value !== "string") return false;
  try {
    return resourceId(value) === value;
  } catch {
    return false;
  }
}

const enabledRows = (rows) => Array.isArray(rows) ? rows.filter((row) => row?.enabled !== false) : [];

export function getHttpHeaderCredentialIds(config) {
  if (!Array.isArray(config?.headers) || config.headers.length > MAX_PARAMS) return [];
  return [...new Set(enabledRows(config.headers).filter((row) => row?.sensitive === true && validCredentialId(row.credentialId))
    .map((row) => row.credentialId))];
}

export function validateHttpApiConfig(config) {
  if (!plainObject(config)) return ["Configurá la solicitud HTTP."];
  const errors = [];
  try {
    parseEndpoint(config.url, () => "valor", { validateOnly: true });
  } catch (error) {
    errors.push(error.message);
  }
  if (!HTTP_METHODS.includes(config.method)) errors.push("Elegí un método HTTP válido.");
  if (!HTTP_BODY_FORMATS.includes(config.bodyFormat)) errors.push("Elegí un formato de body válido.");
  if (config.method === "GET" && config.bodyFormat !== "none") errors.push("Las solicitudes GET usan parámetros de consulta y no llevan body.");
  if (!HTTP_AUTH_TYPES.includes(config.authType)) errors.push("Elegí un método de autenticación válido.");
  if (config.authType !== "none" && !validCredentialId(config.credentialId)) {
    errors.push("Seleccioná una credencial guardada.");
  }
  if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < HTTP_TIMEOUT_MIN || config.timeoutMs > HTTP_TIMEOUT_MAX) {
    errors.push(`Indicá un tiempo máximo entre ${HTTP_TIMEOUT_MIN} y ${HTTP_TIMEOUT_MAX} ms.`);
  }
  validateRows(config.query, "Parámetros de consulta", errors, ({ key }) => hasSecretParam(dummy(key).trim()) && "Usá una credencial guardada para este parámetro.");
  const staticHeaders = new Set();
  validateRows(config.headers, "Headers", errors, ({ key, value, sensitive, credentialId }) => {
    const name = key.trim().toLowerCase();
    const isStatic = dummy(name) === name;
    if (isStatic && staticHeaders.has(name)) return "El header ya está definido.";
    if (isStatic) staticHeaders.add(name);
    if (sensitive === true) {
      if (!isStatic || value || !validCredentialId(credentialId)) {
        return "Un header sensible necesita un nombre fijo y una referencia a una credencial guardada.";
      }
      return headerProblem(name, "", true);
    }
    return headerProblem(dummy(name), dummy(value));
  });
  if (config.bodyFormat === "form") validateRows(config.form, "Formulario", errors);
  if (config.bodyFormat === "multipart") validateRows(config.form, "Multipart", errors, ({ kind, value }) => {
    if (kind != null && kind !== "text" && kind !== "file") return "Elegí texto o archivo.";
    if (kind === "file" && !attachmentVariable.test(value.trim())) return "Elegí una variable de archivo completa.";
    return "";
  });
  if (["json", "text"].includes(config.bodyFormat)) {
    if (typeof config.body !== "string" || config.body.length > MAX_BODY) errors.push("Ingresá un body de hasta 64 KiB.");
    else if (config.bodyFormat === "json") {
      try {
        renderJson(config.body, () => null);
      } catch (error) {
        errors.push(error.message);
      }
    }
  }
  return errors;
}

export function getHttpApiVariableNames(config) {
  const rows = [config?.query, config?.headers, ["form", "multipart"].includes(config?.bodyFormat) && config.form].flatMap(enabledRows);
  const fields = [config?.url, ["json", "text"].includes(config?.bodyFormat) && config.body,
    ...rows.flatMap((row) => row?.sensitive ? [] : [row?.key, row?.value])];
  return [...new Set(fields.flatMap((value) => typeof value === "string" ? [...value.matchAll(PLACEHOLDER)].map((token) => token[1].trim()).filter(Boolean) : []))];
}

function multipartName(value) {
  if (!value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) throw new HttpApiRequestError("El nombre de una parte multipart no es válido.");
  return value.replace(/["\\]/g, "\\$&");
}

function readAttachment(file) {
  const contentType = file?.contentType || "application/octet-stream";
  if (!plainObject(file) || typeof file.name !== "string" || file.name.length > 255 || /[/\\]/.test(file.name) ||
      typeof contentType !== "string" || !/^[a-z0-9.+_-]+\/[a-z0-9.+_-]+$/i.test(contentType) ||
      typeof file.base64 !== "string" || file.base64.length > Math.ceil(MAX_BODY / 3) * 4 ||
      !/^(?:[a-z0-9+/]{4})*(?:[a-z0-9+/]{2}==|[a-z0-9+/]{3}=)?$/i.test(file.base64)) {
    throw new HttpApiRequestError("La variable de archivo necesita nombre, MIME válido y contenido Base64.");
  }
  let decoded;
  try {
    decoded = atob(file.base64);
    if (btoa(decoded) !== file.base64) throw new Error();
  } catch {
    throw new HttpApiRequestError("El contenido Base64 del archivo no es válido.");
  }
  return { name: multipartName(file.name), contentType, bytes: Uint8Array.from(decoded, (byte) => byte.charCodeAt(0)) };
}

function buildMultipart(rows, text, readVariable) {
  const boundary = `studio-${globalThis.crypto.randomUUID()}`;
  const encoder = new TextEncoder();
  const chunks = [];
  const preview = [];
  let size = 0;
  const append = (chunk) => {
    const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk;
    size += bytes.length;
    if (size > MAX_BODY) throw new HttpApiRequestError("El body multipart supera los 64 KiB.");
    chunks.push(bytes);
  };
  for (const row of rows) {
    const key = multipartName(text(row.key));
    append(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"`);
    if (row.kind === "file") {
      const name = attachmentVariable.exec(row.value.trim())[1].trim();
      const file = readAttachment(readVariable(name));
      append(`; filename="${file.name}"\r\nContent-Type: ${file.contentType}\r\n\r\n`);
      append(file.bytes);
      preview.push({ key, filename: file.name, contentType: file.contentType, size: file.bytes.length });
    } else {
      const value = text(row.value);
      append(`\r\n\r\n${value}`);
      preview.push({ key, value });
    }
    append("\r\n");
  }
  append(`--${boundary}--\r\n`);
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return { body, preview, boundary };
}

export function prepareHttpRequest(config, variables = {}, options = {}) {
  const errors = validateHttpApiConfig(config);
  if (errors.length) throw new HttpApiRequestError(errors.join(" "));
  if (!plainObject(variables)) throw new HttpApiRequestError("Ingresá los valores de prueba como un objeto JSON.");
  const readVariable = (name) => {
    const value = getVariable(variables, name);
    if (value === undefined) throw new HttpApiRequestError(`Falta un valor para la variable «${name}».`);
    return value;
  };
  const text = (template) => replaceVars(template, readVariable);
  const url = parseEndpoint(config.url, readVariable, options);
  for (const row of enabledRows(config.query)) {
    const key = text(row.key).trim();
    if (!key || hasSecretParam(key)) throw new HttpApiRequestError("Un parámetro de consulta generó una clave inválida o reservada para autenticación.");
    url.searchParams.append(key, text(row.value));
  }
  if (url.href.length > 8192) throw new HttpApiRequestError("La URL resuelta supera los 8192 caracteres.");

  const headers = Object.create(null);
  const secretHeaders = Object.create(null);
  let headerSize = 0;
  for (const row of enabledRows(config.headers)) {
    const key = text(row.key).trim().toLowerCase();
    if (Object.hasOwn(headers, key) || Object.hasOwn(secretHeaders, key)) throw new HttpApiRequestError("Dos filas generan el mismo header.");
    if (row.sensitive === true) {
      secretHeaders[key] = row.credentialId;
      continue;
    }
    const value = text(row.value);
    const problem = headerProblem(key, value);
    if (problem) throw new HttpApiRequestError(problem);
    if (value.length > 8192) throw new HttpApiRequestError("Un header resuelto supera los 8192 caracteres.");
    headers[key] = value;
    headerSize += key.length + value.length;
    if (headerSize > 32 * 1024) throw new HttpApiRequestError("Los headers resueltos superan los 32 KiB.");
  }

  let body;
  let multipartPreview;
  if (config.bodyFormat === "json") {
    body = renderJson(config.body, readVariable);
    headers["content-type"] ??= "application/json";
  } else if (config.bodyFormat === "form") {
    const form = new URLSearchParams();
    let size = 0;
    for (const row of enabledRows(config.form)) {
      const key = text(row.key).trim();
      if (!key) throw new HttpApiRequestError("Un campo del formulario generó una clave vacía.");
      const value = text(row.value);
      size += key.length + value.length;
      if (size > MAX_BODY) throw new HttpApiRequestError("El formulario resuelto supera los 64 KiB.");
      form.append(key, value);
    }
    body = form.toString();
    headers["content-type"] ??= "application/x-www-form-urlencoded";
  } else if (config.bodyFormat === "multipart") {
    const multipart = buildMultipart(enabledRows(config.form), text, readVariable);
    body = multipart.body;
    multipartPreview = multipart.preview;
    headers["content-type"] = `multipart/form-data; boundary=${multipart.boundary}`;
  } else if (config.bodyFormat === "text") {
    body = text(config.body);
    headers["content-type"] ??= "text/plain; charset=utf-8";
  }
  if (typeof body === "string" && new TextEncoder().encode(body).length > MAX_BODY) {
    throw new HttpApiRequestError("El body resuelto supera los 64 KiB.");
  }
  return { url, method: config.method, headers, secretHeaders, body, multipartPreview, timeoutMs: config.timeoutMs };
}
