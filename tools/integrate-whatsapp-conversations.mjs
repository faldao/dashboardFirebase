import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const staging = path.join(workspace, '.integration-staging/whatsapp-inbox-20261123');
const backend = path.resolve(workspace, '../ViproomerChatbotBackend');
const sha = value => createHash('sha256').update(value).digest('hex');
const paths = [
  'api/whatsappWebhook.mjs', 'api/whatsappConversations.mjs',
  'lib/whatsapp-inbox/store.mjs', 'lib/whatsapp-inbox/service.mjs', 'lib/whatsapp-inbox/endpoint.mjs', 'lib/whatsapp-inbox/runtime.mjs',
  'lib/knowledge/runtime.mjs', 'lib/knowledge/whatsapp-delivery.mjs', 'lib/knowledge/host-clarification.mjs', 'lib/knowledge/outbox.mjs',
  'test/whatsapp-inbox.test.mjs', 'test/whatsapp-inbox-webhook.test.mjs', 'test/whatsapp-inbox-async.test.mjs',
  'test/helpers/whatsapp-inbox-firestore.mjs', 'test/helpers/inbox-firestore.mjs',
];
const mode = process.argv[2];
if (!['--prepare', '--apply', '--verify'].includes(mode)) throw new Error('Elegí --prepare, --apply o --verify.');
const baseline = JSON.parse(await fs.readFile(path.join(staging, 'baseline.json'), 'utf8'));
const manifestPath = path.join(staging, 'integration-manifest.json');
const read = async file => { try { return await fs.readFile(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
if (mode === '--prepare') {
  const entries = [];
  for (const relative of paths) {
    const source = await fs.readFile(path.join(staging, 'backend', relative));
    const previous = await read(path.join(backend, relative));
    if ((previous ? sha(previous) : null) !== (baseline[relative] || null)) throw new Error(`Cambió la fuente anterior de ${relative}; revisá antes de integrar.`);
    entries.push({ path: relative, before: previous ? sha(previous) : null, after: sha(source) });
  }
  await fs.writeFile(manifestPath, JSON.stringify({ backend, entries }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ prepared: true, files: entries.length }));
} else {
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  if (manifest.backend !== backend || manifest.entries.length !== paths.length) throw new Error('Manifiesto inesperado.');
  const edits = [];
  for (const entry of manifest.entries) {
    if (!paths.includes(entry.path)) throw new Error('Ruta no autorizada.');
    const target = path.resolve(backend, entry.path);
    if (!target.startsWith(backend + path.sep)) throw new Error('Destino fuera del backend.');
    const source = await fs.readFile(path.join(staging, 'backend', entry.path));
    if (sha(source) !== entry.after) throw new Error(`Cambió el resultado revisado: ${entry.path}`);
    const previous = await read(target);
    if (mode === '--verify') { if (!previous || sha(previous) !== entry.after) throw new Error(`No coincide la integración: ${entry.path}`); }
    else {
      if ((previous ? sha(previous) : null) !== entry.before) throw new Error(`Otra sesión modificó ${entry.path}`);
      edits.push({ target, source, previous, relative: entry.path });
    }
  }
  for (const edit of edits) {
    if (edit.previous) {
      const backup = path.join(staging, 'originals/backend', edit.relative);
      await fs.mkdir(path.dirname(backup), { recursive: true });
      await fs.writeFile(backup, edit.previous, { flag: 'wx' });
    }
  }
  for (const edit of edits) { await fs.mkdir(path.dirname(edit.target), { recursive: true }); await fs.writeFile(edit.target, edit.source); }
  console.log(JSON.stringify({ applied: mode === '--apply', verified: mode === '--verify', files: paths.length }));
}
