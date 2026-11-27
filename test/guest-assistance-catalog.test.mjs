import assert from "node:assert/strict";
import test from "node:test";
import { ensureGuestAssistancePromptCatalog } from "../lib/studio/guest-assistance-catalog.mjs";
import { createStudioHttpHandler } from "../api/studio-http.mjs";

test("el catálogo crea prompts faltantes y preserva ediciones, borrados e historial aun con primeras llamadas concurrentes", async () => {
  const prior = { id: "EDITED", rol_principal: { contenido: "Texto del operador" }, _studio: { revision: 4, deleted: true }, _studioHistory: [{ version: 3 }] };
  const records = new Map([["EDITED", structuredClone(prior)]]);
  const database = { collection(name) {
    assert.equal(name, "configuracion_prompts_IA");
    return { doc(id) { return {
      async get() { return { exists: records.has(id) }; },
      async create(value) {
        if (records.has(id)) throw Object.assign(new Error("exists"), { code: 6 });
        records.set(id, structuredClone(value));
      },
    }; } };
  } };
  const templates = { EDITED: { descripcion: "Default" }, NEW: { descripcion: "Asistencia", tipo_prompt: "conversacional" } };
  await Promise.all([ensureGuestAssistancePromptCatalog(database, templates, { now: 100 }), ensureGuestAssistancePromptCatalog(database, templates, { now: 200 })]);
  assert.deepEqual(records.get("EDITED"), prior);
  assert.equal(records.size, 2);
  assert.equal(records.get("NEW")._studio.revision, 1);
  assert.equal(records.get("NEW").tipo_prompt, "conversacional");
});

test("el aprovisionamiento requiere operador verificado y nunca se ejecuta para un anónimo", async () => {
  const calls = [];
  const handler = createStudioHttpHandler({ services: async () => ({
    auth: { verifyIdToken: async (token) => ({ uid: "operator", firebase: { sign_in_provider: token === "anon" ? "anonymous" : "password" } }) },
    uids: new Set(["operator"]), credentials: {}, allowedOrigins: new Set(),
    ensureManagedCredential: async () => { calls.push("credential"); },
    ensureAssistancePrompts: async () => { calls.push("prompts"); return ["GUEST_ASSISTANCE_INTENT"]; },
  }) });
  const call = (token) => handler({ method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: { action: "setup" } }, {
    setHeader() {}, status(code) { this.code = code; return this; }, json(body) { return { code: this.code, body }; },
  });
  assert.equal((await call("anon")).code, 403);
  assert.deepEqual(calls, []);
  assert.deepEqual(await call("operator"), { code: 200, body: { ready: true, prompt_ids: ["GUEST_ASSISTANCE_INTENT"] } });
  assert.deepEqual(calls, ["credential", "prompts"]);
});
