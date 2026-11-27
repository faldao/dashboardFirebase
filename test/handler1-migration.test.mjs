import assert from "node:assert/strict";
import test from "node:test";
import { cleanResource } from "../lib/studio/model.mjs";
import { DEFAULT_HANDLER1_PROMPTS } from "../lib/handler1/prompts.mjs";
import {
  HANDLER1_MIGRATION_POLICY, HANDLER1_MIGRATION_IDS, buildHandler1Prompt, prepareHandler1PromptEntry,
  validateHandler1Plan, applyHandler1PromptEntry, verifyHandler1PromptEntry,
} from "../lib/studio/handler1-migration.mjs";

const before = { id: "HANDLER1", descripcion: "Descripción del operador", tipo_prompt: "extractor", temperature: 0.7, model: "modelo-configurado", custom: { keep: true },
  rol_principal: { contenido: "Anterior" }, _studio: { revision: 2, createdAt: 10, updatedAt: 20, deleted: false }, _studioHistory: [] };
const plan = () => ({ policy: HANDLER1_MIGRATION_POLICY, entries: HANDLER1_MIGRATION_IDS.map(id => prepareHandler1PromptEntry(id, id === "HANDLER1" ? before : null)) });

test("migración revisa contenido y tipos conservando ajustes válidos, campos propios y aliases", () => {
  const snapshot = structuredClone(before);
  const candidate = buildHandler1Prompt("HANDLER1", before);
  assert.equal(candidate.tipo_prompt, DEFAULT_HANDLER1_PROMPTS.HANDLER1.tipo_prompt);
  assert.equal(candidate.temperature, 0.7);
  assert.equal(candidate.model, before.model);
  assert.equal(candidate.descripcion, before.descripcion);
  assert.deepEqual(candidate.custom, before.custom);
  assert.deepEqual(candidate.texto, candidate.contexto);
  assert.ok(!candidate._studio);
  assert.deepEqual(before, snapshot);
  const invalidSettings = buildHandler1Prompt("HANDLER1", { ...before, temperature: 9, descripcion: "", model: 99 });
  assert.equal(invalidSettings.temperature, DEFAULT_HANDLER1_PROMPTS.HANDLER1.temperature);
  assert.equal(invalidSettings.descripcion, DEFAULT_HANDLER1_PROMPTS.HANDLER1.descripcion);
  assert.ok(!invalidSettings.model);
});

test("aplicación conserva copia previa en historial y una segunda ejecución es idempotente", () => {
  const entry = prepareHandler1PromptEntry("HANDLER1", before);
  const applied = applyHandler1PromptEntry(entry, before, 30);
  assert.equal(applied.revision, 3);
  assert.deepEqual(applied.next._studioHistory[0].data, cleanResource(before));
  assert.equal(applied.next._studioHistory[0].revision, 2);
  assert.equal(applied.next._studio.createdAt, 10);
  assert.equal(verifyHandler1PromptEntry(entry, applied.next).previous_saved, true);
  assert.deepEqual(applyHandler1PromptEntry(entry, applied.next, 40), { id: "HANDLER1", revision: 3, unchanged: true });
});

test("crea prompts faltantes con primera revisión y verifica el historial vacío", () => {
  const entry = prepareHandler1PromptEntry("HANDLER1_EXTRACTOR");
  const applied = applyHandler1PromptEntry(entry, null, 30);
  assert.equal(applied.revision, 1);
  assert.deepEqual(applied.next._studioHistory, []);
  assert.equal(verifyHandler1PromptEntry(entry, applied.next).created, true);
  assert.equal(applyHandler1PromptEntry(entry, applied.next).unchanged, true);
});

test("rechaza cambios concurrentes, borrados y verificaciones sin respaldo", () => {
  const entry = prepareHandler1PromptEntry("HANDLER1", before);
  assert.throws(() => applyHandler1PromptEntry(entry, { ...before, custom: { keep: false } }), /Otra sesión/);
  assert.throws(() => applyHandler1PromptEntry(entry, { ...before, _studio: { ...before._studio, deleted: true } }), /Se eliminó/);
  assert.throws(() => buildHandler1Prompt("HANDLER1", { ...before, _studio: { deleted: true } }), /No se puede migrar/);
  const applied = applyHandler1PromptEntry(entry, before, 30).next;
  assert.throws(() => verifyHandler1PromptEntry(entry, { ...applied, _studioHistory: [] }), /Falta el respaldo/);
  assert.throws(() => verifyHandler1PromptEntry(entry, { ...applied, _studio: { revision: 4 } }), /No coincide la revisión/);
  assert.throws(() => applyHandler1PromptEntry(entry, null), /Otra sesión/);
});

test("el plan limita la migración a tres IDs, detecta backups alterados y mantiene documentos ya revisados", () => {
  assert.equal(validateHandler1Plan(plan()).entries.length, 3);
  for (const change of [value => { value.entries[0].id = "HANDLER2"; }, value => { value.entries[0].before.custom.keep = false; }, value => { value.entries.pop(); }, value => { value.entries[0].candidate.tipo_prompt = "extractor"; }]) {
    const altered = plan(); change(altered); assert.throws(() => validateHandler1Plan(altered));
  }
  const originalEntry = prepareHandler1PromptEntry("HANDLER1", before);
  const saved = applyHandler1PromptEntry(originalEntry, before, 30).next;
  const entry = prepareHandler1PromptEntry("HANDLER1", saved);
  assert.equal(applyHandler1PromptEntry(entry, saved).unchanged, true);
  assert.equal(verifyHandler1PromptEntry(entry, saved).revision, 3);
});
