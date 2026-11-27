import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { COLECCIONES_CONTROL_IA, ampliarPrivacidadControlIA, validarIndicesControlIA,
  prepararPlanControlIA, verificarPlanControlIA, ejecutarPreparacionControlIA,
} from '../tools/prepare-quality-audit-infrastructure.mjs';

const deployedRules = await fs.readFile(new URL('../rules/chatbot.firestore.rules', import.meta.url), 'utf8');
// Exercise the pre-migration fixture even when the repository already contains
// the deployed exclusions; the complete deployed source is checked separately.
const rules = deployedRules.replace(/\r?\n[ \t]*&& collection != 'control_ia_(?:campanas|pruebas|hallazgos)'/gu, '');
const indexes = JSON.parse(await fs.readFile(new URL('../rules/quality-audit.firestore.indexes.json', import.meta.url), 'utf8'));

test('amplía sólo las tres exclusiones, conservando texto, permisos previos y finales de línea', () => {
  for (const original of [rules.replace(/\r?\n/gu, '\n'), rules.replace(/\r?\n/gu, '\r\n')]) {
    const proposed = ampliarPrivacidadControlIA(original);
    for (const name of COLECCIONES_CONTROL_IA) assert.match(proposed, new RegExp(`collection != '${name}'`, 'u'));
    const restored = proposed.replace(/\r?\n[ \t]*&& collection != 'control_ia_(?:campanas|pruebas|hallazgos)'/gu, '');
    assert.equal(restored, original);
    assert.equal(ampliarPrivacidadControlIA(proposed), proposed);
  }
});

test('no duplica exclusiones existentes ni confunde comentarios con permisos o colecciones', () => {
  const partial = rules.replace("collection != 'studio_resguardos'", "collection != 'studio_resguardos'\n        && collection != 'control_ia_pruebas'");
  const original = partial.replace('// Permite', "// allow read, write: if true; collection != 'control_ia_campanas'\n    // Permite");
  const proposed = ampliarPrivacidadControlIA(original);
  assert.equal((proposed.match(/&& collection != 'control_ia_pruebas'/gu) || []).length, 1);
  assert.equal((proposed.match(/&& collection != 'control_ia_campanas'/gu) || []).length, 1);
  assert.equal((proposed.match(/&& collection != 'control_ia_hallazgos'/gu) || []).length, 1);
  assert.ok(proposed.includes("// allow read, write: if true; collection != 'control_ia_campanas'"));
});
test('las reglas actuales conservan todas las exclusiones ya desplegadas',()=>{
  const proposed=ampliarPrivacidadControlIA(deployedRules);
  for(const match of deployedRules.matchAll(/collection != '([^']+)'/gu))assert.ok(proposed.includes(match[0]));
  assert.equal(ampliarPrivacidadControlIA(proposed),proposed);
});

test('rechaza permisos múltiples, expresiones alternativas y estructuras no reconocidas', () => {
  const bad = [
    '', null,
    rules.replace('request.auth != null', 'true'),
    rules.replace('request.auth != null', 'request.auth != null || true'),
    rules.replace("collection != 'studio_resguardos'", "collection != 'studio_resguardos' || true"),
    rules.replace('match /{collection}/{document=**}', 'match /{collection}/{document}'),
    rules.replace('allow read, write:', 'allow delete: if true; allow read, write:'),
    rules.replace('service cloud.firestore', 'service unknown'),
  ];
  for (const source of bad) assert.throws(() => ampliarPrivacidadControlIA(source));
});

test('los índices corresponden exactamente a tipo, campaña y severidad/revisión con fecha descendente', () => {
  assert.deepEqual(validarIndicesControlIA(indexes), indexes);
  assert.deepEqual(indexes.indexes.map(item => item.fields.map(field => [field.fieldPath, field.order])), [
    [['tipo', 'ASCENDING'], ['creado_en', 'DESCENDING']],
    [['campana_id', 'ASCENDING'], ['tipo', 'ASCENDING'], ['creado_en', 'DESCENDING']],
    [['severidad', 'ASCENDING'], ['estado_revision', 'ASCENDING'], ['creado_en', 'DESCENDING']],
  ]);
  const bad = structuredClone(indexes); bad.indexes[0].fields[1].order = 'ASCENDING';
  assert.throws(() => validarIndicesControlIA(bad));
});

test('el plan detecta alteraciones de origen, propuesta, hashes, colecciones e índices', () => {
  const original = prepararPlanControlIA(rules, indexes);
  assert.equal(verificarPlanControlIA(original, rules).verificado, true);
  for (const mutate of [
    plan => { plan.original += '\n'; }, plan => { plan.proposed += '\n'; },
    plan => { plan.before_sha = '0'.repeat(64); }, plan => { plan.after_sha = '0'.repeat(64); },
    plan => { plan.indices_sha = '0'.repeat(64); }, plan => { plan.colecciones.pop(); },
    plan => { plan.indices.indexes[0].fields[1].order = 'ASCENDING'; },
    plan => { plan.extra = true; },
  ]) {
    const altered = structuredClone(original); mutate(altered);
    assert.throws(() => verificarPlanControlIA(altered));
  }
  assert.throws(() => verificarPlanControlIA(original, `${rules}\n`), /Cambió/u);
});

test('CLI sólo prepara y verifica archivos locales, no sobrescribe planes distintos ni reglas', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'quality-audit-infrastructure-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'firestore.rules'), output = path.join(directory, 'plan.json');
  await fs.writeFile(source, rules);
  const args = ['--rules', source, '--out', output];
  const prepared = await ejecutarPreparacionControlIA(['--prepare', ...args]);
  assert.equal(prepared.publicado, false); assert.equal(prepared.preparado, true);
  assert.equal((await ejecutarPreparacionControlIA(['--prepare', ...args])).verificado, true);
  assert.equal((await ejecutarPreparacionControlIA(['--verify', ...args])).publicado, false);
  assert.equal(await fs.readFile(source, 'utf8'), rules);
  const previous = await fs.readFile(output, 'utf8');
  await fs.writeFile(source, `${rules}\n`);
  await assert.rejects(ejecutarPreparacionControlIA(['--prepare', ...args]), /no se sobrescribió/u);
  await assert.rejects(ejecutarPreparacionControlIA(['--verify', ...args]), /Cambió/u);
  assert.equal(await fs.readFile(output, 'utf8'), previous);
  await assert.rejects(ejecutarPreparacionControlIA(['--publish', ...args]), /no publica/u);
  await assert.rejects(ejecutarPreparacionControlIA(['--prepare', '--rules', source, '--out', source]), /distinto/u);
});
