import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backend = path.resolve(workspace, '../ViproomerChatbotBackend');
const staging = path.join(workspace, '.integration-staging/handler1-firestore-v1');
const manifestPath = path.join(staging, 'manifest.json');
const sources = {
  'api/chatExtractWithRespuestaIAHandler1.js': 'tools/handler1-backend/handler.js',
  'lib/handler1/contract.mjs': 'lib/handler1/contract.mjs',
  'lib/handler1/runtime.mjs': 'lib/handler1/runtime.mjs',
  'lib/handler1/endpoint.mjs': 'lib/handler1/endpoint.mjs',
  'test/handler1-runtime.test.mjs': 'test/handler1-runtime.test.mjs',
  'test/handler1-endpoint.test.mjs': 'test/handler1-endpoint.test.mjs',
  'test/handler1-catalog.test.mjs': 'tools/handler1-backend/catalog.test.mjs',
};
const allowed = [...Object.keys(sources), 'lib/firestoreUtils.js'];
const hash = bytes => bytes == null ? null : createHash('sha256').update(bytes).digest('hex');
async function readMaybe(file) {
  try { return await fs.readFile(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Cambió la estructura de firestoreUtils; no se parchea automáticamente.');
  return source.replace(before, after);
}
function strictCatalog(bytes) {
  let source = bytes.toString('utf8');
  source = replaceOnce(source, 'export async function consultarZonasDisponibles() {', 'export async function consultarZonasDisponibles({ throwOnError = false } = {}) {');
  source = replaceOnce(source, 'export async function consultarPropiedadesPorZona(zona) {', 'export async function consultarPropiedadesPorZona(zona, { throwOnError = false } = {}) {');
  source = replaceOnce(source, 'console.error("[FIRESTORE-UTIL] Error crítico al consultar zonas desde propiedades:", error);', 'console.error("[FIRESTORE-UTIL] Error crítico al consultar zonas desde propiedades:", error);\n    if (throwOnError) throw error;');
  source = replaceOnce(source, 'console.error(`[FIRESTORE-UTIL] Error al consultar propiedades para la zona "${zona}":`, err);', 'console.error(`[FIRESTORE-UTIL] Error al consultar propiedades para la zona "${zona}":`, err);\n    if (throwOnError) throw err;');
  return Buffer.from(source);
}

const action = process.argv[2];
if (!['--prepare', '--apply', '--verify'].includes(action)) throw new Error('Usá --prepare, --apply o --verify.');
if (action === '--prepare') {
  if (await readMaybe(manifestPath)) throw new Error('El paquete ya fue preparado; no se sobrescribe.');
  const entries = [];
  for (const relative of allowed) {
    const before = await readMaybe(path.join(backend, relative));
    const after = relative === 'lib/firestoreUtils.js' ? strictCatalog(before) : await fs.readFile(path.join(workspace, sources[relative]));
    entries.push({ path: relative, before_hash: hash(before), after_hash: hash(after), before, after });
  }
  for (const entry of entries) {
    for (const [folder, bytes] of [['originals', entry.before], ['source', entry.after]]) {
      if (bytes == null) continue;
      const destination = path.join(staging, folder, entry.path);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, bytes, { flag: 'wx' });
    }
  }
  await fs.writeFile(manifestPath, JSON.stringify({ backend, entries: entries.map(({ path, before_hash, after_hash }) => ({ path, before_hash, after_hash })) }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ action: 'prepared', backend, files: entries.map(entry => ({ path: entry.path, created: entry.before == null })) }));
} else {
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  if (manifest.backend !== backend || manifest.entries.length !== allowed.length || manifest.entries.some((entry, index) => entry.path !== allowed[index])) throw new Error('Manifiesto inválido.');
  const entries = [];
  for (const entry of manifest.entries) {
    const source = await fs.readFile(path.join(staging, 'source', entry.path));
    const current = await readMaybe(path.join(backend, entry.path));
    if (hash(source) !== entry.after_hash) throw new Error(`Cambió el paquete de ${entry.path}.`);
    if (hash(current) !== entry.after_hash && (action === '--verify' || hash(current) !== entry.before_hash)) throw new Error(`Cambió ${entry.path}; no se sobrescribe.`);
    entries.push({ ...entry, source, unchanged: hash(current) === entry.after_hash });
  }
  if (action === '--apply') {
    for (const entry of entries.filter(entry => !entry.unchanged)) {
      const destination = path.resolve(backend, entry.path);
      if (!destination.startsWith(backend + path.sep)) throw new Error('Destino fuera del backend.');
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, entry.source);
    }
  }
  console.log(JSON.stringify({ action: action.slice(2), backend, files: entries.map(({ path, unchanged }) => ({ path, unchanged })) }));
}
