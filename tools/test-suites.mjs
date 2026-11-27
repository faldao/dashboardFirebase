import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WORKSPACE_TESTS = Object.freeze([
  'areluquen-manuals-connected', 'consultas-simple-connected', 'conversation-property-scope',
  'guest-checkin-without-unit-connected', 'guest-profile-conversation-connected',
  'reservation-future-connected', 'reservation-name-date-connected',
  'reservation-simple-connected', 'simple-conversation-connected',
].map(name => `test/${name}.test.mjs`).sort());

export const WORKSPACE_DEPENDENCIES = Object.freeze({
  'dashboard-hosts': Object.freeze([
    'lib/integrations/guest-assistance.js',
    'lib/integrations/reservation-search.js',
    'test/helpers/knowledge-fixture.mjs',
  ]),
  ViproomerChatbotBackend: Object.freeze([
    'lib/conversacion-simple/buscar-service.mjs',
    'lib/conversacion-simple/consultas-service.mjs',
    'lib/conversacion-simple/futuro-service.mjs',
    'lib/conversacion-simple/modificar-service.mjs',
    'lib/conversacion-simple/service.mjs',
    'lib/conversation/guest-profile.mjs',
    'lib/guest-assistance/model.mjs',
    'lib/guest-assistance/service.mjs',
    'lib/reservation-identification/guest-service.mjs',
    'lib/reservation-identification/service.mjs',
  ]),
});

export async function buildSuitePlan({ rootDirectory = ROOT, fs: io = fs } = {}) {
  const root = path.resolve(rootDirectory);
  const entries = await io.readdir(path.join(root, 'test'), { withFileTypes: true });
  const files = entries.filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs')).map(entry => `test/${entry.name}`).sort();
  const workspace = new Set(WORKSPACE_TESTS);
  return { rootDirectory: root, project: files.filter(file => !workspace.has(file)), workspace: [...WORKSPACE_TESTS] };
}

// A small lexical scan, not code execution. Quoted fixture text and comments do
// not become imports. Only literal imports/re-exports and new URL are inspected.
function tokens(source) {
  const result = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/u.test(char)) { index++; continue; }
    if (source.startsWith('//', index)) { index = source.indexOf('\n', index); if (index < 0) break; continue; }
    if (source.startsWith('/*', index)) { const end = source.indexOf('*/', index + 2); index = end < 0 ? source.length : end + 2; continue; }
    if (['"', "'", '`'].includes(char)) {
      const quote = char; let value = ''; index++;
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\\' && index + 1 < source.length) { value += source[index + 1]; index += 2; }
        else value += source[index++];
      }
      index++; result.push({ type: 'string', value }); continue;
    }
    const identifier = source.slice(index).match(/^[A-Za-z_$][\w$]*/u);
    if (identifier) { result.push({ type: 'word', value: identifier[0] }); index += identifier[0].length; continue; }
    result.push({ type: 'punctuation', value: char }); index++;
  }
  return result;
}

function literalReferences(source) {
  const list = tokens(source), result = [];
  for (let index = 0; index < list.length; index++) {
    const token = list[index];
    if (token.type !== 'word') continue;
    if (token.value === 'import' && list[index + 1]?.type === 'string') result.push({ kind: 'import', specifier: list[index + 1].value, local: true });
    else if (token.value === 'import' && list[index + 1]?.value === '(' && list[index + 2]?.type === 'string') result.push({ kind: 'dynamic_import', specifier: list[index + 2].value, local: true });
    else if (['import', 'export'].includes(token.value) && list[index + 1]?.value !== '.' && list[index + 1]?.value !== '(') {
      for (let cursor = index + 1; cursor < Math.min(list.length, index + 200); cursor++) {
        if (list[cursor].value === ';') break;
        if (list[cursor].type === 'word' && list[cursor].value === 'from' && list[cursor + 1]?.type === 'string') { result.push({ kind: 'import', specifier: list[cursor + 1].value, local: true }); break; }
      }
    } else if (token.value === 'new' && list[index + 1]?.value === 'URL' && list[index + 2]?.value === '(' && list[index + 3]?.type === 'string') {
      const base = list.slice(index + 5, index + 10).map(item => item.value).join('');
      result.push({ kind: 'url', specifier: list[index + 3].value, local: base === 'import.meta.url' });
    }
  }
  return result;
}

function forbiddenReference(reference, filename, root) {
  const normalized = reference.specifier.replaceAll('\\', '/');
  if (/(?:^|\/)(?:\.integration-staging|ViproomerChatbotBackend|dashboard-hosts)(?:\/|$)/iu.test(normalized)) return 'sibling_or_staging_reference';
  let resolved;
  if (normalized.startsWith('file:')) { try { resolved = fileURLToPath(normalized); } catch { return 'invalid_file_url'; } }
  else if (reference.local && normalized.startsWith('.')) resolved = path.resolve(path.dirname(filename), normalized);
  else if (reference.local && path.isAbsolute(normalized)) resolved = path.resolve(normalized);
  if (resolved) {
    const relative = path.relative(root, resolved);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return 'outside_project_reference';
  }
  return null;
}

export async function scanProjectImports(files, { rootDirectory = ROOT, fs: io = fs } = {}) {
  const root = path.resolve(rootDirectory), issues = [], queue = [...files], seen = new Set();
  for (let index = 0; index < queue.length; index++) {
    const file = queue[index];
    if (seen.has(file)) continue;
    seen.add(file);
    const filename = path.resolve(root, file), source = await io.readFile(filename, 'utf8');
    for (const reference of literalReferences(source)) {
      const reason = forbiddenReference(reference, filename, root);
      if (reason) issues.push({ file, kind: reference.kind, specifier: reference.specifier, reason });
      // Only eager imports of local test helpers form this additional closure.
      // Do not traverse application/CLI modules or execute any imported code.
      else if (reference.kind === 'import' && reference.specifier.startsWith('.')) {
        const target = path.resolve(path.dirname(filename), reference.specifier), relative = path.relative(root, target).split(path.sep).join('/');
        if (relative.startsWith('test/') && /\.(?:mjs|js)$/u.test(relative) && !seen.has(relative)) queue.push(relative);
      }
    }
  }
  return { status: issues.length ? 'invalid' : 'ready', issues };
}

export async function preflightWorkspace(plan, { fs: io = fs } = {}) {
  const checks = [
    ...plan.workspace.map(file => ({ path: path.resolve(plan.rootDirectory, file), kind: 'test' })),
    ...Object.entries(WORKSPACE_DEPENDENCIES).flatMap(([repository, files]) => [
      { path: path.resolve(plan.rootDirectory, '..', repository), kind: 'directory' },
      ...files.map(file => ({ path: path.resolve(plan.rootDirectory, '..', repository, file), kind: 'entry' })),
    ]),
  ];
  const results = await Promise.all(checks.map(async check => {
    try { const stat = await io.stat(check.path); if (check.kind === 'directory' ? stat.isDirectory() : stat.isFile()) return null; } catch {}
    return check;
  }));
  const missing = results.filter(Boolean);
  return { status: missing.length ? 'not_configured' : 'ready', label: missing.length ? 'No configurada' : 'Configurada', missing };
}

async function execute(files, rootDirectory, spawnImpl, stdout, stderr) {
  return new Promise(resolve => {
    let child;
    try { child = spawnImpl(process.execPath, ['--test', ...files], { cwd: rootDirectory, shell: false, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch { resolve({ status: 'failed', exitCode: 1, reason: 'test_process_start_failed' }); return; }
    child.stdout?.on('data', chunk => stdout.write(chunk));
    child.stderr?.on('data', chunk => stderr.write(chunk));
    child.once('error', () => resolve({ status: 'failed', exitCode: 1, reason: 'test_process_start_failed' }));
    child.once('close', (code, signal) => { const exitCode = Number.isInteger(code) && code >= 0 ? code : 1; resolve({ status: exitCode === 0 ? 'passed' : 'failed', exitCode, ...(signal ? { signal } : {}) }); });
  });
}

export async function runTestSuites(mode = 'project', { rootDirectory = ROOT, fs: io = fs, spawn: spawnImpl = spawn, stdout = process.stdout, stderr = process.stderr } = {}) {
  const emit = value => stdout.write(JSON.stringify(value) + '\n');
  if (!['project', 'workspace', 'all'].includes(mode)) { const result = { type: 'test_suites', suite: mode, status: 'invalid', exitCode: 2, usage: 'node tools/test-suites.mjs project|workspace|all' }; emit(result); return result; }
  let plan;
  try { plan = await buildSuitePlan({ rootDirectory, fs: io }); }
  catch { const result = { type: 'test_suites', suite: mode, status: 'not_configured', label: 'No configurada', exitCode: 2, reason: 'test_directory_unavailable' }; emit(result); return result; }
  const suites = [];
  for (const suite of mode === 'all' ? ['project', 'workspace'] : [mode]) {
    let result;
    if (suite === 'workspace') {
      const preflight = await preflightWorkspace(plan, { fs: io });
      if (preflight.status !== 'ready') result = { ...preflight, exitCode: 2 };
    } else {
      try { const scan = await scanProjectImports(plan.project, { rootDirectory: plan.rootDirectory, fs: io }); if (scan.status !== 'ready') result = { status: 'invalid', exitCode: 2, reason: 'project_suite_not_portable', issues: scan.issues }; }
      catch { result = { status: 'not_configured', label: 'No configurada', exitCode: 2, reason: 'project_test_unreadable' }; }
      if (!result && !plan.project.length) result = { status: 'not_configured', label: 'No configurada', exitCode: 2, reason: 'project_suite_empty' };
    }
    if (!result) result = await execute(plan[suite], plan.rootDirectory, spawnImpl, stdout, stderr);
    const entry = { type: 'test_suite', suite, files: plan[suite].length, ...result };
    suites.push(entry); emit(entry);
  }
  const exitCode = suites.find(suite => suite.exitCode !== 0)?.exitCode ?? 0;
  const result = { type: 'test_suites', suite: mode, status: exitCode === 0 ? 'passed' : suites.some(suite => ['failed', 'invalid'].includes(suite.status)) ? 'failed' : 'not_configured', exitCode, suites };
  emit(result); return result;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = await runTestSuites(process.argv.length <= 3 ? process.argv[2] ?? 'project' : 'invalid');
  process.exitCode = result.exitCode;
}
