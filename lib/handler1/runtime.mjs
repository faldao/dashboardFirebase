import { HANDLER1_PROMPT_IDS, cleanExtraction, cleanIntention } from "./contract.mjs";
import { historicalHandler1Fallback, isHistoricalHandler1Template, renderHistoricalHandler1Template } from './historical-template.mjs';

const sections = ["rol_principal", "texto", "historial", "reglas_particulares", "formato", "directrices_calidad", "reglas_salida", "manejo_excepciones"];

export function renderHandler1Prompt(config, phase, state, options = {}) {
  if (!config || config._studio?.deleted) throw new Error("El prompt de HANDLER1 no está disponible.");
  if (isHistoricalHandler1Template(config)) return renderHistoricalHandler1Template(config, phase, state, options);
  const parts = sections.flatMap(key => {
    // texto/contexto are aliases in Studio: render exactly one, including its active flag.
    const block = key === "texto" ? config.texto ?? config.contexto : config[key];
    if (!block || block.activo === false) return [];
    if (key === "reglas_particulares") {
      return (Array.isArray(block.parametros) ? block.parametros : [])
        .filter(rule => rule?.activo !== false && typeof rule?.regla === "string" && (phase !== "respond" || rule.nombre === state))
        .map(rule => rule.regla.trim()).filter(Boolean);
    }
    return typeof block.contenido === "string" && block.contenido.trim() ? [block.contenido.trim()] : [];
  });
  if (!parts.length) throw new Error("El prompt de HANDLER1 no tiene bloques activos.");
  return parts.join("\n\n");
}

// Configurations are read per request; no prompt defaults or cross-request cache.
export function createHandler1AI({ firestore, modelOptions, fetchImpl = globalThis.fetch, apiKey = process.env.OPENAI_API_KEY }) {
  const configs = new Map();
  async function run(phase, userMessage, context, previousReply = "") {
    const id = HANDLER1_PROMPT_IDS[phase];
    if (!configs.has(id)) {
      const snapshot = await firestore.collection("configuracion_prompts_IA").doc(id).get();
      configs.set(id, snapshot.exists ? snapshot.data() : null);
    }
    const config = configs.get(id);
    const prompt = renderHandler1Prompt(config, phase, context.estado, { context, userMessage });
    const messages = [
      { role: "system", content: prompt },
      { role: "user", content: JSON.stringify({ contexto: context }) },
      ...(previousReply ? [{ role: "assistant", content: previousReply }] : []),
      { role: "user", content: userMessage },
    ];
    const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ...modelOptions, messages,
        temperature: Number.isFinite(config.temperature) && config.temperature >= 0 && config.temperature <= 2 ? config.temperature : 0,
        ...(phase !== "respond" ? { response_format: { type: "json_object" } } : {}),
      }),
    });
    if (!response.ok) throw new Error(`OpenAI no pudo procesar ${id} (estado ${response.status}).`);
    const data = await response.json();
    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) {
      const fallback = phase === 'respond' ? historicalHandler1Fallback(config) : null;
      if (fallback) return fallback;
      throw new Error(`OpenAI no devolvió una respuesta para ${id}.`);
    }
    return phase === "respond" ? text.trim() : JSON.parse(text);
  }
  return {
    async extract(message, context) {
      return cleanExtraction(await run("extract", message, context), context.zonas_disponibles);
    },
    async intent(message, context) {
      return cleanIntention(await run("intent", message, context, context.respuesta_previa));
    },
    async respond(message, context) {
      return run("respond", message, context, context.respuesta_previa);
    },
  };
}
