import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kind = process.argv[2];
if (!['chatbot', 'studio'].includes(kind)) throw new Error('Elegí chatbot o studio.');
const revision = process.argv[3] || 'v1';
if (!/^v[1-9]\d*$/u.test(revision)) throw new Error('Revisión de paquete inválida.');
const packageName = `connected-reservation-whatsapp-inbox-${kind}-20261123-${revision}`;
const directory = path.join(workspace, '.vercel', packageName);
const release = path.join(workspace, '.integration-staging/whatsapp-inbox-20261123');
const cli = path.join(process.env.APPDATA, 'npm/node_modules/vercel/dist/index.js');
const manifest = JSON.parse(await fs.readFile(path.join(workspace, '.vercel', `${packageName}-manifest.json`), 'utf8'));
const project = JSON.parse(await fs.readFile(path.join(directory, '.vercel/project.json'), 'utf8'));
const alias = kind === 'chatbot' ? 'viproomertest5.vercel.app' : 'dashboard-firebase-wine.vercel.app';
const outputName = revision === 'v1' ? kind : `${kind}-${revision}`;
const receiptPath = path.join(release, `${outputName}-release.json`);
const sha = bytes => createHash('sha1').update(bytes).digest('hex');
async function run(args) {
  const child = spawn(process.execPath, [cli, ...args, '--no-color', '--non-interactive'], { cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = [], err = [];
  child.stdout.on('data', data => out.push(data)); child.stderr.on('data', data => err.push(data));
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  return { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') };
}
const parse = text => { try { return JSON.parse(text); } catch { const start = text.indexOf('{'), end = text.lastIndexOf('}'); if (start < 0 || end < start) throw new Error('Respuesta Vercel inesperada.'); return JSON.parse(text.slice(start, end + 1)); } };
async function api(route) {
  const result = await run(['api', `${route}${route.includes('?') ? '&' : '?'}teamId=${project.orgId}`, '--raw']);
  if (result.code) throw new Error('No se pudo consultar Vercel.');
  return parse(result.stdout);
}
async function verifyPackage() {
  for (const file of manifest.hashes) {
    const full = path.resolve(directory, file.path);
    if (!full.startsWith(directory + path.sep) || sha(await fs.readFile(full)) !== file.sha1) throw new Error(`Cambió el paquete revisado: ${file.path}`);
  }
}
const flatten = (nodes, prefix = '') => (nodes || []).flatMap(node => {
  const relative = prefix ? `${prefix}/${node.name}` : node.name;
  return node.type === 'directory' ? flatten(node.children, relative) : [{ path: relative, sha1: node.uid }];
});
const result = { kind, alias, baseline: manifest.baselineDeployment, startedAt: new Date().toISOString(), success: false };
const save = () => fs.writeFile(receiptPath, JSON.stringify(result, null, 2));
try {
  await verifyPackage();
  const current = await api(`/v4/aliases/${alias}`);
  if (current.projectId !== project.projectId || current.deployment?.id !== manifest.baselineDeployment) throw new Error('Cambió la publicación vigente; prepará un paquete nuevo.');
  const privacy = JSON.parse(await fs.readFile(path.join(release, 'reglas-inbox-publicadas.json'), 'utf8'));
  if (privacy.published !== true) throw new Error('La privacidad del historial debe estar publicada primero.');
  if (kind === 'chatbot') {
    // This feature flag contains no secret and does not change bot/knowledge modes.
    const env = await run(['env', 'add', 'WHATSAPP_CONVERSATIONS_ENABLED', 'production', '--value', 'true', '--no-sensitive', '--force', '--yes']);
    if (env.code) throw new Error('No se pudo activar el archivo de conversaciones en Vercel.');
    result.historyEnabled = true;
  }
  await save();
  const deployment = await run(['deploy', '--prod', '--yes', '--format=json', '--logs']);
  await fs.writeFile(path.join(release, `${outputName}-build.log`), deployment.stderr.replace(/\bsk-[A-Za-z0-9_-]+/gu, '[REDACTED]').replace(/(Authorization:\s*Bearer\s+)\S+/giu, '$1[REDACTED]'));
  result.exitCode = deployment.code;
  if (deployment.code) throw new Error('Falló el despliegue; revisá el registro del build.');
  const raw = parse(deployment.stdout), info = raw.deployment || raw;
  result.deploymentId = info.id || info.uid;
  result.url = info.url ? `https://${info.url.replace(/^https?:\/\//u, '')}` : null;
  await save();
  const inspected = await run(['inspect', result.deploymentId || result.url, '--format=json', '--wait', '--timeout', '3m']);
  if (inspected.code) throw new Error('No se pudo confirmar el estado del despliegue.');
  const inspection = parse(inspected.stdout), ready = inspection.deployment || inspection;
  result.deploymentId = ready.id || ready.uid || result.deploymentId;
  result.readyState = ready.readyState || ready.state;
  if (result.readyState !== 'READY') throw new Error('El despliegue todavía no está listo.');
  const binding = await api(`/v4/aliases/${alias}`);
  if (binding.projectId !== project.projectId || binding.deployment?.id !== result.deploymentId) throw new Error('El dominio no coincide con el despliegue nuevo.');
  const tree = await api(`/v6/deployments/${result.deploymentId}/files`);
  const remote = flatten(tree.find(node => node.name === 'src')?.children);
  result.sourceCount = remote.length;
  result.sourceVerified = remote.length === manifest.hashes.length && manifest.hashes.every(file => remote.some(row => row.path === file.path && row.sha1 === file.sha1));
  if (!result.sourceVerified) throw new Error('Las fuentes publicadas no coinciden con el paquete.');
  result.success = true; result.completedAt = new Date().toISOString();
  await save(); console.log(JSON.stringify(result));
} catch (error) {
  result.error = error.message; await save(); console.error(JSON.stringify(result)); process.exitCode = 1;
}
