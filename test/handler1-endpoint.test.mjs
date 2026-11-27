import assert from "node:assert/strict";
import test from "node:test";
import { createHandler1AI } from "../lib/handler1/runtime.mjs";
import { createHandler1Endpoint } from "../lib/handler1/endpoint.mjs";
import * as contract from "../lib/handler1/contract.mjs";

const allData = { nombre: "Ana Pérez", checkin: "25/12/2026", checkout: "30/12/2026", zona: "Centro", personas: 2 };
const property = { id: "fixture-property", api_key: "fixture-key", chatbot_rate: "fixture-rate" };
const block = contenido => ({ activo: true, contenido });
function fixture() {
  const prompts = Object.fromEntries(Object.entries(contract.HANDLER1_PROMPT_IDS).map(([phase, id]) => [id, {
    rol_principal: block(`PROMPT_${phase}`), temperature: 0,
    reglas_particulares: { activo: true, parametros: phase === "respond" ? contract.HANDLER1_STATES.map(nombre => ({ nombre, activo: true, regla: `REGLA_${nombre}` })) : [] },
  }]));
  const state = { extraction: {}, intention: { confirmado: false, cambio_fecha: false, cambio_zona: false }, available: true, cacheError: false, cacheResultError: false, zonesError: false, propertyError: false,
    requests: [], promptReads: [], writes: [], cacheCalls: [], queriedZones: [], prompts };
  const firestore = { collection(name) { return { doc(id) { return {
    async get() {
      if (name === "sesiones_temp") return { exists: true, data: () => ({ idioma: "es" }) };
      assert.equal(name, "configuracion_prompts_IA");
      state.promptReads.push(id);
      return { exists: Object.hasOwn(prompts, id), data: () => structuredClone(prompts[id]) };
    },
    async set(value, options) { assert.equal(name, "sesiones_temp"); state.writes.push({ id, value, options }); },
  }; } }; } };
  const endpoint = createHandler1Endpoint({ firestore,
    limpiarValor: value => typeof value === "string" ? value.trim() || null : value ?? null,
    ejecutarConManejoDeErrores: async (_req, res, name, execute) => {
      assert.equal(name, "HANDLER1");
      try { await execute(); } catch { res.status(500).json({ error: "Error controlado de prueba" }); }
    },
    consultarZonasDisponibles: async () => { if (state.zonesError) throw new Error("fixture zones error"); return ["Centro", "Bustillo"]; },
    consultarPropiedadesPorZona: async zone => { state.queriedZones.push(zone); if (state.propertyError) throw new Error("fixture property error"); return [property]; },
    cacheDisponibilityinFirestore: async (...args) => { state.cacheCalls.push(args.slice(1)); if (state.cacheError) throw new Error("fixture availability error"); return { [property.id]: { disponible: state.available, error: state.cacheResultError, departamentos_disponibles: state.available ? [{ id: "fixture-unit" }] : [] } }; },
    modelOptions: { model: "fixture-model" },
    createAI: options => createHandler1AI({ ...options, apiKey: "fixture-key", async fetchImpl(_url, request) {
      const body = JSON.parse(request.body);
      const system = body.messages[0].content;
      const phase = ["extract", "intent", "respond"].find(item => system.includes(`PROMPT_${item}`));
      assert.ok(phase);
      const context = JSON.parse(body.messages.find(item => item.role === "user").content).contexto;
      state.requests.push({ phase, body, context });
      const output = phase === "extract" ? JSON.stringify(state.extraction) : phase === "intent" ? JSON.stringify(state.intention) : `Respuesta ${context.estado} ${system.includes("EDICION_NUEVA") ? "editada" : "original"}`;
      return { ok: true, json: async () => ({ choices: [{ message: { content: output } }] }) };
    } }),
  });
  state.run = async (body = {}) => {
    const res = { code: null, payload: null, status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await endpoint({ method: "POST", body: { session_id: "fixture-session", user_message: "mensaje actual", ...body } }, res);
    return res;
  };
  return state;
}

test("endpoint usa los prompts guardados en cada request y conserva el contrato HTTP", async () => {
  const state = fixture();
  const first = await state.run();
  assert.equal(first.code, 200);
  assert.equal(first.payload.respuesta, "Respuesta collecting_search original");
  state.prompts.HANDLER1_CONVERSACIONAL.rol_principal.contenido += " EDICION_NUEVA";
  const second = await state.run();
  assert.equal(second.payload.respuesta_ia, "Respuesta collecting_search editada");
  assert.deepEqual(Object.keys(second.payload).sort(), ["completo", "confirmado", "datos", "propiedades", "respuesta", "respuesta_ia", "zonasDisponibles"]);
  assert.equal(second.payload.completo, 0);
  assert.equal(second.payload.confirmado, 0);
  assert.deepEqual(state.promptReads, ["HANDLER1_EXTRACTOR", "HANDLER1_CONVERSACIONAL", "HANDLER1_EXTRACTOR", "HANDLER1_CONVERSACIONAL"]);
  for (const request of state.requests) {
    assert.deepEqual(request.body.messages.at(-1), { role: "user", content: "mensaje actual" });
    assert.equal(request.body.messages.filter(item => item.content.includes("mensaje actual")).length, 1);
    assert.doesNotMatch(request.body.messages[0].content, /mensaje actual/);
  }
});

test("una confirmación sobre datos completos avanza y activa el flag después de responder", async () => {
  const state = fixture();
  state.intention.confirmado = true;
  const res = await state.run({ datos: allData, user_message: "sí", respuesta_ia: "¿Confirmás estos datos para mostrar las propiedades?" });
  assert.equal(res.code, 200);
  assert.equal(res.payload.confirmado, 1);
  assert.equal(res.payload.completo, 1);
  assert.equal(res.payload.respuesta, res.payload.respuesta_ia);
  assert.equal(res.payload.propiedades.length, 1);
  assert.equal(state.requests.at(-1).context.estado, "confirmed");
  assert.deepEqual(state.writes, [{ id: "fixture-session", value: { modificar_ultimo_mensaje: true }, options: { merge: true } }]);
});

test('fechas invertidas, iguales o imposibles piden corrección sin consultar cupo ni afirmar falta de disponibilidad', async () => {
  for (const [checkin, checkout] of [['14/12/2026', '12/12/2026'], ['12/12/2026', '12/12/2026'], ['31/02/2026', '12/12/2026']]) {
    const state = fixture();
    state.intention.confirmado = true;
    const res = await state.run({ datos: { ...allData, checkin, checkout }, respuesta_ia: '¿Confirmás?' });
    assert.equal(res.code, 200);
    assert.equal(res.payload.completo, 0);
    assert.equal(res.payload.confirmado, 0);
    assert.deepEqual(res.payload.propiedades, []);
    assert.match(res.payload.respuesta_ia, /salida.*posterior.*ingreso/u);
    assert.doesNotMatch(res.payload.respuesta_ia, /sin disponibilidad|no encontramos/iu);
    assert.equal(state.cacheCalls.length, 0);
    assert.deepEqual(state.writes, []);
    assert.deepEqual(state.requests.map(request => request.phase), ['extract']);
    assert.deepEqual(state.queriedZones, []);
    assert.equal(res.payload.datos.nombre, allData.nombre);
  }
});

test('corregir un rango inválido conserva nombre, zona y personas y exige confirmar los datos nuevos', async () => {
  const state = fixture();
  const invalid = await state.run({ datos: { ...allData, checkin: '14/12/2026', checkout: '12/12/2026' } });
  state.extraction = { checkin: '12/12/2026', checkout: '14/12/2026' };
  state.intention = { confirmado: true, cambio_fecha: true, cambio_zona: false };
  const corrected = await state.run({ datos: invalid.payload.datos, user_message: 'Corrijo las fechas.', respuesta_ia: invalid.payload.respuesta_ia });
  assert.equal(corrected.payload.completo, 1);
  assert.equal(corrected.payload.confirmado, 0);
  assert.deepEqual(corrected.payload.datos, { ...allData, ...state.extraction });
  assert.equal(state.cacheCalls.length, 1);
  assert.deepEqual(state.cacheCalls[0].slice(2), ['12/12/2026', '14/12/2026', 2]);
  assert.deepEqual(state.writes, []);
});

test("no confirma con datos recién completados ni con booleanos emitidos como strings", async () => {
  for (const mode of ["new-data", "string-boolean"]) {
    const state = fixture();
    state.intention.confirmado = mode === "new-data" ? true : "true";
    state.extraction = mode === "new-data" ? { nombre: allData.nombre } : {};
    const res = await state.run({ datos: { ...allData, ...(mode === "new-data" ? { nombre: null } : {}) }, respuesta_ia: "¿Confirmás?" });
    assert.equal(res.code, 200);
    assert.equal(res.payload.confirmado, 0);
    assert.equal(state.requests.at(-1).context.estado, "awaiting_confirmation");
    assert.deepEqual(state.writes, []);
  }
});

test("la corrección conserva fechas y zona nuevas y consulta disponibilidad con esos valores", async () => {
  const state = fixture();
  state.extraction = { checkin: "02/01/2027", checkout: "08/01/2027", zona: "Bustillo" };
  state.intention = { confirmado: true, cambio_fecha: true, cambio_zona: true };
  const res = await state.run({ datos: allData, respuesta_ia: "¿Confirmás?" });
  assert.equal(res.code, 200);
  assert.equal(res.payload.datos.checkin, "02/01/2027");
  assert.equal(res.payload.datos.checkout, "08/01/2027");
  assert.equal(res.payload.datos.zona, "Bustillo");
  assert.equal(res.payload.confirmado, 0);
  assert.deepEqual(state.queriedZones, ["Bustillo"]);
  assert.deepEqual(state.cacheCalls[0].slice(2), ["02/01/2027", "08/01/2027", 2]);
  assert.deepEqual(state.writes, []);
});

test("pedir cambiar fechas o zona sin reemplazo recalcula faltantes y no consulta con datos borrados", async () => {
  for (const change of ["cambio_fecha", "cambio_zona"]) {
    const state = fixture();
    state.intention[change] = true;
    const res = await state.run({ datos: allData, respuesta_ia: "¿Confirmás?" });
    assert.equal(res.code, 200);
    assert.equal(res.payload.completo, 0);
    assert.equal(res.payload.confirmado, 0);
    assert.equal(state.cacheCalls.length, 0);
    assert.equal(state.requests.at(-1).context.estado, "collecting_search");
    assert.equal(state.requests.at(-1).context.puede_chequear_disponibilidad, false);
    if (change === "cambio_fecha") { assert.equal(res.payload.datos.checkin, null); assert.equal(res.payload.datos.checkout, null); }
    else assert.equal(res.payload.datos.zona, null);
  }
});

test("disponibilidad agotada y fallos técnicos producen estados distintos sin confirmar", async () => {
  for (const mode of ["no-availability", "cache-error", "cache-result-error", "property-error", "zones-error"]) {
    const state = fixture();
    state.available = mode !== "no-availability";
    state.cacheError = mode === "cache-error";
    state.cacheResultError = mode === "cache-result-error";
    state.propertyError = mode === "property-error";
    state.zonesError = mode === "zones-error";
    state.intention.confirmado = true;
    const res = await state.run({ datos: allData, respuesta_ia: "¿Confirmás?" });
    assert.equal(res.code, 200);
    assert.equal(res.payload.confirmado, 0);
    assert.equal(state.requests.at(-1).context.estado, mode === "no-availability" ? "no_availability" : "technical_error");
    assert.deepEqual(state.writes, []);
  }
});

test("un prompt inexistente o eliminado impide responder y no activa el flag de avance", async () => {
  for (const mode of ["missing-extractor", "deleted-responder"]) {
    const state = fixture();
    if (mode === "missing-extractor") delete state.prompts.HANDLER1_EXTRACTOR;
    else state.prompts.HANDLER1_CONVERSACIONAL._studio = { deleted: true };
    state.intention.confirmado = true;
    const res = await state.run({ datos: allData, respuesta_ia: "¿Confirmás?" });
    assert.equal(res.code, 500);
    assert.deepEqual(state.writes, []);
  }
});
