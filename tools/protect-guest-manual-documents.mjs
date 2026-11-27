// Only an explicit --publish can create a ruleset or change the release.
// The one permitted source delta is an exclusion for guest_manual_documents.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const PROJECT = 'gestion-reservas-viproomer';
export const COLLECTION = 'guest_manual_documents';
export const RELEASE = `projects/${PROJECT}/releases/cloud.firestore`;
export const POLICY = 'guest-manual-documents-private-v1';
const API = 'https://firebaserules.googleapis.com/v1/';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PLAN = path.join(ROOT, '.integration-staging/areluquen-manual-kb/rules-plan.json');
const SUFFIXES = ['entries', 'versions', 'queries', 'hosts', 'correlations', 'replies', 'events'];
export const EXISTING_PRIVATE = [...SUFFIXES.map(x => `guest_knowledge_${x}`), ...SUFFIXES.map(x => `guest_knowledge_test_${x}`)];
export const sha = value => createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const hashPlan = value => sha(canonical(value));
const fail = message => { throw Object.assign(new Error(message), { publicMessage: message }); };
const rulesetName = value => typeof value === 'string' && new RegExp(`^projects/${PROJECT}/rulesets/[A-Za-z0-9-]+$`, 'u').test(value);

export function proposedRules(original) {
  if (typeof original !== 'string' || original.length > 100000 || (original.match(/\ballow\b/gu) || []).length !== 1 || (original.match(/match \/\{collection\}\/\{document=\*\*\}/gu) || []).length !== 1 || !original.includes('allow read, write: if request.auth != null')) fail('Las reglas vigentes no tienen el wildcard único revisado.');
  const exclusions = [...original.matchAll(/collection != '([^']+)'/gu)].map(match => match[1]);
  if (exclusions.length !== 14 || new Set(exclusions).size !== 14 || EXISTING_PRIVATE.some(name => !exclusions.includes(name))) fail('La base de reglas no coincide con las catorce exclusiones existentes.');
  const tail = "        && collection != 'guest_knowledge_test_events';";
  if (original.split(tail).length !== 2) fail('No se identificó una única cola del wildcard revisado.');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  return original.replace(tail, `        && collection != 'guest_knowledge_test_events'${eol}        && collection != '${COLLECTION}';`);
}

export function validatePlan(plan) {
  if (plan?.policy !== POLICY || plan.project !== PROJECT || plan.collection !== COLLECTION || plan.release !== RELEASE || !rulesetName(plan.baseline?.ruleset_name) || plan.baseline?.release?.name !== RELEASE || plan.baseline.release.rulesetName !== plan.baseline.ruleset_name || typeof plan.baseline.release.updateTime !== 'string') fail('Plan de privacidad fuera del alcance revisado.');
  if (plan.source_file !== 'firestore.rules' || sha(plan.original) !== plan.original_sha256 || sha(plan.proposed) !== plan.proposed_sha256 || proposedRules(plan.original) !== plan.proposed) fail('El plan fue modificado o incluye otro cambio en las reglas.');
  return plan;
}

export function testCases({ proposed, time = new Date().toISOString() }) {
  const actors = [
    { name: 'unauthenticated', auth: null },
    { name: 'password', auth: { uid: 'manual-rules-test-password', token: { firebase: { sign_in_provider: 'password' } } } },
    { name: 'anonymous', auth: { uid: 'manual-rules-test-anonymous', token: { firebase: { sign_in_provider: 'anonymous' } } } },
  ];
  const targets = [
    { path: `${COLLECTION}/rules_probe`, private: proposed },
    { path: `${COLLECTION}/rules_probe/metadata/nested_probe`, private: proposed },
    ...EXISTING_PRIVATE.map(collection => ({ path: `${collection}/rules_probe`, private: true })),
    { path: 'propiedades/rules_probe', private: false },
    { path: 'propiedades/rules_probe/departamentos/nested_probe', private: false },
    { path: 'reservas/rules_probe', private: false },
  ];
  return targets.flatMap(target => actors.map(actor => ({
    expectation: actor.auth && !target.private ? 'ALLOW' : 'DENY',
    request: { path: `/databases/(default)/documents/${target.path}`, method: 'get', auth: actor.auth, time },
    expressionReportLevel: 'NONE',
  })));
}

export function transport(accessToken, fetchImpl = fetch) {
  return async (name, method = 'GET', body) => {
    if (!new RegExp(`^projects/${PROJECT}(?::test|/(?:releases/cloud\\.firestore|rulesets(?:/[A-Za-z0-9-]+)?))$`, 'u').test(name)) fail('Ruta de reglas fuera del alcance revisado.');
    const read = method === 'GET' && (name === RELEASE || new RegExp(`^projects/${PROJECT}/rulesets/[A-Za-z0-9-]+$`, 'u').test(name));
    const compileOrCreate = method === 'POST' && [ `projects/${PROJECT}:test`, `projects/${PROJECT}/rulesets` ].includes(name);
    const updateRelease = method === 'PATCH' && name === RELEASE;
    if (!read && !compileOrCreate && !updateRelease) fail('Método de reglas fuera del alcance revisado.');
    const response = await fetchImpl(API + name, {
      method, headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(25000),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(), { publicMessage: `La API de reglas rechazó la operación (HTTP ${response.status}, ${data.error?.status || 'request_failed'}).`, httpStatus: response.status });
    return data;
  };
}

async function currentSource(request) {
  const release = await request(RELEASE);
  if (release.name !== RELEASE || !rulesetName(release.rulesetName)) fail('La publicación Firestore no pertenece al proyecto esperado.');
  const ruleset = await request(release.rulesetName);
  if (ruleset.source?.files?.length !== 1 || ruleset.source.files[0].name !== 'firestore.rules' || typeof ruleset.source.files[0].content !== 'string') fail('Se requiere un único archivo de reglas Firestore.');
  return { release, ruleset, content: ruleset.source.files[0].content };
}
async function requireBaseline(plan, request) {
  const current = await currentSource(request);
  if (current.release.rulesetName !== plan.baseline.ruleset_name || current.release.updateTime !== plan.baseline.release.updateTime || sha(current.content) !== plan.original_sha256) fail('Las reglas vigentes cambiaron después de preparar el plan. No se publica.');
  return current;
}
async function validateSources(plan, request) {
  const source = content => ({ files: [{ name: 'firestore.rules', content }] });
  const compile = await request(`projects/${PROJECT}:test`, 'POST', { source: source(plan.proposed), testSuite: { testCases: [] } });
  if ((compile.issues || []).some(issue => issue.severity === 'ERROR')) fail('El compilador rechazó las reglas propuestas.');
  const matrix = [];
  for (const [label, content, proposed] of [['baseline', plan.original, false], ['proposed', plan.proposed, true]]) {
    const cases = testCases({ proposed });
    const result = await request(`projects/${PROJECT}:test`, 'POST', { source: source(content), testSuite: { testCases: cases } });
    if ((result.issues || []).some(issue => issue.severity === 'ERROR') || !Array.isArray(result.testResults) || result.testResults.length !== cases.length || result.testResults.some(test => test.state !== 'SUCCESS')) fail(`La matriz de permisos ${label} no pasó íntegramente.`);
    matrix.push({ source: label, testCases: cases.length, success: result.testResults.length });
  }
  return { validated_at: new Date().toISOString(), compiled: true, issues: compile.issues || [], matrix };
}

async function cli() {
  const [mode, argument] = process.argv.slice(2);
  if (!['--prepare', '--validate', '--publish', '--verify'].includes(mode) || process.argv.length > 4) fail('Usar --prepare|--validate|--publish|--verify [rules-plan.json].');
  const filename = path.resolve(argument || DEFAULT_PLAN);
  const { getExistingFirebaseCliAccessToken } = await import('../.integration-staging/firebase-cli-read-token.mjs');
  const credentials = await getExistingFirebaseCliAccessToken();
  const request = transport(credentials.accessToken);
  if (mode === '--prepare') {
    const current = await currentSource(request);
    const proposed = proposedRules(current.content);
    const plan = { policy: POLICY, project: PROJECT, collection: COLLECTION, release: RELEASE, prepared_at: new Date().toISOString(), source_file: 'firestore.rules', baseline: { ruleset_name: current.release.rulesetName, release: current.release, ruleset_created_at: current.ruleset.createTime }, original_sha256: sha(current.content), proposed_sha256: sha(proposed), original: current.content, proposed };
    validatePlan(plan);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, JSON.stringify(plan, null, 2), { flag: 'wx' });
    await fs.writeFile(path.join(path.dirname(filename), 'firestore-manuals-original.rules'), plan.original, { flag: 'wx' });
    await fs.writeFile(path.join(path.dirname(filename), 'firestore-manuals-proposed.rules'), plan.proposed, { flag: 'wx' });
    console.log(JSON.stringify({ prepared: true, project: PROJECT, plan: filename, currentRuleset: plan.baseline.ruleset_name, originalSha256: plan.original_sha256, proposedSha256: plan.proposed_sha256, addedCollection: COLLECTION }));
    return;
  }
  const plan = validatePlan(JSON.parse(await fs.readFile(filename, 'utf8')));
  if (mode === '--verify') {
    const current = await currentSource(request);
    if (sha(current.content) !== plan.proposed_sha256 || current.content !== plan.proposed) fail('Las reglas propuestas todavía no son la publicación vigente.');
    console.log(JSON.stringify({ verified: true, project: PROJECT, currentRuleset: current.release.rulesetName, proposedSha256: plan.proposed_sha256, updateTime: current.release.updateTime }));
    return;
  }
  await requireBaseline(plan, request);
  const validation = await validateSources(plan, request);
  await fs.writeFile(`${filename}.validation.json`, JSON.stringify({ plan_sha256: hashPlan(plan), ...validation }, null, 2));
  if (mode === '--validate') {
    console.log(JSON.stringify({ validated: true, project: PROJECT, compiled: true, matrix: validation.matrix, noPublication: true }));
    return;
  }
  // Explicit publication branch. No changes are made by prepare/validate/verify.
  const created = await request(`projects/${PROJECT}/rulesets`, 'POST', { source: { files: [{ name: 'firestore.rules', content: plan.proposed }] } });
  if (!rulesetName(created.name)) fail('La referencia del nuevo ruleset no es válida. No se actualiza la publicación.');
  const stored = await request(created.name);
  if (stored.source?.files?.length !== 1 || stored.source.files[0].name !== 'firestore.rules' || sha(stored.source.files[0].content) !== plan.proposed_sha256) fail('El ruleset creado no coincide con el plan. No se actualiza la publicación.');
  await requireBaseline(plan, request);
  await request(RELEASE, 'PATCH', { release: { name: RELEASE, rulesetName: created.name } });
  const current = await currentSource(request);
  if (current.release.rulesetName !== created.name || sha(current.content) !== plan.proposed_sha256) fail('La verificación posterior no coincide con el ruleset revisado.');
  const receipt = { published_at: new Date().toISOString(), plan_sha256: hashPlan(plan), previous_ruleset: plan.baseline.ruleset_name, current_ruleset: created.name, source_sha256: plan.proposed_sha256, release_update_time: current.release.updateTime };
  await fs.writeFile(`${filename}.receipt.json`, JSON.stringify(receipt, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ published: true, project: PROJECT, ...receipt }));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli().catch(error => {
  console.error(JSON.stringify({ failed: true, error: error.publicMessage || 'No se pudo completar la operación; no se muestran credenciales.' })); process.exitCode = 1;
});
