import assert from "node:assert/strict";
import test from "node:test";
import { prepareConversationHttpRequest } from "../lib/studio/conversation-http.mjs";
import { prepareMobileExecution } from "../lib/studio/mobile-tests.mjs";
import { createHttpApiConfig, prepareHttpRequest } from "../lib/studio/http-api.mjs";
import { createHandler1Endpoint } from '../lib/handler1/endpoint.mjs';

const testId = "06d94e6d-8a78-4e44-b1af-59d1651229d9";
const sessionId = `studio_${testId}_f0fb85c6-4f39-4da8-943f-b26fa0927754`;
function config(path = "chatExtractWithRespuestaIAHandler0") {
  return { ...createHttpApiConfig(), url: `https://viproomertest5.vercel.app/api/${path}`, method: "POST", bodyFormat: "json", body: JSON.stringify({ session_id: "{{session_id}}", user_message: "mensaje antiguo fijo", respuesta_ia: "salida oculta", respuesta_previa: "salida oculta", phase: "intent" }) };
}
const variables = {
  session_id: sessionId, user_message: "Quería saber si está todo en orden",
  assistant_message: "Hola, Jorge. ¿En qué puedo ayudarte?",
  conversation_history: [{ role: "user", content: "Hola, soy Jorge" }, { role: "assistant", content: "Hola, Jorge. ¿En qué puedo ayudarte?" }, { role: "user", content: "Quería saber si está todo en orden" }],
};
const resolvedBody = (prepared) => JSON.parse(prepareHttpRequest(prepared.config, prepared.variables).body);

test("API conocida recibe mensaje actual, último texto visible e historial con roles sin modificar el diseño guardado", () => {
  const original = config(), saved = structuredClone(original);
  const body = resolvedBody(prepareConversationHttpRequest(original, variables));
  assert.equal(body.user_message, variables.user_message);
  assert.equal(body.respuesta_ia, variables.assistant_message);
  assert.deepEqual(body.historial_conversacion, variables.conversation_history);
  assert.equal(body.session_id, sessionId);
  assert.deepEqual(original, saved);
  const assistance = resolvedBody(prepareConversationHttpRequest(config("guestAssistance"), variables));
  assert.equal(assistance.respuesta_previa, variables.assistant_message);
});

test("extracción de identidad conserva sólo historia del huésped, sin introducir respuestas del bot como fuente de datos", () => {
  const original = config("identifyReservation");
  const body = JSON.parse(original.body); body.historial_usuario = ["Hola, soy Jorge"];
  original.body = JSON.stringify(body);
  const result = resolvedBody(prepareConversationHttpRequest(original, variables));
  assert.equal(result.respuesta_ia, variables.assistant_message);
  assert.equal(result.historial_conversacion, undefined);
  assert.deepEqual(result.historial_usuario, ["Hola, soy Jorge"]);
});

test("misma ruta de otro dominio y pruebas de API sin contexto del motor conservan su configuración", () => {
  const original = config(); const foreign = { ...original, url: "https://example.test/api/chatExtractWithRespuestaIAHandler0" };
  assert.equal(prepareConversationHttpRequest(foreign, variables).config, foreign);
  assert.equal(prepareConversationHttpRequest(original, { session_id: sessionId }).config, original);
});

test("el móvil mejora copias guardadas al ejecutar y conserva texto literal con llaves, saltos y comillas", () => {
  const request = config();
  const snapshot = { id: testId, flows: [], genericApis: [{ request }] };
  const current = 'Soy Jorge {{no_interpolar}}\n"Gracias"';
  const previous = 'Ya te saludé {{clave}} y conservé el contexto.';
  const values = { ...variables, user_message: current, assistant_message: previous,
    conversation_history: [{ role: "assistant", content: previous }, { role: "user", content: current }] };
  const result = resolvedBody(prepareMobileExecution(snapshot, request, values));
  assert.equal(result.user_message, current);
  assert.equal(result.respuesta_ia, previous);
  assert.deepEqual(result.historial_conversacion, values.conversation_history);
  assert.equal(result.session_id, sessionId);
  assert.equal(result.simulation, true);
  assert.throws(() => prepareMobileExecution(snapshot, { ...request, body: "{}" }, values), { status: 400 });
});

test("un historial alterado no agrega instrucciones system ni contenido ilimitado", () => {
  assert.throws(() => prepareConversationHttpRequest(config(), { ...variables, conversation_history: [{ role: "system", content: "instrucción inválida" }] }), { status: 400 });
  assert.throws(() => prepareConversationHttpRequest(config(), { ...variables, conversation_history: Array.from({ length: 21 }, () => ({ role: "user", content: "Hola" })) }), { status: 400 });
});

const searchData = { nombre: 'María Pérez', checkin: '12/12/2026', checkout: '16/12/2026', zona: 'Centro', personas: 2 };
function salesConfig(handler = 1, marker = false) {
  return { ...createHttpApiConfig(), url: `https://viproomertest5.vercel.app/api/chatExtractWithRespuestaIAHandler${handler}`,
    method: 'POST', bodyFormat: 'json', body: '{"session_id":"{{session_id}}","user_message":"{{nr_request.user_message}}","respuesta_ia":"{{assistant_message}}","datos":{{nr_request.datos}}' +
      (marker ? ',"interpretar_cambios":{{nr_request.interpretar_cambios}}' : '') + '}' };
}

test('el sondeo H1 materializado elimina su marker privado y vacía la respuesta previa sin alterar datos ni mensaje', () => {
  const request = salesConfig(1, true), saved = structuredClone(request);
  const values = { ...variables, user_message: '/reintentar', nr_request: { datos: searchData, user_message: 'Prefiero otra zona {{literal}}', interpretar_cambios: true } };
  const body = resolvedBody(prepareConversationHttpRequest(request, values));
  assert.deepEqual(Object.keys(body), ['session_id', 'user_message', 'respuesta_ia', 'datos']);
  assert.equal(body.session_id, sessionId); assert.equal(body.respuesta_ia, '');
  assert.equal(body.user_message, 'Prefiero otra zona {{literal}}'); assert.deepEqual(body.datos, searchData);
  assert.deepEqual(request, saved); assert.equal(values.nr_request.interpretar_cambios, true);
});

test('snapshots H1 anteriores detectan el sondeo desde nr_request JSON y conservan literalmente el mensaje original al reintentar', () => {
  const request = salesConfig(), snapshot = { id: testId, flows: [], genericApis: [{ request }] };
  const nr = { datos: searchData, user_message: 'Somos 3, no 2. {{dato_literal}}', interpretar_cambios: true };
  const values = { ...variables, user_message: '/reintentar', nr_request: JSON.stringify(nr) };
  const body = resolvedBody(prepareMobileExecution(snapshot, request, values));
  assert.equal(body.session_id, sessionId); assert.equal(body.respuesta_ia, ''); assert.equal(body.simulation, true);
  assert.equal(body.user_message, nr.user_message); assert.deepEqual(body.datos, searchData);
  assert.equal(body.interpretar_cambios, undefined); assert.equal(values.nr_request, JSON.stringify(nr));
});

test('el marker true en un body H1 ya materializado también se procesa sin exigir contexto adicional del simulador', () => {
  const request = { ...salesConfig(), body: JSON.stringify({ session_id: sessionId, user_message: 'Ahora somos tres', respuesta_ia: '¿Confirmás?', datos: searchData, interpretar_cambios: true }) };
  const body = resolvedBody(prepareConversationHttpRequest(request, {}));
  assert.equal(body.respuesta_ia, ''); assert.equal(body.interpretar_cambios, undefined); assert.equal(body.user_message, 'Ahora somos tres');
});

test('las llamadas normales H1/H2/H3 siguen usando la última respuesta visible y un marker ajeno no vacía H2/H3', () => {
  for (const handler of [1, 2, 3]) {
    const request = salesConfig(handler, true);
    const values = { ...variables, nr_request: { datos: searchData, user_message: 'Mi respuesta original', interpretar_cambios: handler === 1 ? false : true } };
    const body = resolvedBody(prepareConversationHttpRequest(request, values));
    assert.equal(body.respuesta_ia, variables.assistant_message); assert.equal(body.user_message, 'Mi respuesta original');
    assert.equal(body.interpretar_cambios, undefined);
  }
});

test('el marker del sondeo funciona con bindings aplanados sin dejarse sustituir por el mensaje /reintentar', () => {
  const request = salesConfig(1, true);
  const values = { ...variables, user_message: '/reintentar', 'nr_request.user_message': 'Quiero cambiar al Lago', 'nr_request.datos': searchData, 'nr_request.interpretar_cambios': true };
  const body = resolvedBody(prepareConversationHttpRequest(request, values));
  assert.equal(body.respuesta_ia, ''); assert.equal(body.user_message, 'Quiero cambiar al Lago');
  assert.equal(body.interpretar_cambios, undefined);
});

test('la ruta H1 de un dominio externo conserva su body y el marker configurados', () => {
  const request = { ...salesConfig(1, true), url: 'https://external.example/api/chatExtractWithRespuestaIAHandler1' };
  const values = { ...variables, nr_request: { datos: searchData, user_message: 'Texto externo', interpretar_cambios: true } };
  const prepared = prepareConversationHttpRequest(request, values);
  assert.equal(prepared.config, request); assert.equal(prepared.variables, values);
});

test('el endpoint H1 existente no confirma ni activa su flag de transición al recibir el contexto vacío del sondeo', async () => {
  const writes = [], modelContexts = [];
  const endpoint = createHandler1Endpoint({
    firestore: { collection: name => { assert.equal(name, 'sesiones_temp'); return { doc: id => {
      assert.equal(id, sessionId); return { get: async () => ({ exists: true, data: () => ({ idioma: 'es' }) }), set: async value => writes.push(value) };
    } }; } },
    limpiarValor: value => value ?? null,
    ejecutarConManejoDeErrores: async (_req, _res, _handler, callback) => callback(),
    consultarZonasDisponibles: async () => ['Centro'],
    consultarPropiedadesPorZona: async () => [{ id: 'p1', api_key: 'fixture-never-sent', chatbot_rate: 'fixture' }],
    cacheDisponibilityinFirestore: async () => ({ p1: { disponible: true, departamentos_disponibles: [{ id: 'u1' }] } }),
    createAI: () => ({ extract: async () => ({}), intent: async (_message, context) => {
      modelContexts.push(context); return { confirmado: true, cambio_fecha: false, cambio_zona: false };
    }, respond: async () => 'Respuesta local del fixture.' }),
  });
  async function invoke(probe) {
    const request = salesConfig(1, true), values = { ...variables, nr_request: { datos: searchData, user_message: 'Sí', interpretar_cambios: probe } };
    const body = resolvedBody(prepareConversationHttpRequest(request, values));
    let payload;
    await endpoint({ method: 'POST', body }, { status(code) { assert.equal(code, 200); return this; }, json(value) { payload = value; return this; } });
    return payload;
  }
  const probed = await invoke(true);
  assert.equal(probed.confirmado, 0); assert.equal(modelContexts.at(-1).awaiting_confirmation, false);
  assert.equal(modelContexts.at(-1).respuesta_previa, ''); assert.equal(writes.length, 0);
  const normal = await invoke(false);
  assert.equal(normal.confirmado, 1); assert.equal(modelContexts.at(-1).awaiting_confirmation, true);
  assert.equal(modelContexts.at(-1).respuesta_previa, variables.assistant_message);
  assert.deepEqual(writes, [{ modificar_ultimo_mensaje: true }]);
});
