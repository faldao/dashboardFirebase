import assert from "node:assert/strict";
import test from "node:test";
import { createStudioHttpHandler } from "../api/studio-http.mjs";
import { createInitialMobileWorkspace } from "../lib/studio/mobile-default.mjs";
import { createMobileTestStore, prepareMobileTest, prepareMobileExecution } from "../lib/studio/mobile-tests.mjs";
import { prepareHttpRequest } from "../lib/studio/http-api.mjs";
import { simulateFlow } from "../lib/studio/flow-preview.mjs";

const owner = "operator", key = Buffer.alloc(32, 29), id = "02190433-baf6-4cc5-98b4-8b92750741a4";
const sessionId = `studio_${id}_455c03a1-b646-4765-becf-6bc6ecef6df1`;
function fixture(start = 1_795_000_000_000) {
  const records = new Map();
  const collection = { doc: (id) => ({
    create: async (value) => { if (records.has(id)) throw Object.assign(new Error(), { code: 6 }); records.set(id, structuredClone(value)); },
    get: async () => ({ exists: records.has(id), data: () => records.get(id) }),
  }) };
  let time = start;
  const store = createMobileTestStore(collection, key, { now: () => time, createDefault: createInitialMobileWorkspace });
  return { records, collection, store, now: () => time, advance: (ms) => { time += ms; } };
}
function call(handler, body, token = "operator") {
  return handler({ method: "POST", body, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } }, {
    setHeader() {}, status(code) { this.code = code; return this; }, json(body) { return { code: this.code, body }; },
  });
}

test("la copia móvil sólo incluye definiciones alcanzables, sin historiales ni valores iniciales", () => {
  const input = createInitialMobileWorkspace();
  input.flows[0].versions = [{ snapshot: { secret: "NO_COMPARTIR" } }];
  input.flows[0].simulation = { phone: "NO_COMPARTIR" };
  input.flows[0].variables = [{ id: "v1", name: "name", type: "text", scope: "session", defaultValue: "NO_COMPARTIR" }];
  input.flows.push({ id: "unrelated", name: "UNRELATED", steps: [] });
  const prepared = prepareMobileTest(input);
  assert.equal(prepared.flows.length, input.flows.length - 1);
  assert.ok(prepared.flows.some(flow => flow.exampleKey === 'guest-contact-verification-v1'));
  assert.doesNotMatch(JSON.stringify(prepared), /NO_COMPARTIR|UNRELATED/);
  const flow = prepared.flows.find((flow) => flow.id === prepared.flowId);
  const result = simulateFlow({ flow, flows: prepared.flows, genericApis: prepared.genericApis, sessionId });
  assert.equal(result.status, "awaiting_input");
  assert.equal(result.variables.session_id, sessionId);
});

test("pruebas cifradas e inmutables, sólo para su operador; caducan a los30d", async () => {
  const { store, records, advance } = fixture(), input = createInitialMobileWorkspace();
  const first = await store.create(input, owner), second = await store.create(input, owner);
  assert.notEqual(first.id, second.id);
  assert.doesNotMatch(JSON.stringify([...records.values()]), /Prueba inicial|guestAssistance|HANDLER0/);
  assert.equal((await store.load(first.id, owner)).flowId, input.flowId);
  await assert.rejects(store.load(first.id, "other"), { status: 404 });
  const saved = records.get(first.id); saved.expiresAt++;
  await assert.rejects(store.load(first.id, owner), { status: 409 });
  advance(31 * 86400000);
  await assert.rejects(store.load(second.id, owner), { status: 410 });
});

test('una nueva versión inicial incluye el flujo de contacto sin modificar enlaces privados anteriores', async () => {
  const app = fixture();
  const previous = createMobileTestStore(app.collection, key, { now: app.now, defaultVersion: 'previous-release', createDefault: () => {
    const input = createInitialMobileWorkspace();
    input.flows.find(flow => flow.id === input.flowId).name = 'Prueba anterior conservada';
    return input;
  } });
  const old = await previous.default(owner), current = await app.store.default(owner);
  assert.notEqual(old.id, current.id);
  assert.equal((await previous.load(old.id, owner)).name, 'Prueba anterior conservada');
  assert.ok(current.flows.some(flow => flow.exampleKey === 'guest-contact-verification-v1'));
  assert.equal((await app.store.default(owner)).id, current.id);
  assert.equal(app.records.size, 2);
});

test("la prueba inicial es estable para cada operador sin reemplazar borradores", async () => {
  const { store, records } = fixture();
  const [first, concurrent] = await Promise.all([store.default(owner), store.default(owner)]);
  assert.equal(first.id, concurrent.id);
  assert.equal(first.name, "Osvaldobot · Prueba inicial");
  assert.equal(records.size, 1);
  const other = await store.default("different"); assert.notEqual(other.id, first.id);
});

test("la prueba inicial sigue disponible después de30d dentro de un mes de31 días", async () => {
  const { store, advance } = fixture(Date.parse("2027-01-01T12:00:00Z"));
  const first = await store.default(owner);
  advance(30 * 86400000);
  const replacement = await store.default(owner);
  assert.notEqual(replacement.id, first.id);
  assert.ok(replacement.expiresAt > Date.parse("2027-01-31T12:00:00Z"));
  await assert.rejects(store.load(first.id, owner), { status: 410 });
});

test("el proxy móvil fuerza simulation y conserva literales y session_id sin ejecutar otras APIs", () => {
  const snapshot = { ...prepareMobileTest(createInitialMobileWorkspace()), id };
  const config = snapshot.flows.find((flow) => flow.id === snapshot.flowId).apis[0].request;
  const variables = { session_id: sessionId, user_message: 'Hola {{token}} "Mariela"' };
  const prepared = prepareMobileExecution(snapshot, config, variables);
  const request = prepareHttpRequest(prepared.config, prepared.variables);
  const body = JSON.parse(request.body);
  assert.equal(body.user_message, variables.user_message);
  assert.equal(body.session_id, sessionId);
  assert.equal(body.simulation, true);
  assert.throws(() => prepareMobileExecution(snapshot, { ...config, url: "https://evil.example" }, variables), { status: 400 });
  assert.throws(() => prepareMobileExecution(snapshot, config, { ...variables, session_id: "real-session" }), { status: 400 });
  const unsupported = { ...config, url: "https://viproomertest5.vercel.app/api/changeReservation" };
  snapshot.genericApis.push({ request: unsupported });
  assert.throws(() => prepareMobileExecution(snapshot, unsupported, variables), /modo de prueba seguro/u);
});

test("secretos literales no se comparten; credenciales quedan como referencias", () => {
  const input = createInitialMobileWorkspace();
  input.flows[0].apis[0].request.password = "fixture_secret";
  assert.throws(() => prepareMobileTest(input), /credenciales/u);
  delete input.flows[0].apis[0].request.password;
  const config = input.flows[0].apis[0].request;
  config.body = JSON.stringify({ ...JSON.parse(config.body), password: "fixture_secret" });
  assert.throws(() => prepareMobileTest(input), /credenciales/u);
});

test("acciones móviles conservan autorización de operador y ejecutan sólo la copia privada en modo prueba", async () => {
  const { store } = fixture();
  let calls = 0;
  const handler = createStudioHttpHandler({ services: async () => ({
    uids: new Set([owner]), auth: { verifyIdToken: async (token) => ({ uid: token, firebase: { sign_in_provider: "password" } }) },
    mobileTests: store, credentials: { get: () => { throw new Error("No credential expected"); } }, allowedOrigins: new Set(["https://viproomertest5.vercel.app"]),
  }), execute: async (config, options) => {
    calls++; const body = JSON.parse(prepareHttpRequest(config, options.variables).body);
    assert.equal(body.simulation, true);
    return { status: 200, body: { session_id: body.session_id }, durationMs: 2, ok: true };
  } });
  assert.equal((await call(handler, { action: "mobile_load", id: "default" }, "intruder")).code, 403);
  const loaded = await call(handler, { action: "mobile_load", id: "default" });
  assert.equal(loaded.code, 200);
  const snapshot = loaded.body.snapshot, config = snapshot.flows.find((flow) => flow.id === snapshot.flowId).apis[0].request;
  const sid = `studio_${snapshot.id}_455c03a1-b646-4765-becf-6bc6ecef6df1`;
  const result = await call(handler, { action: "mobile_execute", id: snapshot.id, config, variables: { session_id: sid, user_message: "Hola, soy Mariela" } });
  assert.equal(result.code, 200);
  assert.equal(result.body.result.body.session_id, sid);
  assert.equal(calls, 1);
});
