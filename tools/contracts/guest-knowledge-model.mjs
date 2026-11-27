// Public import-validation contract. Exact upstream definitions; provenance.json records the source.
import { createHash } from "node:crypto";
import { publicText } from "./guest-assistance-public.mjs";

export class KnowledgeError extends Error { constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; } }
export const hash = (value) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
export const normalize = (value) => String(value || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export function string(value, name, max = 200, required = false) {
  if (value == null || value === "") { if (required) throw new KnowledgeError(`Falta ${name}.`); return ""; }
  if (typeof value !== "string" || value.length > max || /[\x00-\x08\x0b-\x1f]/u.test(value)) throw new KnowledgeError(`${name} no es válido.`);
  const clean = value.trim(); if (required && !clean) throw new KnowledgeError(`Falta ${name}.`); return clean;
}
export function topic(value, required = false) { const raw = string(value, "topic", 120, required); return normalize(raw).replace(/ /gu, "_"); }
export const sensitiveText = (value) => /(?:\b(?:token|secret|secreto|authorization)\s*(?::|=|es\b)|\bbearer\s+\S+)/iu.test(value);
export const sensitiveSubject = (chosenTopic, question) => /\b(?:password|contrasena|clave|pin|api key|token|access code|door code|lock code|codigo (?:de )?(?:acceso|entrada|puerta))\b/u.test(normalize(`${chosenTopic || ""} ${question || ""}`));
export function answer(value) { const raw = string(value, "answer", 6000, true); const safe = sensitiveText(raw) ? null : publicText(raw, 6000); if (!safe) throw new KnowledgeError("La respuesta no contiene información pública utilizable."); return safe; }
export const scopeKey = (kind, propertyId = null, unitId = null) => JSON.stringify([kind, propertyId, unitId]);
