import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { cert } from 'firebase-admin/app';
import { getExistingFirebaseCliAccessToken } from '../.integration-staging/firebase-cli-read-token.mjs';

const PROJECT = 'chatbot-viproomer';
const COLLECTIONS = ['whatsapp_conversations', 'whatsapp_message_deliveries', 'whatsapp_reservation_sessions'];
const RELEASE = `projects/${PROJECT}/releases/cloud.firestore`;
const planUrl = new URL('../.integration-staging/whatsapp-inbox-20261123/reglas-inbox.json', import.meta.url);
const receiptUrl = new URL('reglas-inbox-publicadas.json', planUrl);
const mode = process.argv[2];
const hash = value => createHash('sha256').update(value).digest('hex');
if (!['--prepare', '--validate', '--publish', '--verify'].includes(mode)) throw new Error('Acción de reglas inválida.');

let accessToken, credentialKind;
async function authenticate() {
  try {
    accessToken = (await getExistingFirebaseCliAccessToken()).accessToken;
    credentialKind = 'existing_firebase_cli_session';
    return;
  } catch {}
  // The same project-specific local account is already used by the repository's
  // Firestore audit. Keep its key and short-lived access token in memory only.
  try {
    const account = JSON.parse(await fs.readFile('C:/Users/falda/OneDrive/projects/Firebase/chatbot-viproomer-firebase-adminsdk-fbsvc-e1b69ab2a8.json', 'utf8'));
    if (account.project_id !== PROJECT) throw new Error('unexpected project');
    accessToken = (await cert(account).getAccessToken()).access_token;
    if (typeof accessToken !== 'string' || !accessToken) throw new Error('missing token');
    credentialKind = 'existing_project_service_account';
  } catch {
    throw new Error('No se pudo obtener acceso a las reglas con las credenciales existentes de Firebase.');
  }
}
async function api(resource, method = 'GET', body) {
  if (!new RegExp(`^projects/${PROJECT}(?::test|/(?:releases/cloud\\.firestore|rulesets(?:/[A-Za-z0-9-]+)?))$`, 'u').test(resource)) throw new Error('Ruta de reglas fuera de alcance.');
  const response = await fetch(`https://firebaserules.googleapis.com/v1/${resource}`, {
    method, headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000), redirect: 'error',
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`No se pudo verificar reglas (HTTP ${response.status}).`);
  return result;
}
async function current() {
  const publication = await api(RELEASE);
  if (!new RegExp(`^projects/${PROJECT}/rulesets/[A-Za-z0-9-]+$`, 'u').test(publication.rulesetName || '')) throw new Error('Publicación de reglas inesperada.');
  const rules = await api(publication.rulesetName);
  if (rules.source?.files?.length !== 1 || rules.source.files[0].name !== 'firestore.rules') throw new Error('Fuente de reglas inesperada.');
  return { publication, source: rules.source.files[0].content };
}
function proposed(source) {
  if (typeof source !== 'string' || source.length > 100000 || (source.match(/\ballow\b/gu) || []).length !== 1 || !source.includes('match /{collection}/{document=**}')) throw new Error('La estructura de reglas requiere revisión.');
  const grants = [...source.matchAll(/allow read, write: if request\.auth != null[\s\S]*?;/gu)];
  if (grants.length !== 1) throw new Error('Permiso general de reglas no reconocido.');
  const missing = COLLECTIONS.filter(name => !grants[0][0].includes(`collection != '${name}'`));
  if (!missing.length) return source;
  return source.replace(grants[0][0], `${grants[0][0].slice(0, -1)}${missing.map(name => `\n        && collection != '${name}'`).join('')};`);
}
async function test(source) {
  const excluded = [...source.matchAll(/collection != '([^']+)'/gu)].map(match => match[1]);
  const paths = [...new Set([...excluded, ...COLLECTIONS])].flatMap(name => [
    { path: `${name}/prueba_reglas_inbox`, private: excluded.includes(name) },
    { path: `${name}/prueba_reglas_inbox/messages/prueba`, private: excluded.includes(name) },
  ]);
  paths.push({ path: 'configuracion_prompts_IA/prueba_reglas_inbox', private: false });
  const actors = [null, { uid: 'prueba-reglas-operador', token: { firebase: { sign_in_provider: 'password' } } }, { uid: 'prueba-reglas-anonimo', token: { firebase: { sign_in_provider: 'anonymous' } } }];
  const cases = paths.flatMap(target => actors.flatMap(auth => ['get', 'list', 'create', 'update', 'delete'].map(method => ({
    expectation: auth && !target.private ? 'ALLOW' : 'DENY',
    request: { path: `/databases/(default)/documents/${target.path}`, method, auth, time: new Date().toISOString() }, expressionReportLevel: 'NONE',
  }))));
  // Firebase limits the number of test cases per request. Test independent
  // batches without dropping any actor, operation, collection or nested path.
  const batches = [];
  for (let offset = 0; offset < cases.length; offset += 100) batches.push(cases.slice(offset, offset + 100));
  const results = await Promise.allSettled(batches.map(testCases => api(`projects/${PROJECT}:test`, 'POST', { source: { files: [{ name: 'firestore.rules', content: source }] }, testSuite: { testCases } })));
  for (let index = 0; index < results.length; index++) {
    const item = results[index];
    if (item.status === 'rejected') throw item.reason;
    const result = item.value;
    if (result.issues?.some(issue => issue.severity === 'ERROR') || result.testResults?.length !== batches[index].length || result.testResults.some(row => row.state !== 'SUCCESS')) throw new Error('No pasó la verificación de privacidad de conversaciones.');
  }
  return cases.length;
}
async function verifyPlan() {
  const plan = JSON.parse(await fs.readFile(planUrl, 'utf8'));
  if (plan.project !== PROJECT || JSON.stringify(plan.collections) !== JSON.stringify(COLLECTIONS) || hash(plan.original) !== plan.before_sha || proposed(plan.original) !== plan.proposed || hash(plan.proposed) !== plan.after_sha) throw new Error('El plan de privacidad no coincide con las fuentes revisadas.');
  return plan;
}
async function recordPublished(plan, active, counts = {}) {
  if (active.source !== plan.proposed) throw new Error('No coincide la publicación de privacidad.');
  const receipt = { published: true, project: PROJECT, collections: COLLECTIONS, ruleset: active.publication.rulesetName, sha256: plan.after_sha, verified_at: new Date().toISOString(), ...counts };
  await fs.writeFile(receiptUrl, `${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}

try {
  await authenticate();
  if (mode === '--prepare') {
    const active = await current(), next = proposed(active.source);
    const plan = { project: PROJECT, collections: COLLECTIONS, baseline: active.publication, original: active.source, proposed: next, before_sha: hash(active.source), after_sha: hash(next), prepared_at: new Date().toISOString() };
    await fs.mkdir(new URL('.', planUrl), { recursive: true });
    await fs.writeFile(planUrl, `${JSON.stringify(plan, null, 2)}\n`, { flag: 'wx' });
    console.log(JSON.stringify({ prepared: true, project: PROJECT, collections: COLLECTIONS, changed: plan.before_sha !== plan.after_sha, original_ruleset: active.publication.rulesetName, credentialKind }));
  } else {
    const plan = await verifyPlan(), active = await current();
    if (mode === '--verify') {
      if (active.source !== plan.proposed) throw new Error('La privacidad de las conversaciones todavía no está publicada.');
      console.log(JSON.stringify({ verified: true, project: PROJECT, ruleset: active.publication.rulesetName, collections: COLLECTIONS, sha256: plan.after_sha }));
    } else if (mode === '--publish' && active.source === plan.proposed) {
      console.log(JSON.stringify(await recordPublished(plan, active, { already_published: true })));
    } else {
      if (active.publication.rulesetName !== plan.baseline.rulesetName || active.source !== plan.original) throw new Error('Las reglas cambiaron después del respaldo; no se reemplazan.');
      const baselineCases = await test(plan.original), proposedCases = await test(plan.proposed);
      if (mode === '--validate') console.log(JSON.stringify({ validated: true, project: PROJECT, collections: COLLECTIONS, baselineCases, proposedCases, sha256: plan.after_sha, publish: false }));
      else {
        const check = await current();
        if (check.publication.rulesetName !== plan.baseline.rulesetName || check.source !== plan.original) throw new Error('Las reglas cambiaron durante la validación; no se reemplazan.');
        const rules = await api(`projects/${PROJECT}/rulesets`, 'POST', { source: { files: [{ name: 'firestore.rules', content: plan.proposed }] } });
        if (!new RegExp(`^projects/${PROJECT}/rulesets/[A-Za-z0-9-]+$`, 'u').test(rules.name || '')) throw new Error('Ruleset nuevo inesperado.');
        await api(RELEASE, 'PATCH', { release: { name: RELEASE, rulesetName: rules.name } });
        console.log(JSON.stringify(await recordPublished(plan, await current(), { baselineCases, proposedCases })));
      }
    }
  }
} catch (error) {
  console.error(error.message || 'No se pudo preparar la privacidad de las conversaciones.');
  process.exitCode = 1;
}
