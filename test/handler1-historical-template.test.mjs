import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHandler1AI, renderHandler1Prompt } from '../lib/handler1/runtime.mjs';
import { HANDLER1_PROMPT_IDS, HANDLER1_STATES } from '../lib/handler1/contract.mjs';
import { historicalHandler1Fallback } from '../lib/handler1/historical-template.mjs';
import { normalizePrompt, serializePrompt } from '../lib/studio/model.mjs';

// Frozen AST/template fixture recovered from the verified historical deployment.
// Source SHA256: afa86b76bacbde3fbeecf250ac5029170046126bb2ea11fcf70a4ab3121804ad
const historical = {"sha256":"afa86b76bacbde3fbeecf250ac5029170046126bb2ea11fcf70a4ab3121804ad","templates":{"promptExtractor":{"type":"TemplateLiteral","quasis":[{"type":"TemplateElement","tail":false,"value":{"cooked":"Extraé del  siguiente texto los siguientes campos:\n      - nombre: nombre completo de la persona que hace la reserva. NO pongas nombres de zonas o lugares aquí.\n      - checkin (DD/MM/YYYY): fecha de ingreso\n      - checkout (DD/MM/YYYY): fecha de salida\n      - zona: zona geográfica dentro de Bariloche donde desea alojarse.\n      - personas: número de personas que viajarán\n\n      MUY IMPORTANTE:\n      Hoy es "}},{"type":"TemplateElement","tail":false,"value":{"cooked":".\n      - Si el usuario menciona fechas sin indicar el año (por ejemplo: \"del 25 al 30 de junio\"), asumí que se refiere al próximo rango posible en el futuro.\n      - Si la fecha ya pasó en el año actual ("}},{"type":"TemplateElement","tail":false,"value":{"cooked":"), entonces asumí que se refiere al próximo año ("}},{"type":"TemplateElement","tail":false,"value":{"cooked":").\n      - Usá siempre el formato DD/MM/YYYY.\n\n        REGLA DE ZONA CRÍTICA:\n      - La zona que elijas DEBE SER UNO de los siguientes valores exactos: ["}},{"type":"TemplateElement","tail":true,"value":{"cooked":"].\n      - Si el usuario escribe una zona con errores de tipeo, mayúsculas/minúsculas incorrectas, o una variante (ej: \"el centro\"), tu trabajo es NORMALIZARLA y devolver el valor correcto de la lista. Por ejemplo, si escribe \"kilometro 10\", deberías devolver \"Avenida Bustillo\". Si escribe \"zento\", devuelve \"Centro\".\n      - Si la zona mencionada por el usuario no se parece a ninguna de la lista, deja el campo \"zona\" como null.\n\n      Devolvé SOLO un objeto JSON válido con esos campos.\n      Si no podés completar alguno de los campos, dejalo como null.\n      NO escribas texto adicional, ni explicaciones, ni rodees el JSON con texto. El output debe ser solo el JSON."}}],"expressions":[{"type":"Identifier","name":"fechaActual"},{"type":"Identifier","name":"anioActual"},{"type":"BinaryExpression","operator":"+","left":{"type":"Identifier","name":"anioActual"},"right":{"type":"Literal","value":1}},{"type":"CallExpression","optional":false,"callee":{"type":"MemberExpression","computed":false,"optional":false,"object":{"type":"Identifier","name":"zonasDisponibles"},"property":{"type":"Identifier","name":"join"}},"arguments":[{"type":"Literal","value":", "}]}]},"prompt":{"type":"TemplateLiteral","quasis":[{"type":"TemplateElement","tail":false,"value":{"cooked":"Analizá el siguiente mensaje del usuario y devolvé un objeto JSON valido con:\n  {\n    \"confirmado\": boolean,\n    \"cambio_fecha\": boolean,\n    \"cambio_zona\": boolean\n  }\n\n  Analiza la intención principal. Si el usuario confirma pero también pide un cambio, prioriza el cambio (poniendo a 'false' la confirmación).\n\n  Mensaje del usuario: \""}},{"type":"TemplateElement","tail":true,"value":{"cooked":"\""}}],"expressions":[{"type":"Identifier","name":"user_message"}]},"promptConversacional":{"type":"TemplateLiteral","quasis":[{"type":"TemplateElement","tail":false,"value":{"cooked":"Sos un asistente de reservas experto y servicial para alojamientos en Bariloche. Tu objetivo principal es guiar al usuario a través del proceso de reserva de manera clara y eficiente.\n\nPara esta interacción, tu misión se define en la sección 'TU MISIÓN HOY'.\n Debés cumplir esa misión utilizando toda la información de contexto proporcionada a continuación.\n\n---\n### CONTEXTO DE LA CONVERSACIÓN\n\n**1. Estado Actual de la Consulta:**\n(Estos son los datos que hemos recopilado hasta ahora)\n- Nombre: "}},{"type":"TemplateElement","tail":false,"value":{"cooked":"\n- Check-in: "}},{"type":"TemplateElement","tail":false,"value":{"cooked":"\n- Check-out: "}},{"type":"TemplateElement","tail":false,"value":{"cooked":"\n- Zona: "}},{"type":"TemplateElement","tail":false,"value":{"cooked":"\n- Personas: "}},{"type":"TemplateElement","tail":false,"value":{"cooked":"\n\n**2. Opciones Disponibles:**\n(Estas son las únicas zonas donde tenemos propiedades)\n- Zonas disponibles: "}},{"type":"TemplateElement","tail":false,"value":{"cooked":"\n\n**3. Reglas Generales:**\n- Idioma: Responde siempre en el idioma del usuario: "}},{"type":"TemplateElement","tail":false,"value":{"cooked":".\n- Fechas: Muestra siempre las fechas en formato DD/MM/YYYY.\n- Año por defecto: Hoy es "}},{"type":"TemplateElement","tail":false,"value":{"cooked":". Si una fecha no tiene año, asume el próximo posible en el futuro (si ya pasó en "}},{"type":"TemplateElement","tail":false,"value":{"cooked":", usa "}},{"type":"TemplateElement","tail":false,"value":{"cooked":").\n\n---\n### TU MISIÓN HOY (TAREA CRÍTICA)\n\n"}},{"type":"TemplateElement","tail":true,"value":{"cooked":"\n---\n\nAhora, basándote en tu misión y en todo el contexto anterior, generá tu respuesta.\n"}}],"expressions":[{"type":"LogicalExpression","operator":"??","left":{"type":"MemberExpression","computed":false,"optional":false,"object":{"type":"Identifier","name":"datos"},"property":{"type":"Identifier","name":"nombre"}},"right":{"type":"Literal","value":"aún no proporcionado"}},{"type":"LogicalExpression","operator":"??","left":{"type":"MemberExpression","computed":false,"optional":false,"object":{"type":"Identifier","name":"datos"},"property":{"type":"Identifier","name":"checkin"}},"right":{"type":"Literal","value":"aún no proporcionado"}},{"type":"LogicalExpression","operator":"??","left":{"type":"MemberExpression","computed":false,"optional":false,"object":{"type":"Identifier","name":"datos"},"property":{"type":"Identifier","name":"checkout"}},"right":{"type":"Literal","value":"aún no proporcionado"}},{"type":"LogicalExpression","operator":"??","left":{"type":"MemberExpression","computed":false,"optional":false,"object":{"type":"Identifier","name":"datos"},"property":{"type":"Identifier","name":"zona"}},"right":{"type":"Literal","value":"aún no proporcionada"}},{"type":"LogicalExpression","operator":"??","left":{"type":"MemberExpression","computed":false,"optional":false,"object":{"type":"Identifier","name":"datos"},"property":{"type":"Identifier","name":"personas"}},"right":{"type":"Literal","value":"aún no proporcionado"}},{"type":"LogicalExpression","operator":"||","left":{"type":"CallExpression","optional":false,"callee":{"type":"MemberExpression","computed":false,"optional":false,"object":{"type":"Identifier","name":"zonasDisponibles"},"property":{"type":"Identifier","name":"join"}},"arguments":[{"type":"Literal","value":", "}]},"right":{"type":"Literal","value":"(ninguna por el momento)"}},{"type":"Identifier","name":"idioma"},{"type":"Identifier","name":"fechaActual"},{"type":"Identifier","name":"anioActual"},{"type":"BinaryExpression","operator":"+","left":{"type":"Identifier","name":"anioActual"},"right":{"type":"Literal","value":1}},{"type":"CallExpression","optional":false,"callee":{"type":"MemberExpression","computed":false,"optional":false,"object":{"type":"Identifier","name":"instruccionEspecifica"},"property":{"type":"Identifier","name":"replace"}},"arguments":[{"type":"Literal","value":"TAREA CRÍTICA: "},{"type":"Literal","value":""}]}]}},"missions":[{"type":"Literal","value":"TAREA CRÍTICA: Ocurrió un problema técnico al consultar nuestras propiedades. Informá al usuario que no podemos continuar con la búsqueda en este momento y pedile que lo intente de nuevo más tarde. Es un error nuestro, no de su petición."},{"type":"TemplateLiteral","quasis":[{"type":"TemplateElement","tail":true,"value":{"cooked":"TAREA CRÍTICA: La consulta está incompleta. Revisá en el CONTEXTO DE LA CONVERSACIÓN el 'Estado actual de la consulta' de más abajo,\n  identificá los datos que faltan (check-in, check-out, zona, personas) y pedilos amablemente.\n  No pidas el nombre todavía. Mostrá los datos ya recopilados en una lista simple para que el usuario los vea. No numeres los ítems, ni seas reiterativo poniendo títulos."}}],"expressions":[]},{"type":"TemplateLiteral","quasis":[{"type":"TemplateElement","tail":true,"value":{"cooked":"TAREA CRÍTICA: Informá al usuario que no encontramos disponibilidad para la consulta actual.\n  Preguntale si desea buscar con otras fechas o en otra zona."}}],"expressions":[]},{"type":"TemplateLiteral","quasis":[{"type":"TemplateElement","tail":true,"value":{"cooked":"TAREA CRÍTICA: Ya tengo las fechas, la zona y el número de personas, y hay disponibilidad.\n  Pedile ahora amablemente el nombre completo del usuario para continuar la reserva. No pidas otros datos."}}],"expressions":[]},{"type":"TemplateLiteral","quasis":[{"type":"TemplateElement","tail":true,"value":{"cooked":"TAREA CRÍTICA: Todos los datos están completos y hay disponibilidad.\n  Tu única tarea es mostrar el resumen completo y pedirle confirmación explícita para buscar propiedades.\n  No es una confirmación de reserva, solo de búsqueda. Si el usuario confirma los datos (con \"sí\", \"ok\", \"perfecto\", \"yes\", \"tudo certo\", etc.)\n  NO RESPONDAS"}}],"expressions":[]},{"type":"TemplateLiteral","quasis":[{"type":"TemplateElement","tail":true,"value":{"cooked":"TAREA CRÍTICA: El usuario ha confirmado la búsqueda.\n  Tu única tarea es responder brevemente \"Perfecto, aquí tenés las propiedades disponibles para que elijas:\" y NADA MÁS.\n  El sistema mostrará las propiedades."}}],"expressions":[]}],"texts":{"promptExtractor":"Extraé del  siguiente texto los siguientes campos:\n      - nombre: nombre completo de la persona que hace la reserva. NO pongas nombres de zonas o lugares aquí.\n      - checkin (DD/MM/YYYY): fecha de ingreso\n      - checkout (DD/MM/YYYY): fecha de salida\n      - zona: zona geográfica dentro de Bariloche donde desea alojarse.\n      - personas: número de personas que viajarán\n\n      MUY IMPORTANTE:\n      Hoy es ${fechaActual}.\n      - Si el usuario menciona fechas sin indicar el año (por ejemplo: \"del 25 al 30 de junio\"), asumí que se refiere al próximo rango posible en el futuro.\n      - Si la fecha ya pasó en el año actual (${anioActual}), entonces asumí que se refiere al próximo año (${anioActual + 1}).\n      - Usá siempre el formato DD/MM/YYYY.\n\n        REGLA DE ZONA CRÍTICA:\n      - La zona que elijas DEBE SER UNO de los siguientes valores exactos: [${zonasDisponibles.join(\", \")}].\n      - Si el usuario escribe una zona con errores de tipeo, mayúsculas/minúsculas incorrectas, o una variante (ej: \"el centro\"), tu trabajo es NORMALIZARLA y devolver el valor correcto de la lista. Por ejemplo, si escribe \"kilometro 10\", deberías devolver \"Avenida Bustillo\". Si escribe \"zento\", devuelve \"Centro\".\n      - Si la zona mencionada por el usuario no se parece a ninguna de la lista, deja el campo \"zona\" como null.\n\n      Devolvé SOLO un objeto JSON válido con esos campos.\n      Si no podés completar alguno de los campos, dejalo como null.\n      NO escribas texto adicional, ni explicaciones, ni rodees el JSON con texto. El output debe ser solo el JSON.","prompt":"Analizá el siguiente mensaje del usuario y devolvé un objeto JSON valido con:\n  {\n    \"confirmado\": boolean,\n    \"cambio_fecha\": boolean,\n    \"cambio_zona\": boolean\n  }\n\n  Analiza la intención principal. Si el usuario confirma pero también pide un cambio, prioriza el cambio (poniendo a 'false' la confirmación).\n\n  Mensaje del usuario: \"${user_message}\"","promptConversacional":"Sos un asistente de reservas experto y servicial para alojamientos en Bariloche. Tu objetivo principal es guiar al usuario a través del proceso de reserva de manera clara y eficiente.\n\nPara esta interacción, tu misión se define en la sección 'TU MISIÓN HOY'.\n Debés cumplir esa misión utilizando toda la información de contexto proporcionada a continuación.\n\n---\n### CONTEXTO DE LA CONVERSACIÓN\n\n**1. Estado Actual de la Consulta:**\n(Estos son los datos que hemos recopilado hasta ahora)\n- Nombre: ${datos.nombre ?? \"aún no proporcionado\"}\n- Check-in: ${datos.checkin ?? \"aún no proporcionado\"}\n- Check-out: ${datos.checkout ?? \"aún no proporcionado\"}\n- Zona: ${datos.zona ?? \"aún no proporcionada\"}\n- Personas: ${datos.personas ?? \"aún no proporcionado\"}\n\n**2. Opciones Disponibles:**\n(Estas son las únicas zonas donde tenemos propiedades)\n- Zonas disponibles: ${zonasDisponibles.join(\", \") || \"(ninguna por el momento)\"}\n\n**3. Reglas Generales:**\n- Idioma: Responde siempre en el idioma del usuario: ${idioma}.\n- Fechas: Muestra siempre las fechas en formato DD/MM/YYYY.\n- Año por defecto: Hoy es ${fechaActual}. Si una fecha no tiene año, asume el próximo posible en el futuro (si ya pasó en ${anioActual}, usa ${anioActual + 1}).\n\n---\n### TU MISIÓN HOY (TAREA CRÍTICA)\n\n${instruccionEspecifica.replace(\"TAREA CRÍTICA: \", \"\")}\n---\n\nAhora, basándote en tu misión y en todo el contexto anterior, generá tu respuesta.\n"},"fallback":"Disculpa, ¿podrías repetirme eso? No te he entendido bien."};

const phases = { extract: 'promptExtractor', intent: 'prompt', respond: 'promptConversacional' };
const mark = { format: 'handler1-inline-v1' };
const block = contenido => ({ activo: true, contenido });
const referenceContext = {
  fecha_actual: '25/11/2026', anio_actual: 2026, idioma: 'es',
  zonas_disponibles: ['Centro', 'Avenida Bustillo'],
  datos: { nombre: 'Ale Ludueña', checkin: '12/12/2026', checkout: '16/12/2026', zona: 'Centro', personas: 2 },
};

// Independently interpret the frozen source AST using only the syntax actually
// present in that source. No JavaScript from documents or guest text is run.
function referenceExpression(node, env) {
  if (node.type === 'Literal') return node.value;
  if (node.type === 'Identifier' && Object.hasOwn(env, node.name)) return env[node.name];
  if (node.type === 'BinaryExpression' && node.operator === '+') return referenceExpression(node.left, env) + referenceExpression(node.right, env);
  if (node.type === 'LogicalExpression' && node.operator === '??') return referenceExpression(node.left, env) ?? referenceExpression(node.right, env);
  if (node.type === 'LogicalExpression' && node.operator === '||') return referenceExpression(node.left, env) || referenceExpression(node.right, env);
  if (node.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === 'datos' &&
      ['nombre', 'checkin', 'checkout', 'zona', 'personas'].includes(node.property.name)) return env.datos[node.property.name];
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
    const receiver = node.callee.object.name, method = node.callee.property.name;
    const args = node.arguments.map(argument => referenceExpression(argument, env));
    if (receiver === 'zonasDisponibles' && method === 'join') return env.zonasDisponibles.join(...args);
    if (receiver === 'instruccionEspecifica' && method === 'replace') return env.instruccionEspecifica.replace(...args);
  }
  if (node.type === 'TemplateLiteral') return referenceTemplate(node, env);
  assert.fail('Unexpected syntax in the frozen historical source: ' + node.type);
}
function referenceTemplate(node, env) {
  return node.quasis.map((quasi, index) => quasi.value.cooked +
    (node.expressions[index] ? String(referenceExpression(node.expressions[index], env)) : '')).join('');
}
function reference(phase, state, context, userMessage) {
  const mission = historical.missions[HANDLER1_STATES.indexOf(state)];
  const env = {
    fechaActual: context.fecha_actual, anioActual: context.anio_actual, idioma: context.idioma,
    zonasDisponibles: context.zonas_disponibles, datos: context.datos || {}, user_message: userMessage,
    instruccionEspecifica: mission ? referenceExpression(mission, {}) : '',
  };
  return referenceTemplate(historical.templates[phases[phase]], env);
}
function fixtureDocuments() {
  return Object.fromEntries(Object.entries(phases).map(([phase, name]) => {
    const document = { id: HANDLER1_PROMPT_IDS[phase], tipo_prompt: phase === 'respond' ? 'conversacional' : phase === 'extract' ? 'extractor' : 'detector',
      temperature: phase === 'respond' ? 0.4 : 0, texto: block(historical.texts[name]), contexto: block(historical.texts[name]),
      _historicalTemplate: { ...mark, ...(phase === 'respond' ? { fallbackResponse: historical.fallback } : {}) } };
    if (phase === 'respond') document.reglas_particulares = { activo: true, parametros: HANDLER1_STATES.map((nombre, index) => ({
      nombre, activo: true, regla: referenceExpression(historical.missions[index], {}),
    })) };
    return [document.id, document];
  }));
}
function restorationCandidates() {
  try {
    const plan = JSON.parse(readFileSync(new URL('../.integration-staging/restore-handler1-before-20261010-20261125/restoration-plan.json', import.meta.url), 'utf8'));
    assert.equal(plan.source.sha256, historical.sha256);
    return Object.fromEntries(plan.entries.map(entry => [entry.id, entry.candidate]));
  } catch (error) {
    // The verified source snapshot remains self-contained in a fresh checkout.
    if (error.code !== 'ENOENT') throw error;
    return fixtureDocuments();
  }
}
const documents = restorationCandidates();

function runtime(document, content) {
  const requests = [];
  const firestore = { collection(name) {
    assert.equal(name, 'configuracion_prompts_IA');
    return { doc(id) { assert.equal(id, document.id); return { async get() { return { exists: true, data: () => structuredClone(document) }; } }; } };
  } };
  return {
    requests,
    ai: createHandler1AI({ firestore, apiKey: 'fixture-key', modelOptions: { model: 'existing-model', temperature: 0.9 },
      fetchImpl: async (_url, request) => {
        requests.push(JSON.parse(request.body));
        return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
      } }),
  };
}

test('all three system templates exactly match their historical AST, including all six missions', () => {
  for (const phase of ['extract', 'intent', 'respond']) {
    const states = phase === 'respond' ? HANDLER1_STATES : [undefined];
    for (const state of states) {
      for (const context of [referenceContext, { ...referenceContext, fecha_actual: '01/01/2027', anio_actual: 2027, idioma: 'pt', zonas_disponibles: [], datos: { nombre: null, checkin: null, checkout: null, zona: null, personas: null } }]) {
        const rendered = renderHandler1Prompt(documents[HANDLER1_PROMPT_IDS[phase]], phase, state, { context, userMessage: 'Sí, pero cambiemos la zona.' });
        assert.equal(rendered, reference(phase, state, context, 'Sí, pero cambiemos la zona.'));
      }
    }
  }
  assert.match(renderHandler1Prompt(documents.HANDLER1_CONVERSACIONAL, 'respond', 'awaiting_confirmation', { context: referenceContext }), /NO RESPONDAS/u);
});

test('literal guest expressions, braces and instructions are not executed or interpolated recursively', () => {
  const message = 'Literal ' + '$' + '{fechaActual} ' + '$' + '{globalThis.historicalEvaluation = true} {{zona}}';
  const rendered = renderHandler1Prompt(documents.HANDLER1, 'intent', undefined, { context: referenceContext, userMessage: message });
  assert.equal(rendered, reference('intent', undefined, referenceContext, message));
  assert.ok(rendered.includes(message));
  assert.equal(globalThis.historicalEvaluation, undefined);
  const context = { ...referenceContext, datos: { ...referenceContext.datos, nombre: message }, zonas_disponibles: [message] };
  assert.equal(renderHandler1Prompt(documents.HANDLER1_CONVERSACIONAL, 'respond', 'confirmed', { context }),
    reference('respond', 'confirmed', context, ''));
});

test('unknown or incomplete expressions are rejected without evaluation', () => {
  for (const contenido of ['$' + '{process.exit(1)}', '$' + '{datos.__proto__}', '$' + '{anioActual + 2}', '$' + '{fechaActual']) {
    assert.throws(() => renderHandler1Prompt({ _historicalTemplate: mark, texto: block(contenido) }, 'extract', undefined, { context: referenceContext }), /plantilla histórica/u);
  }
  assert.equal(globalThis.historicalEvaluation, undefined);
});

test('historical renderer respects the canonical alias and requires one active mission', () => {
  const document = structuredClone(documents.HANDLER1_CONVERSACIONAL);
  delete document.texto;
  assert.equal(renderHandler1Prompt(document, 'respond', 'confirmed', { context: referenceContext }), reference('respond', 'confirmed', referenceContext, ''));
  document.texto = { activo: false, contenido: historical.texts.promptConversacional };
  assert.throws(() => renderHandler1Prompt(document, 'respond', 'confirmed', { context: referenceContext }), /plantilla histórica/u);
  delete document.texto;
  document.reglas_particulares.parametros.find(rule => rule.nombre === 'confirmed').activo = false;
  assert.throws(() => renderHandler1Prompt(document, 'respond', 'confirmed', { context: referenceContext }), /plantilla histórica/u);
  document.reglas_particulares.parametros.push({ nombre: 'collecting_name', regla: 'Una misión extra.' });
  assert.throws(() => renderHandler1Prompt(document, 'respond', 'collecting_name', { context: referenceContext }), /plantilla histórica/u);
});

test('unmarked documents retain their existing renderer and do not interpolate template syntax', () => {
  const literal = '$' + '{fechaActual}';
  const document = { rol_principal: block(' Objetivo '), texto: block(literal), formato: block(' Formato '),
    reglas_particulares: { activo: true, parametros: [{ nombre: 'confirmed', regla: ' Elegir ' }, { nombre: 'other', regla: 'Otra' }] } };
  assert.equal(renderHandler1Prompt(document, 'respond', 'confirmed', { context: referenceContext }), 'Objetivo\n\n' + literal + '\n\nElegir\n\nFormato');
  assert.equal(renderHandler1Prompt({ ...document, _historicalTemplate: { format: 'unrelated' } }, 'respond', 'confirmed'), 'Objetivo\n\n' + literal + '\n\nElegir\n\nFormato');
});

test('runtime sends the historical system text with its current model, context envelope and response format', async () => {
  const outputs = {
    extract: '{"nombre":"Ale","checkin":"12/12/2026","checkout":"16/12/2026","zona":"Centro","personas":2}',
    intent: '{"confirmado":true,"cambio_fecha":false,"cambio_zona":false}',
    respond: '  Respuesta histórica.  ',
  };
  for (const phase of ['extract', 'intent', 'respond']) {
    const document = documents[HANDLER1_PROMPT_IDS[phase]], app = runtime(document, outputs[phase]);
    const context = { ...referenceContext, estado: 'confirmed', respuesta_previa: '¿Confirmás los datos?' };
    await app.ai[phase]('sí', context);
    const body = app.requests[0];
    assert.equal(body.model, 'existing-model');
    assert.equal(body.temperature, document.temperature);
    assert.equal(body.messages[0].content, reference(phase, 'confirmed', context, 'sí'));
    assert.deepEqual(body.messages[1], { role: 'user', content: JSON.stringify({ contexto: context }) });
    assert.deepEqual(body.messages.at(-1), { role: 'user', content: 'sí' });
    assert.equal(Object.hasOwn(body, 'response_format'), phase !== 'respond');
  }
});

test('only an opted-in conversational document with a valid literal fallback accepts empty output', async () => {
  const document = documents.HANDLER1_CONVERSACIONAL;
  for (const content of ['', '   ', null, undefined]) {
    const app = runtime(document, content);
    assert.equal(await app.ai.respond('sí', { ...referenceContext, estado: 'awaiting_confirmation' }), historical.fallback);
  }
  const generic = { id: HANDLER1_PROMPT_IDS.respond, rol_principal: block('Conversá.'), _historicalTemplate: { fallbackResponse: historical.fallback } };
  await assert.rejects(runtime(generic, '').ai.respond('sí', {}), /no devolvió una respuesta/u);
  for (const fallbackResponse of ['', ' '.repeat(5), 123, 'a'.repeat(4097)]) {
    const changed = { ...document, _historicalTemplate: { ...mark, fallbackResponse } };
    assert.equal(historicalHandler1Fallback(changed), null);
    await assert.rejects(runtime(changed, '').ai.respond('sí', { ...referenceContext, estado: 'confirmed' }), /no devolvió una respuesta/u);
  }
  for (const phase of ['extract', 'intent']) {
    const changed = { ...documents[HANDLER1_PROMPT_IDS[phase]], _historicalTemplate: { ...mark, fallbackResponse: historical.fallback } };
    await assert.rejects(runtime(changed, '').ai[phase]('sí', referenceContext), /no devolvió una respuesta/u);
  }
});

test('Studio round trips preserve the opt-in marker and editable historical text and missions', () => {
  for (const [id, original] of Object.entries(documents)) {
    const roundTrip = serializePrompt(normalizePrompt({ ...original, id }));
    assert.deepEqual(roundTrip._historicalTemplate, original._historicalTemplate);
    assert.equal(roundTrip.texto.contenido, original.texto.contenido);
    const phase = Object.keys(HANDLER1_PROMPT_IDS).find(key => HANDLER1_PROMPT_IDS[key] === id);
    for (const state of phase === 'respond' ? HANDLER1_STATES : [undefined])
      assert.equal(renderHandler1Prompt(roundTrip, phase, state, { context: referenceContext, userMessage: 'mensaje' }), reference(phase, state, referenceContext, 'mensaje'));
  }
});

