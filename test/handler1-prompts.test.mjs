import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_HANDLER1_PROMPTS, HANDLER1_PROMPT_IDS, HANDLER1_STATES } from "../lib/handler1/prompts.mjs";
import { renderHandler1Prompt } from "../lib/handler1/runtime.mjs";
import { normalizePrompt, nextResource, serializePrompt } from "../lib/studio/model.mjs";

test("los tres prompts de Handler1 se pueden editar, guardar y versionar en Studio sin perder reglas ni alias", () => {
  assert.equal(new Set(Object.values(HANDLER1_PROMPT_IDS)).size, 3);
  for (const [id, seed] of Object.entries(DEFAULT_HANDLER1_PROMPTS)) {
    const initial = nextResource(seed, null, 10);
    const draft = normalizePrompt(initial, id);
    draft.contexto.contenido = `${draft.contexto.contenido}\nIndicación del operador.`;
    draft.reglas_particulares.parametros[0].activo = false;
    const saved = nextResource(serializePrompt(draft), initial, 20);
    assert.equal(saved.id, id);
    assert.deepEqual(saved.texto, saved.contexto);
    assert.match(saved.texto.contenido, /Indicación del operador/);
    assert.equal(saved.reglas_particulares.parametros[0].activo, false);
    assert.equal(saved._studio.revision, 2);
    assert.deepEqual(saved._studioHistory[0].data, seed);
    assert.equal(seed.reglas_particulares.parametros[0].activo, true);
    const phase = Object.entries(HANDLER1_PROMPT_IDS).find(([, promptId]) => promptId === id)[0];
    const rendered = renderHandler1Prompt(saved, phase, "technical_error");
    assert.equal(rendered.split("Indicación del operador.").length, 2);
    assert.ok(!rendered.includes(seed.reglas_particulares.parametros[0].regla));
  }
});

test("los contratos separan extracción, intención y conversación sin perder los campos históricos", () => {
  const extraction = DEFAULT_HANDLER1_PROMPTS[HANDLER1_PROMPT_IDS.extract];
  const intent = DEFAULT_HANDLER1_PROMPTS[HANDLER1_PROMPT_IDS.intent];
  const response = DEFAULT_HANDLER1_PROMPTS[HANDLER1_PROMPT_IDS.respond];
  assert.equal(extraction.tipo_prompt, "extractor");
  assert.equal(intent.tipo_prompt, "detector");
  assert.equal(response.tipo_prompt, "conversacional");
  const extractShape = JSON.parse(extraction.formato.contenido.match(/\{[^}]+\}/u)[0]);
  assert.deepEqual(extractShape, { nombre: null, checkin: null, checkout: null, zona: null, personas: null });
  const intentShape = JSON.parse(intent.formato.contenido.match(/\{[^}]+\}/u)[0]);
  assert.deepEqual(intentShape, { confirmado: false, cambio_fecha: false, cambio_zona: false });
  assert.match(extraction.reglas_salida.contenido, /null/);
  assert.match(intent.contexto.contenido, /awaiting_confirmation/);
  assert.match(intent.reglas_particulares.parametros.find(item => item.nombre === "confirmado").regla, /awaiting_confirmation:false impide confirmar/);
  assert.match(response.reglas_salida.contenido, /únicamente el texto final/);
});

test("cada estado del servidor tiene una tarea editable y conserva búsqueda, disponibilidad y reserva como hechos separados", () => {
  const response = DEFAULT_HANDLER1_PROMPTS[HANDLER1_PROMPT_IDS.respond];
  const rules = response.reglas_particulares.parametros;
  assert.deepEqual(rules.map(item => item.nombre), HANDLER1_STATES);
  for (const name of HANDLER1_STATES) assert.equal(rules.filter(item => item.nombre === name).length, 1);
  const byState = Object.fromEntries(rules.map(item => [item.nombre, item.regla]));
  for (const state of HANDLER1_STATES) {
    const rendered = renderHandler1Prompt(response, "respond", state);
    for (const otherState of HANDLER1_STATES) assert.equal(rendered.includes(byState[otherState]), otherState === state);
  }
  assert.match(byState.collecting_search, /No pidas el nombre todavía/);
  assert.match(byState.collecting_name, /Ya hay disponibilidad/);
  assert.match(byState.technical_error, /No afirmes que no hay disponibilidad/);
  assert.match(byState.awaiting_confirmation, /ni suprimas la respuesta/);
  assert.match(byState.confirmed, /No agregues otra pregunta/);
  assert.doesNotMatch(JSON.stringify(response), /NO RESPONDAS/);
});
