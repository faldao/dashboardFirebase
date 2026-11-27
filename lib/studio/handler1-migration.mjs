import { createHash } from "node:crypto";
import { DEFAULT_HANDLER1_PROMPTS, HANDLER1_PROMPT_IDS } from "../handler1/prompts.mjs";
import { cleanResource, nextResource, serializePrompt } from "./model.mjs";

export const HANDLER1_MIGRATION_POLICY = "handler1-firestore-prompts-v1";
export const HANDLER1_MIGRATION_IDS = [
  HANDLER1_PROMPT_IDS.intent, HANDLER1_PROMPT_IDS.extract, HANDLER1_PROMPT_IDS.respond,
];
const contentKeys = ["rol_principal", "texto", "contexto", "historial", "formato", "directrices_calidad", "reglas_particulares", "reglas_salida", "manejo_excepciones"];
const canonical = value => JSON.stringify(value, (_key, item) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
export const handler1PromptHash = value => createHash("sha256").update(canonical(value)).digest("hex");
const revision = value => value?._studio?.revision || 0;
const sameContent = (left, right) => handler1PromptHash(cleanResource(left)) === handler1PromptHash(cleanResource(right));

export function buildHandler1Prompt(id, previous = null) {
  if (!HANDLER1_MIGRATION_IDS.includes(id) || previous?._studio?.deleted) throw new Error(`No se puede migrar ${id}.`);
  const template = DEFAULT_HANDLER1_PROMPTS[id];
  const content = Object.fromEntries(contentKeys.filter(key => template[key] !== undefined).map(key => [key, structuredClone(template[key])]));
  const settings = previous ? cleanResource(previous) : {};
  const candidate = serializePrompt({ ...structuredClone(template), ...settings, ...content, id,
    tipo_prompt: template.tipo_prompt,
    descripcion: typeof settings.descripcion === "string" && settings.descripcion.trim() ? settings.descripcion : template.descripcion,
    temperature: Number.isFinite(settings.temperature) && settings.temperature >= 0 && settings.temperature <= 2 ? settings.temperature : template.temperature,
    version: Math.max(Number(settings.version) || 1, Number(template.version) || 1),
    _promptMigration: { policy: HANDLER1_MIGRATION_POLICY },
  });
  if (typeof candidate.model !== "string" || !candidate.model.trim()) delete candidate.model;
  return candidate;
}

export function prepareHandler1PromptEntry(id, before = null) {
  return { id, expected_revision: revision(before), expected_hash: handler1PromptHash(before), before,
    candidate: buildHandler1Prompt(id, before) };
}

export function validateHandler1Plan(plan) {
  if (plan?.policy !== HANDLER1_MIGRATION_POLICY || !Array.isArray(plan.entries) || plan.entries.length !== HANDLER1_MIGRATION_IDS.length) throw new Error("Plan de migración de HANDLER1 inválido.");
  plan.entries.forEach((entry, index) => {
    if (entry?.id !== HANDLER1_MIGRATION_IDS[index] || entry.expected_hash !== handler1PromptHash(entry.before) ||
        entry.expected_revision !== revision(entry.before) || entry.before?._studio?.deleted ||
        entry.candidate?.id !== entry.id || entry.candidate?.tipo_prompt !== DEFAULT_HANDLER1_PROMPTS[entry.id].tipo_prompt ||
        !sameContent(serializePrompt(entry.candidate), entry.candidate) || entry.candidate?._studio?.deleted) {
      throw new Error("Plan de migración de HANDLER1 inválido.");
    }
  });
  return plan;
}

export function verifyHandler1PromptEntry(entry, current) {
  if (!current || current._studio?.deleted || !sameContent(current, entry.candidate)) throw new Error(`No coincide el prompt guardado de ${entry.id}.`);
  const unchanged = entry.before && sameContent(entry.before, entry.candidate);
  const expectedRevision = unchanged ? entry.expected_revision : entry.expected_revision + 1;
  if (revision(current) !== expectedRevision) throw new Error(`No coincide la revisión guardada de ${entry.id}.`);
  if (!unchanged && entry.before) {
    const previous = current._studioHistory?.[0];
    if (!previous || previous.revision !== entry.expected_revision || handler1PromptHash(previous.data) !== handler1PromptHash(cleanResource(entry.before))) throw new Error(`Falta el respaldo anterior de ${entry.id}.`);
  }
  if (!entry.before && current._studioHistory?.length) throw new Error(`Historial inesperado para el nuevo prompt ${entry.id}.`);
  return { id: entry.id, revision: revision(current), previous_saved: !!entry.before, created: !entry.before };
}

export function applyHandler1PromptEntry(entry, current, now = Date.now()) {
  if (current?._studio?.deleted) throw new Error(`Se eliminó ${entry.id}. No se sobrescribe.`);
  if (current && sameContent(current, entry.candidate)) {
    verifyHandler1PromptEntry(entry, current);
    return { id: entry.id, revision: revision(current), unchanged: true };
  }
  if (handler1PromptHash(current) !== entry.expected_hash || revision(current) !== entry.expected_revision) throw new Error(`Otra sesión cambió ${entry.id}; prepará otro plan.`);
  const next = nextResource(entry.candidate, current, now);
  if (Buffer.byteLength(JSON.stringify(next), "utf8") > 800000) throw new Error(`El documento ${entry.id} supera el tamaño permitido.`);
  return { id: entry.id, revision: next._studio.revision, unchanged: false, next };
}
