import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import https from "node:https";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createHttpApiConfig, formatHttpJsonBody, getHttpApiVariableNames, prepareHttpRequest, validateHttpApiConfig } from "../lib/studio/http-api.mjs";
import { executeHttpApi } from "../lib/studio/http-api-execution.mjs";

const origin = "https://api.example.com";
const request = (fields = {}) => ({ ...createHttpApiConfig(), url: `${origin}/reservas`, ...fields });

function mockResponse(t, { status = 200, body = "", contentType = "application/json", headers = {} } = {}) {
  const lookups = t.mock.method(dns, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  const calls = t.mock.method(https, "request", (url, options, callback) => {
    const req = new EventEmitter();
    req.end = () => {
      const response = new PassThrough();
      response.statusCode = status;
      response.headers = { "content-type": contentType, ...headers };
      callback(response);
      response.end(body);
    };
    return req;
  });
  return { lookups, calls };
}

test("resuelve variables como JSON con tipo y escapa los segmentos y parámetros", () => {
  const config = request({
    url: `${origin}/reservas/{{referencia}}?tipo={{tipo}}`,
    method: "POST",
    query: [{ key: "buscar", value: "{{huesped.nombre}}" }],
    headers: [{ key: "X-Operacion", value: "reserva-{{tipo}}" }],
    bodyFormat: "json",
    body: '{"id": {{id}}, "activo": {{activo}}, "huesped": {{huesped}}, "detalle": "ref: {{referencia}}", "literal": "{{id}}"}',
  });
  const variables = {
    id: 23, activo: true, huesped: { nombre: 'Lía "Sosa"' }, tipo: "propia&nueva=true", referencia: 'x/../y?q="n"\n',
  };
  assert.deepEqual(validateHttpApiConfig(config), []);
  assert.deepEqual(getHttpApiVariableNames(config), ["referencia", "tipo", "id", "activo", "huesped", "huesped.nombre"]);
  const result = prepareHttpRequest(config, variables);
  assert.equal(result.url.pathname, "/reservas/x%2F..%2Fy%3Fq%3D%22n%22%0A");
  assert.deepEqual([...result.url.searchParams], [["tipo", variables.tipo], ["buscar", variables.huesped.nombre]]);
  assert.equal(result.headers["x-operacion"], `reserva-${variables.tipo}`);
  assert.equal(result.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(result.body), { id: 23, activo: true, huesped: variables.huesped, detalle: `ref: ${variables.referencia}`, literal: "23" });
});

test("mantiene claves repetidas en formularios y aplica sintaxis de variables del flujo", () => {
  const config = request({ method: "PATCH", bodyFormat: "form", form: [
    { key: "invitados", value: "{{huesped.nombre}}" },
    { key: "invitados", value: "{{equipo[1]}}" },
  ] });
  const result = prepareHttpRequest(config, { "huesped.nombre": "Lía + Sosa", huesped: { nombre: "otro" }, equipo: ["uno", "dos&"] });
  assert.equal(result.body, "invitados=L%C3%ADa+%2B+Sosa&invitados=dos%26");
  assert.equal(result.headers["content-type"], "application/x-www-form-urlencoded");
  assert.equal(prepareHttpRequest(request({ method: "POST", bodyFormat: "text", body: "Hola {{nombre}}" }), { nombre: "Andrea" }).body, "Hola Andrea");
});

test("valida campos y rechaza las resoluciones inválidas antes de solicitar", () => {
  assert.match(validateHttpApiConfig(request({ url: "https://{{dominio}}/reservas" }))[0], /dominio/);
  assert.match(validateHttpApiConfig(request({ url: `${origin}/reservas?api_key=valor` }))[0], /credencial/);
  assert.match(validateHttpApiConfig(request({ bodyFormat: "text" }))[0], /GET/);
  assert.match(validateHttpApiConfig(request({ method: "PUT", bodyFormat: "json", body: '{"id": {{id}}' }))[0], /JSON/);
  assert.match(validateHttpApiConfig(request({ authType: "bearer" }))[0], /credencial/);
  assert.match(validateHttpApiConfig(request({ timeoutMs: 1 }))[0], /tiempo máximo/);
  assert.throws(() => prepareHttpRequest(request({ url: `${origin}/{{id}}` }), {}), /Falta un valor/);
  assert.throws(() => prepareHttpRequest(request({ url: `${origin}/{{id}}` }), { id: ".." }), /segmento/);
  assert.throws(() => prepareHttpRequest(request({ headers: [{ key: "Id", value: "{{variable}}" }] }), { variable: "uno\r\nId: 2" }), /header/);
  assert.throws(() => prepareHttpRequest(request({ query: [{ key: "{{clave}}", value: "literal" }] }), { clave: "api_key" }), /autenticación/);
  assert.throws(() => prepareHttpRequest(request({ method: "POST", bodyFormat: "json", body: "[{{dato}},{{dato}}]" }), { dato: "x".repeat(40000) }), /64 KiB/);
});

test("ejecuta con TLS y DNS fijado, y oculta las credenciales reflejadas en el cuerpo", async (t) => {
  const password = "clave oculta";
  const username = "operador";
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const { lookups, calls } = mockResponse(t, { body: JSON.stringify({ auth: authorization, identity: [username, encodeURIComponent(password)], reserva: { nombre: "Lía" } }) });
  const config = request({ authType: "basic", credentialId: "reserva-dev" });
  const result = await executeHttpApi(config, { allowedOrigins: [origin], credential: { type: "basic", origin, username, password } });
  assert.deepEqual(result.body, { auth: "[credencial oculta]", identity: ["[credencial oculta]", "[credencial oculta]"], reserva: { nombre: "Lía" } });
  assert.equal(result.status, 200);
  assert.equal(result.ok, true);
  assert.equal(result.error, null);
  assert.equal(typeof result.durationMs, "number");
  assert.equal(lookups.mock.callCount(), 1);
  const [url, options] = calls.mock.calls[0].arguments;
  assert.equal(url.origin, origin);
  assert.equal(options.headers.authorization, authorization);
  assert.equal(options.rejectUnauthorized, true);
  options.lookup("api.example.com", { all: true }, (error, records) => {
    assert.equal(error, null);
    assert.deepEqual(records, [{ address: "1.1.1.1", family: 4 }]);
  });
});

test("el origen de la credencial, la lista y la red se validan antes de la conexión", async (t) => {
  const { lookups, calls } = mockResponse(t);
  const unauthorised = await executeHttpApi(request(), { allowedOrigins: [] });
  assert.match(unauthorised.error, /no está autorizado/);
  const incorrectCredential = await executeHttpApi(request({ authType: "bearer", credentialId: "test" }), {
    allowedOrigins: [origin], credential: { type: "bearer", origin: "https://otra.example.com", token: "valor-no-publico" },
  });
  assert.match(incorrectCredential.error, /origen/);
  const internal = "https://127.0.0.1";
  const blocked = await executeHttpApi(request({ url: internal }), { allowedOrigins: [internal] });
  assert.match(blocked.error, /dirección pública/);
  assert.equal(lookups.mock.callCount(), 0);
  assert.equal(calls.mock.callCount(), 0);
});

test("una redirección o un error HTTP conserva el cuerpo y no genera otro intento", async (t) => {
  const { calls } = mockResponse(t, { status: 302, body: '{"mensaje":"cambió"}' });
  const result = await executeHttpApi(request(), { allowedOrigins: [origin] });
  assert.equal(result.ok, false);
  assert.equal(result.status, 302);
  assert.match(result.error, /redirección/);
  assert.deepEqual(result.body, { mensaje: "cambió" });
  assert.equal(calls.mock.callCount(), 1);
});

test("las rutas internas usan el origen del servidor y respeta la misma autorización", async (t) => {
  const config = request({ url: "/reservas/{{id}}" });
  assert.deepEqual(validateHttpApiConfig(config), []);
  assert.throws(() => prepareHttpRequest(config, { id: "A" }), /origen HTTPS/);
  assert.match(validateHttpApiConfig(request({ url: "//otra.example.com/path" }))[0], /HTTPS/);
  assert.throws(() => prepareHttpRequest(config, { id: "A" }, { internalOrigin: `${origin}/otra` }), /origen HTTPS/);
  assert.equal(prepareHttpRequest(config, { id: "A/B" }, { internalOrigin: origin }).url.href, `${origin}/reservas/A%2FB`);
  const denied = await executeHttpApi(config, { variables: { id: "A" }, internalOrigin: origin, allowedOrigins: [] });
  assert.match(denied.error, /no está autorizado/);
  const { calls } = mockResponse(t);
  const allowed = await executeHttpApi(config, { variables: { id: "A" }, internalOrigin: origin, allowedOrigins: [origin] });
  assert.equal(allowed.request.url, `${origin}/reservas/A`);
  assert.equal(calls.mock.callCount(), 1);
});

test("excluye las filas desactivadas de la ejecución y las variables de prueba", () => {
  const config = request({ method: "POST", bodyFormat: "form", query: [
    { key: "uno", value: "{{a}}" }, { key: "clave", value: "{{ausente}}", enabled: false },
  ], headers: [{ key: "Host", value: "{{ausente}}", enabled: false }], form: [
    { key: "dato", value: "{{c}}" }, { key: "previo", value: "{{ausente}}", enabled: false },
  ] });
  assert.deepEqual(getHttpApiVariableNames(config), ["a", "c"]);
  const prepared = prepareHttpRequest(config, { a: 12, c: false });
  assert.equal(prepared.url.search, "?uno=12");
  assert.equal(prepared.body, "dato=false");
  assert.equal(prepared.headers.host, undefined);
});

test("resuelve un multipart con archivo adjunto estructurado y genera su propio boundary", () => {
  const config = request({ method: "PUT", bodyFormat: "multipart", headers: [{ key: "Content-Type", value: "incorrecto" }], form: [
    { key: "titulo", value: "{{nombre}}" }, { key: "archivo", value: "{{datos.archivo}}", kind: "file" },
  ] });
  const variables = { nombre: "Lía", datos: { archivo: { name: "reserva.txt", contentType: "text/plain", base64: "QQD/" } } };
  assert.deepEqual(getHttpApiVariableNames(config), ["nombre", "datos.archivo"]);
  const { body, headers, multipartPreview } = prepareHttpRequest(config, variables);
  const boundary = headers["content-type"].split("boundary=")[1];
  const posted = Buffer.from(body);
  assert.ok(posted.includes(`--${boundary}\r\nContent-Disposition: form-data; name="titulo"\r\n\r\nLía\r\n`));
  assert.ok(posted.includes('name="archivo"; filename="reserva.txt"\r\nContent-Type: text/plain\r\n'));
  assert.ok(posted.includes(Buffer.from([65, 0, 255])));
  assert.ok(posted.includes(`--${boundary}--\r\n`));
  assert.deepEqual(multipartPreview, [{ key: "titulo", value: "Lía" }, { key: "archivo", filename: "reserva.txt", contentType: "text/plain", size: 3 }]);
  assert.throws(() => prepareHttpRequest(config, { nombre: "Lía", "datos.archivo": "https://example.com/file.txt" }), /Base64/);
});

test("redacta un header sensible y cookies en la solicitud y la respuesta de la prueba", async (t) => {
  const value = "fixture header key";
  const fakeCredential = { type: "apiKey", location: "header", origin, keyName: "X-Sistema", value };
  const { calls } = mockResponse(t, { body: JSON.stringify({ mirror: value }), headers: {
    "x-sistema": "oculto incluso si cambia", "set-cookie": ["sesion=privada"], "x-debug": encodeURIComponent(value), "x-public": "disponible",
  } });
  const config = request({ headers: [{ key: "X-Sistema", value: "", sensitive: true, credentialId: "sistema" }] });
  const result = await executeHttpApi(config, { allowedOrigins: [origin], headerCredentials: new Map([["sistema", fakeCredential]]) });
  assert.equal(calls.mock.calls[0].arguments[1].headers["x-sistema"], value);
  assert.equal(result.request.headers["x-sistema"], "[credencial oculta]");
  assert.equal(result.headers["set-cookie"], "[credencial oculta]");
  assert.equal(result.headers["x-sistema"], "[credencial oculta]");
  assert.equal(result.headers["x-debug"], "[credencial oculta]");
  assert.equal(result.headers["x-public"], "disponible");
  assert.equal(result.body.mirror, "[credencial oculta]");
  assert.ok(!JSON.stringify(result).includes(value));
  await executeHttpApi(config, { allowedOrigins: [origin], headerCredentials: new Map([["sistema", { ...fakeCredential, keyName: "otro" }]]) });
  assert.equal(calls.mock.callCount(), 1);
});

test("formatea el JSON preservando variables de tipo completo y dentro de strings", () => {
  const source = '{"id":{{id}},"nota":"hola {{nombre}}","{{clave}}":"{{texto}}","arr":[{{a}},{{b}}]}';
  const formatted = formatHttpJsonBody(source);
  assert.match(formatted, /\n  "id": \{\{id\}\}/);
  assert.match(formatted, /"nota": "hola \{\{nombre\}\}"/);
  assert.match(formatted, /"\{\{clave\}\}": "\{\{texto\}\}"/);
  assert.match(formatted, /\n    \{\{a\}\},\n    \{\{b\}\}/);
  const values = { id: 42, nombre: "Lía", clave: "tipo", texto: false, a: true, b: { x: 12 } };
  for (const body of [source, formatted]) {
    const posted = prepareHttpRequest(request({ method: "POST", bodyFormat: "json", body }), values);
    assert.deepEqual(JSON.parse(posted.body), { id: 42, nota: "hola Lía", tipo: "false", arr: [true, { x: 12 }] });
  }
});

test("la espera máxima también aplica a la resolución del destino", async (t) => {
  t.mock.method(dns, "lookup", () => new Promise(() => {}));
  const keepAlive = setTimeout(() => {}, 400);
  try {
    const result = await executeHttpApi(request({ timeoutMs: 100 }), { allowedOrigins: [origin] });
    assert.equal(result.status, null);
    assert.match(result.error, /tiempo máximo/);
    assert.equal(result.request.url, `${origin}/reservas`);
  } finally {
    clearTimeout(keepAlive);
  }
});
