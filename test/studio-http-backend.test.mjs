import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import test from "node:test";
import { createStudioHttpHandler } from "../api/studio-http.mjs";
import { createCredentialStore, readCredentialEncryptionKey } from "../lib/studio/http-api-secrets.mjs";
import { createHttpApiConfig } from "../lib/studio/http-api.mjs";

const origin = "https://reservas.example.com";
const allowedOrigins = new Set([origin]);
const key = readCredentialEncryptionKey(Buffer.alloc(32, 37).toString("base64"));

function fixture(origins = allowedOrigins) {
  const records = new Map();
  const credentials = createCredentialStore({
    orderBy: () => ({
      get: async () => ({ docs: [...records].map(([id, data]) => ({ id, data: () => data })) }),
    }),
    doc: (id) => ({
      create: async (data) => records.set(id, data),
      update: async (data) => records.set(id, { ...records.get(id), ...data }),
      get: async () => ({ exists: records.has(id), data: () => records.get(id) }),
    }),
  }, key, origins);
  return { credentials, records };
}

function call(handler, body, token = "operator") {
  const req = { method: "POST", body, headers: { "content-type": "application/json" } };
  if (token) req.headers.authorization = `Bearer ${token}`;
  const res = {
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(data) { return { status: this.statusCode, data }; },
  };
  return handler(req, res);
}

test("guarda los tres tipos de credenciales cifradas y solo lista referencias", async () => {
  const { credentials, records } = fixture();
  const examples = [
    { type: "bearer", token: "secret_BEARER" },
    { type: "apiKey", location: "query", keyName: "key", value: "secret_API" },
    { type: "basic", username: "secret_USER", password: "secret_PASSWORD" },
  ];
  for (const secret of examples) {
    const ref = await credentials.create({ name: "Prueba", origin, ...secret });
    assert.deepEqual(ref, { id: ref.id, name: "Prueba", type: secret.type, origin });
    assert.deepEqual(await credentials.get(ref.id, secret.type), { ...ref, ...secret });
    assert.doesNotMatch(JSON.stringify(records.get(ref.id)), /secret_/);
  }
  assert.equal((await credentials.list()).length, 3);
  assert.doesNotMatch(JSON.stringify(await credentials.list()), /secret_|ciphertext/);
});

test("una credencial alterada o de otro origen no se puede recuperar", async () => {
  const { credentials, records } = fixture();
  const input = { name: "Prueba", origin, type: "bearer", token: "secret_BEARER" };
  await assert.rejects(credentials.create({ ...input, origin: "https://otra.example.com" }), { status: 400 });
  const ref = await credentials.create(input);
  await assert.rejects(credentials.get(ref.id, "basic"), { status: 400 });
  records.get(ref.id).name = "Alterado";
  await assert.rejects(credentials.get(ref.id, "bearer"), { status: 409 });
});

test("provisiona una referencia de servicio cifrada, idempotente y con rotación sin pisar credenciales de operador", async () => {
  const { credentials, records } = fixture();
  const id = "ca5e57db-2e79-4cfb-a51b-d6ca17e96363";
  const input = { name: "Servicio", type: "bearer", origin, token: "service_secret_one" };
  await credentials.ensureManaged(id, "reservations", input);
  const first = JSON.stringify(records.get(id));
  await credentials.ensureManaged(id, "reservations", input);
  assert.equal(JSON.stringify(records.get(id)), first);
  await credentials.ensureManaged(id, "reservations", { ...input, token: "service_secret_two" });
  assert.equal((await credentials.get(id, "bearer")).token, "service_secret_two");
  assert.doesNotMatch(JSON.stringify(records.get(id)), /service_secret/);
  assert.doesNotMatch(JSON.stringify(await credentials.list()), /service_secret|box|managedBy/);
  await assert.rejects(credentials.ensureManaged(id, "different", input), { status: 409 });
  const own = await credentials.create(input);
  await assert.rejects(credentials.ensureManaged(own.id, "reservations", input), { status: 409 });
});

test("aprovisiona el servicio únicamente después de verificar al operador", async () => {
  let provisions = 0;
  const { credentials } = fixture();
  const handler = createStudioHttpHandler({ services: async () => ({
    auth: { verifyIdToken: async (token) => ({ uid: token, firebase: { sign_in_provider: "password" } }) },
    uids: new Set(["operator"]), credentials, allowedOrigins,
    ensureManagedCredential: async () => { provisions++; },
  }) });
  assert.equal((await call(handler, { action: "list" }, "other")).status, 403);
  assert.equal(provisions, 0);
  assert.equal((await call(handler, { action: "list" })).status, 200);
  assert.equal(provisions, 1);
});

test("la ruta verifica un operador no anónimo y usa credenciales solo por referencia", async () => {
  const { credentials, records } = fixture();
  let executions = 0;
  const handler = createStudioHttpHandler({
    services: async () => ({
      auth: { verifyIdToken: async (token, checkRevoked) => {
        assert.equal(checkRevoked, true);
        return { uid: token === "stranger" ? "other" : "operator", firebase: { sign_in_provider: token === "anon" ? "anonymous" : "password" } };
      } },
      uids: new Set(["operator"]),
      credentials,
      allowedOrigins,
    }),
    execute: async (_config, options) => {
      executions++;
      assert.equal(options.credential.origin, origin);
      assert.equal(options.credential.token, "stored_fake_secret");
      assert.equal(options.variables.check, "fixture");
      return { ok: true, status: 200, durationMs: 10, body: { value: 42 }, error: null };
    },
  });
  const input = { action: "create", credential: { name: "Prueba", origin, type: "bearer", token: "stored_fake_secret" } };
  assert.equal((await call(handler, input, null)).status, 401);
  assert.equal((await call(handler, input, "anon")).status, 403);
  assert.equal((await call(handler, input, "stranger")).status, 403);
  assert.equal(records.size, 0);
  const created = await call(handler, input);
  assert.equal(created.status, 201);
  const listed = await call(handler, { action: "list" });
  assert.deepEqual(listed.data.credentials, [created.data.credential]);

  const result = await call(handler, {
    action: "test",
    config: { authType: "bearer", credentialId: created.data.credential.id, token: "untrusted" },
    variables: { check: "fixture" },
  });
  assert.equal(executions, 1);
  assert.equal(result.data.result.body.value, 42);
  assert.doesNotMatch(JSON.stringify({ created, listed, result }), /stored_fake_secret/);
});

test("la función real rechaza anónimos y da un error seguro cuando falta configurar el servidor", async () => {
  const names = ["STUDIO_HTTP_OPERATOR_UIDS", "STUDIO_HTTP_ALLOWED_ORIGINS", "FIREBASE_SERVICE_ACCOUNT_JSON", "STUDIO_HTTP_CREDENTIAL_KEY_B64"];
  const before = names.map((name) => [name, process.env[name]]);
  for (const name of names) delete process.env[name];
  try {
    const handler = createStudioHttpHandler();
    assert.equal((await call(handler, { action: "list" }, null)).status, 401);
    const result = await call(handler, { action: "list" });
    assert.equal(result.status, 503);
    assert.match(result.data.error, /configuración/);
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("la ruta integra configuración, variables y redacción con el ejecutor HTTP", async (context) => {
  const target = "https://93.184.216.34";
  const origins = new Set([target]);
  const { credentials } = fixture(origins);
  const ref = await credentials.create({ name: "API", origin: target, type: "apiKey", location: "header", keyName: "X-Api-Key", value: "fixture_secret" });
  const extra = await credentials.create({ name: "Extra", origin: target, type: "apiKey", location: "header", keyName: "X-Extra", value: "fixture_extra" });
  let requests = 0;
  context.mock.method(https, "request", (url, options, callback) => {
    requests++;
    assert.equal(url.href, `${target}/reserva?a=A%26B`);
    assert.equal(options.headers["x-api-key"], "fixture_secret");
    assert.equal(options.headers["x-extra"], "fixture_extra");
    const request = new EventEmitter();
    request.end = () => queueMicrotask(() => {
      const response = new EventEmitter();
      response.statusCode = 200;
      response.headers = { "content-type": "application/json" };
      callback(response);
      response.emit("data", Buffer.from(JSON.stringify({ name: "Mariela", reflected: options.headers["x-api-key"] })));
      response.emit("end");
    });
    return request;
  });

  const handler = createStudioHttpHandler({ services: async () => ({
    auth: { verifyIdToken: async () => ({ uid: "operator", firebase: { sign_in_provider: "password" } }) },
    uids: new Set(["operator"]),
    credentials,
    allowedOrigins: origins,
    internalOrigin: target,
  }) });
  const config = {
    ...createHttpApiConfig(),
    url: "/reserva",
    query: [{ key: "a", value: "{{apellido}}" }],
    headers: [{ key: "X-Extra", value: "", sensitive: true, credentialId: extra.id }],
    authType: "apiKey",
    credentialId: ref.id,
  };
  const { status, data } = await call(handler, { action: "test", config, variables: { apellido: "A&B" } });
  assert.equal(requests, 1);
  assert.equal(status, 200);
  assert.equal(data.result.status, 200);
  assert.deepEqual(data.result.body, { name: "Mariela", reflected: "[credencial oculta]" });
  assert.doesNotMatch(JSON.stringify(data), /fixture_secret|fixture_extra/);
});
