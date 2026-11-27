import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { buildSuitePlan, preflightWorkspace, runTestSuites, scanProjectImports, WORKSPACE_DEPENDENCIES, WORKSPACE_TESTS } from '../tools/test-suites.mjs';

function fixture({ projectFiles = ['z-last.test.mjs', 'a-first.test.mjs'], missing = [], exitCodes = [] } = {}) {
  const rootDirectory = path.resolve('synthetic fixture with spaces');
  const sources = new Map(projectFiles.map(name => [`test/${name}`, "import test from 'node:test';\n"]));
  const calls = [], output = [];
  const absent = new Set(missing.map(filename => path.resolve(rootDirectory, filename)));
  const fs = {
    async readdir(filename) {
      assert.equal(filename, path.join(rootDirectory, 'test'));
      return [...WORKSPACE_TESTS.map(file => path.basename(file)), ...projectFiles, 'helper.mjs', 'nested.test.mjs'].map(name => ({ name, isFile: () => name !== 'nested.test.mjs' }));
    },
    async readFile(filename) {
      const relative = path.relative(rootDirectory, filename).split(path.sep).join('/');
      assert.ok(sources.has(relative), `unexpected project source read: ${relative}`);
      return sources.get(relative);
    },
    async stat(filename) {
      calls.push({ type: 'stat', filename });
      if (absent.has(filename)) throw Object.assign(new Error('Missing synthetic dependency'), { code: 'ENOENT' });
      const directory = Object.keys(WORKSPACE_DEPENDENCIES).some(name => filename === path.resolve(rootDirectory, '..', name));
      return { isFile: () => !directory, isDirectory: () => directory };
    },
  };
  const spawn = (command, args, options) => {
    calls.push({ type: 'spawn', command, args, options });
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const code = exitCodes.shift() ?? 0;
    queueMicrotask(() => { child.stdout.emit('data', 'synthetic test output\n'); child.emit('close', code, null); });
    return child;
  };
  return { rootDirectory, fs, spawn, stdout: { write: value => output.push(String(value)) }, stderr: { write: value => output.push(String(value)) }, calls, output, sources };
}

test('project discovery includes every top-level test except the explicit nine workspace contracts and sorts argv', async () => {
  const app = fixture(), plan = await buildSuitePlan(app);
  assert.deepEqual(plan.project, ['test/a-first.test.mjs', 'test/z-last.test.mjs']);
  assert.equal(plan.workspace.length, 9);
  assert.deepEqual(plan.workspace, [...WORKSPACE_TESTS]);
  const result = await runTestSuites('project', app);
  assert.equal(result.exitCode, 0);
  assert.equal(result.suite, 'project');
  assert.equal(result.suites.length, 1);
  const invocation = app.calls.find(call => call.type === 'spawn');
  assert.equal(invocation.command, process.execPath);
  assert.deepEqual(invocation.args, ['--test', 'test/a-first.test.mjs', 'test/z-last.test.mjs']);
  assert.equal(invocation.options.cwd, app.rootDirectory);
  assert.equal(invocation.options.shell, false);
  assert.equal(app.calls.some(call => call.type === 'stat'), false, 'portable project tests do not require siblings');
});

test('workspace preflight lists exact missing directories and entry files and fails before any test import/process', async () => {
  const app = fixture({ missing: ['../dashboard-hosts', '../ViproomerChatbotBackend/lib/conversacion-simple/consultas-service.mjs'] });
  const plan = await buildSuitePlan(app), preflight = await preflightWorkspace(plan, app);
  assert.equal(preflight.status, 'not_configured');
  assert.equal(preflight.label, 'No configurada');
  assert.deepEqual(preflight.missing.map(item => item.path).sort(), ['../dashboard-hosts', '../ViproomerChatbotBackend/lib/conversacion-simple/consultas-service.mjs'].map(file => path.resolve(app.rootDirectory, file)).sort());
  const result = await runTestSuites('workspace', app);
  assert.equal(result.exitCode, 2);
  assert.equal(result.status, 'not_configured');
  assert.equal(app.calls.some(call => call.type === 'spawn'), false);
  assert.equal(app.output.some(line => line.includes('"label":"No configurada"')), true);
  assert.equal(app.output.some(line => line.includes('"status":"passed"')), false);
});

test('configured workspace launches all nine explicit test files after checking dependencies', async () => {
  const app = fixture(), result = await runTestSuites('workspace', app);
  assert.equal(result.exitCode, 0);
  const invocation = app.calls.find(call => call.type === 'spawn');
  assert.deepEqual(invocation.args, ['--test', ...WORKSPACE_TESTS]);
  assert.ok(app.calls.findIndex(call => call.type === 'spawn') > 13);
});

test('all runs both suites and preserves a project failure alongside an unconfigured workspace', async () => {
  const app = fixture({ missing: ['../dashboard-hosts'], exitCodes: [7] });
  const result = await runTestSuites('all', app);
  assert.equal(result.exitCode, 7);
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.suites.map(suite => [suite.suite, suite.status, suite.exitCode]), [['project', 'failed', 7], ['workspace', 'not_configured', 2]]);
  assert.equal(app.calls.filter(call => call.type === 'spawn').length, 1);
});

test('all preserves a workspace test failure and never labels project-only execution as all', async () => {
  const app = fixture({ exitCodes: [0, 5] }), result = await runTestSuites('all', app);
  assert.equal(result.exitCode, 5);
  assert.deepEqual(result.suites.map(suite => suite.exitCode), [0, 5]);
  assert.equal(app.calls.filter(call => call.type === 'spawn').length, 2);
});

test('portable guard rejects literal static/dynamic imports, exports and file URLs into sibling/staging paths', async () => {
  const app = fixture({ projectFiles: ['guard.test.mjs'] });
  const sibling = ['..', '..', 'ViproomerChatbotBackend', 'lib', 'x.mjs'].join('/');
  const stage = ['..', '.integration-staging', 'example', 'x.mjs'].join('/');
  const samples = [
    `import {value} from '${sibling}';`,
    `const x=await import('${sibling}');`,
    `export {value} from '${stage}';`,
    `const fixture=new URL('${stage}',import.meta.url);`,
    `import value from '../../other-project/value.mjs';`,
    `const fixture=new URL('file:///unowned-repository/data.json');`,
  ];
  for (const source of samples) {
    app.sources.set('test/guard.test.mjs', source);
    const scan = await scanProjectImports(['test/guard.test.mjs'], app);
    assert.equal(scan.status, 'invalid', source);
    assert.ok(scan.issues.length);
  }
  const result = await runTestSuites('project', app);
  assert.equal(result.exitCode, 2);
  assert.equal(result.suites[0].reason, 'project_suite_not_portable');
  assert.equal(app.calls.some(call => call.type === 'spawn'), false);
});

test('guard ignores quoted fixture text/comments and permits project files, node imports and normal web URLs', async () => {
  const app = fixture({ projectFiles: ['guard.test.mjs'] });
  app.sources.set('test/helpers/fixture.mjs', 'export const fixture = {};');
  const stage = ['..', '.integration-staging', 'example', 'x.mjs'].join('/');
  app.sources.set('test/guard.test.mjs', `
    import fs from 'node:fs/promises';
    import {fixture} from './helpers/fixture.mjs';
    const module=await import('../lib/studio/example.mjs');
    const fixture=new URL('./fixtures/data.json',import.meta.url);
    const endpoint=new URL('/api/example','https://example.test');
    const text=${JSON.stringify(`import '${stage}';`)};
    // import '${stage}';
    /* new URL('${stage}',import.meta.url); */
  `);
  const result = await scanProjectImports(['test/guard.test.mjs'], app);
  assert.deepEqual(result, { status: 'ready', issues: [] });
});

test('guard follows eager test helpers without loading CLI/application modules or executing deferred imports', async () => {
  const app = fixture({ projectFiles: ['guard.test.mjs'] });
  const stage = ['..', '..', '.integration-staging', 'example', 'x.mjs'].join('/');
  app.sources.set('test/guard.test.mjs', "import {fixture} from './helpers/fixture.mjs'; import tool from '../tools/credential-cli.mjs';");
  app.sources.set('test/helpers/fixture.mjs', `export {fixture} from '${stage}';`);
  const blocked = await scanProjectImports(['test/guard.test.mjs'], app);
  assert.equal(blocked.status, 'invalid');
  assert.equal(blocked.issues[0].file, 'test/helpers/fixture.mjs');
  app.sources.set('test/helpers/fixture.mjs', "export const load = () => import('./deferred-cli.mjs');");
  assert.deepEqual(await scanProjectImports(['test/guard.test.mjs'], app), { status: 'ready', issues: [] });
});

test('empty project selection, missing tests and invalid CLI scope cannot produce a passing run', async () => {
  const empty = fixture({ projectFiles: [] });
  assert.equal((await runTestSuites('project', empty)).exitCode, 2);
  assert.equal(empty.calls.some(call => call.type === 'spawn'), false);
  const missing = fixture({ missing: [WORKSPACE_TESTS[0]] });
  assert.equal((await runTestSuites('workspace', missing)).exitCode, 2);
  assert.equal(missing.calls.some(call => call.type === 'spawn'), false);
  const invalid = fixture();
  assert.equal((await runTestSuites('drift', invalid)).exitCode, 2);
  assert.equal(invalid.calls.length, 0);
});
