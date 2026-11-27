import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

// Local preparation only: this module has no Firebase client, credentials or network access.
export const COLECCIONES_CONTROL_IA = Object.freeze([
  'control_ia_campanas', 'control_ia_pruebas', 'control_ia_hallazgos',
]);
const REGLAS_PREDETERMINADAS = fileURLToPath(new URL('../rules/chatbot.firestore.rules', import.meta.url));
const INDICES_PREDETERMINADOS = fileURLToPath(new URL('../rules/quality-audit.firestore.indexes.json', import.meta.url));
const PLAN_PREDETERMINADO = fileURLToPath(new URL('../.integration-staging/control-ia/infraestructura-plan.json', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const invalid = message => { throw new Error(message); };

function sinComentarios(source) {
  return source.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu,
    value => value.startsWith('//') || value.startsWith('/*') ? value.replace(/[^\r\n]/gu, ' ') : value);
}

/** Only the current simple allow-list shape is accepted; uncertain structures require review. */
export function ampliarPrivacidadControlIA(source) {
  if (typeof source !== 'string' || !source.length || source.length > 100000) invalid('Fuente de reglas inválida.');
  const clean = sinComentarios(source);
  const structure = /^\s*rules_version\s*=\s*'2'\s*;\s*service\s+cloud\.firestore\s*\{\s*match\s+\/databases\/\{database\}\/documents\s*\{\s*match\s+\/\{collection\}\/\{document=\*\*\}\s*\{\s*allow\s+read\s*,\s*write\s*:\s*if\s+request\.auth\s*!=\s*null(?:\s*&&\s*collection\s*!=\s*'[A-Za-z0-9_-]+')*\s*;\s*\}\s*\}\s*\}\s*$/u;
  if ((clean.match(/\ballow\b/gu) || []).length !== 1 || !structure.test(clean)) {
    invalid('La estructura de reglas requiere revisión; se esperaba un único permiso general con exclusiones.');
  }
  const statement = /\ballow\s+read\s*,\s*write\s*:\s*if\s+request\.auth\s*!=\s*null[\s\S]*?;/u.exec(clean);
  const excluded = new Set([...statement[0].matchAll(/collection\s*!=\s*'([^']+)'/gu)].map(match => match[1]));
  const missing = COLECCIONES_CONTROL_IA.filter(name => !excluded.has(name));
  if (!missing.length) return source;
  const semicolon = statement.index + statement[0].length - 1;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lastLine = source.slice(statement.index, semicolon).split(/\r?\n/u).at(-1);
  const indent = /^\s*/u.exec(lastLine)[0] || '        ';
  const additions = missing.map(name => `${newline}${indent}&& collection != '${name}'`).join('');
  return source.slice(0, semicolon) + additions + source.slice(semicolon);
}

export function validarIndicesControlIA(indices) {
  const fields = [
    [['tipo', 'ASCENDING'], ['creado_en', 'DESCENDING']],
    [['campana_id', 'ASCENDING'], ['tipo', 'ASCENDING'], ['creado_en', 'DESCENDING']],
    [['severidad', 'ASCENDING'], ['estado_revision', 'ASCENDING'], ['creado_en', 'DESCENDING']],
  ];
  const expected = {
    indexes: fields.map(current => ({ collectionGroup: 'control_ia_hallazgos', queryScope: 'COLLECTION',
      fields: current.map(([fieldPath, order]) => ({ fieldPath, order })) })),
    fieldOverrides: [],
  };
  if (!equal(indices, expected)) invalid('Los índices no coinciden con las tres consultas privadas previstas.');
  return structuredClone(expected);
}

export function prepararPlanControlIA(original, indices) {
  const proposed = ampliarPrivacidadControlIA(original);
  const checked = validarIndicesControlIA(indices);
  return { version: 1, modo: 'revision_local', colecciones: [...COLECCIONES_CONTROL_IA],
    original, proposed, before_sha: hash(original), after_sha: hash(proposed),
    indices: checked, indices_sha: hash(JSON.stringify(checked)) };
}

export function verificarPlanControlIA(plan, source) {
  if (!plan || typeof plan !== 'object' || !equal(plan, prepararPlanControlIA(plan.original, plan.indices))) {
    invalid('El plan fue alterado o no corresponde a la infraestructura de control.');
  }
  if (source !== undefined && source !== plan.original) invalid('Cambió el archivo de reglas de origen; prepará otro plan.');
  return { verificado: true, cambiado: plan.before_sha !== plan.after_sha,
    colecciones: [...COLECCIONES_CONTROL_IA], indices: plan.indices.indexes.length };
}

function opciones(args) {
  const [mode, ...rest] = args;
  if (!['--prepare', '--verify'].includes(mode)) invalid('Usá --prepare o --verify; este script no publica cambios.');
  const options = { mode, rules: REGLAS_PREDETERMINADAS, out: PLAN_PREDETERMINADO };
  for (let index = 0; index < rest.length; index += 2) {
    const name = rest[index], value = rest[index + 1];
    if (!['--rules', '--out'].includes(name) || !value || value.startsWith('--')) invalid('Opciones válidas: --rules archivo --out plan.json.');
    const key = name.slice(2);
    if (options[`${key}Set`]) invalid(`La opción ${name} está repetida.`);
    options[key] = path.resolve(value); options[`${key}Set`] = true;
  }
  if (path.resolve(options.out) === path.resolve(options.rules) || path.resolve(options.out) === INDICES_PREDETERMINADOS) {
    invalid('El plan debe escribirse en un archivo distinto de las reglas y los índices.');
  }
  return options;
}

/** Returns a review receipt; existing plans are never replaced with different content. */
export async function ejecutarPreparacionControlIA(args) {
  const options = opciones(args);
  const source = await fs.readFile(options.rules, 'utf8');
  if (options.mode === '--verify') {
    const plan = JSON.parse(await fs.readFile(options.out, 'utf8'));
    const receipt = verificarPlanControlIA(plan, source);
    const indices = JSON.parse(await fs.readFile(INDICES_PREDETERMINADOS, 'utf8'));
    if (!equal(plan.indices, validarIndicesControlIA(indices))) invalid('Cambió el archivo de índices; prepará otro plan.');
    return { ...receipt, archivo: options.out, publicado: false };
  }
  const indices = JSON.parse(await fs.readFile(INDICES_PREDETERMINADOS, 'utf8'));
  const plan = prepararPlanControlIA(source, indices);
  const content = `${JSON.stringify(plan, null, 2)}\n`;
  await fs.mkdir(path.dirname(options.out), { recursive: true });
  try { await fs.writeFile(options.out, content, { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = await fs.readFile(options.out, 'utf8');
    if (existing !== content) invalid('Ya existe un plan diferente en la ruta de salida; no se sobrescribió.');
  }
  return { ...verificarPlanControlIA(plan, source), archivo: options.out, preparado: true, publicado: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(await ejecutarPreparacionControlIA(process.argv.slice(2)))); }
  catch (error) { console.error(error.message || 'No se pudo preparar la infraestructura.'); process.exitCode = 1; }
}
