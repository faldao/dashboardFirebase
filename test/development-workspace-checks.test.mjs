import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCommandResult } from '../lib/development/commands.mjs';
import { configuration } from '../lib/development/config.mjs';

const optionalWorkspace = { id: 'workspace', script: 'test:workspace', required: false };
const summary = { type: 'test_suites', suite: 'workspace', status: 'not_configured', exitCode: 2, suites: [{ suite: 'workspace', status: 'not_configured', exitCode: 2, label: 'No configurada' }] };
const receipt = value => ({ state: 'failed', exitCode: 2, log: `> npm run test:workspace\n${JSON.stringify(value)}\nnpm error command exited with code 2\n` });

test('only the optional workspace exit2 and explicit runner contract becomes not_configured, retaining its real exit and log', () => {
  const original = receipt(summary), result = checkCommandResult(optionalWorkspace, original);
  assert.equal(result.state, 'not_configured');
  assert.equal(result.label, 'No configurada');
  assert.equal(result.exitCode, 2);
  assert.equal(result.log, original.log);
  assert.notEqual(result.state, 'passed');
  assert.equal(original.state, 'failed', 'the durable receipt is not rewritten');
});

test('required checks, real failures, active receipts, malformed or mismatched summaries cannot be excused as missing workspace', () => {
  for (const [check, value] of [
    [{ ...optionalWorkspace, required: true }, receipt(summary)],
    [{ id: 'tests', script: 'test', required: true }, receipt(summary)],
    [{ ...optionalWorkspace, script: 'test:all' }, receipt(summary)],
    [optionalWorkspace, { ...receipt(summary), exitCode: 1 }],
    [optionalWorkspace, { ...receipt(summary), state: 'running', exitCode: null }],
    [optionalWorkspace, { state: 'failed', exitCode: 2, log: 'No configurada' }],
    [optionalWorkspace, receipt({ ...summary, suite: 'project' })],
    [optionalWorkspace, receipt({ ...summary, type: 'other_process' })],
    [optionalWorkspace, receipt({ ...summary, status: 'failed' })],
    [optionalWorkspace, receipt({ ...summary, exitCode: 1 })],
    [optionalWorkspace, receipt({ ...summary, suites: [{ suite: 'workspace', status: 'failed', exitCode: 2 }] })],
    [optionalWorkspace, receipt({ ...summary, suites: [null] })],
    [optionalWorkspace, receipt({ ...summary, suites: null })],
    [optionalWorkspace, { state: 'failed', exitCode: 2, log: `${JSON.stringify(summary)}\n{"type":"test_suites","status":"failed"}` }],
  ]) assert.equal(checkCommandResult(check, value), value);
});

test('workspace command is discoverable as optional without changing mandatory test/build diagnostics', () => {
  const diagnostics = configuration({});
  assert.equal(diagnostics.commands.tests, 'npm test');
  assert.equal(diagnostics.commands.build, 'npm run build');
  assert.equal(diagnostics.commands.workspace, 'npm run test:workspace');
  assert.deepEqual(diagnostics.optionalChecks, ['workspace']);
});
