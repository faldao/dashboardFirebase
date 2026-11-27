import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createCommandService } from '../lib/development/commands.mjs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const BOOT = '/proc/sys/kernel/random/boot_id';
const jobPrefix = id => `.git/studio-jobs/${id}`;
const osError = code => Object.assign(new Error(`virtual OS: ${code}`), { code });
class VirtualExit extends Error { constructor(code) { super('virtual process exit'); this.exitCode = code; } }

/** Execute the exact broker programs, not a second implementation of START/POLL/CANCEL.
 * Only the two imports are substituted. Every filesystem operation, child and signal
 * stays in memory; no process.spawn/kill, host files, package command or network runs.
 */
function fixture() {
  const files = new Map([[BOOT, Buffer.from('boot-fixture\n')]]), descriptors = new Map();
  const calls = [], children = [], signals = [], deliveredSignals = [], receipts = [], liveWrappers = new Set(), publicationsObserved = [];
  const hooks = { beforeRename: null, duringTempWrite: null, spawn: null, signal: null };
  let descriptor = 10, nextPid = 100;
  const filePath = value => typeof value === 'number' ? descriptors.get(value)?.path : value;
  const read = name => { if (!files.has(name)) throw osError('ENOENT'); return files.get(name); };
  function observePublished() {
    for (const [name, bytes] of files) if (name.endsWith('.json')) publicationsObserved.push({ name, value: JSON.parse(bytes.toString()) });
  }
  const fs = {
    mkdirSync() {},
    existsSync(name) { return files.has(name); },
    openSync(name, flags) {
      if (flags === 'wx' && files.has(name)) throw osError('EEXIST');
      if (flags === 'r') read(name); else if (!files.has(name)) files.set(name, Buffer.alloc(0));
      const fd = ++descriptor; descriptors.set(fd, { path: name, flags }); return fd;
    },
    writeFileSync(nameOrFd, value) {
      const name = filePath(nameOrFd); if (!name) throw osError('EBADF');
      const bytes = Buffer.from(String(value));
      if (name.includes('.tmp-')) { files.set(name, bytes.subarray(0, Math.floor(bytes.length / 2))); hooks.duringTempWrite?.({ name, bytes }); observePublished(); }
      files.set(name, bytes); observePublished();
    },
    renameSync(before, after) {
      hooks.beforeRename?.({ before, after, value: JSON.parse(read(before).toString()) });
      observePublished(); files.set(after, read(before)); files.delete(before);
      if (after.endsWith('.json')) receipts.push({ path: after, value: JSON.parse(read(after).toString()) });
      observePublished();
    },
    readFileSync(nameOrFd, encoding) { const bytes = read(filePath(nameOrFd)); return encoding ? bytes.toString(encoding) : Buffer.from(bytes); },
    closeSync(fd) { if (!descriptors.delete(fd)) throw osError('EBADF'); },
    fstatSync(fd) { return { size: read(filePath(fd)).length }; },
    readSync(fd, buffer, offset, length, position) { return read(filePath(fd)).copy(buffer, offset, position, position + length); },
  };
  function kill(pid, signal) {
    signals.push({ pid, signal });
    hooks.signal?.(pid, signal);
    if (signal === 0) { if (!liveWrappers.has(pid)) throw osError('ESRCH'); return true; }
    const child = children.find(value => value.pid === -pid && value.alive);
    if (!child) throw osError('ESRCH');
    deliveredSignals.push({ pid, signal });
    if (signal === 'SIGKILL') child.alive = false;
    return true;
  }
  function spawn(command, args, options) {
    const child = new EventEmitter(); child.pid = ++nextPid; child.command = command; child.args = args; child.options = options; child.alive = true;
    child.on('close', () => { child.alive = false; }); children.push(child); hooks.spawn?.(child); return child;
  }
  async function execute(program, argv, { detached = false } = {}) {
    const pid = ++nextPid, events = new EventEmitter(), lines = [];
    const process = { argv: ['virtual-node-eval', ...argv], pid, env: { FIXTURE: 'memory-only' }, on: events.on.bind(events), kill,
      exit(code) { liveWrappers.delete(pid); throw new VirtualExit(code); } };
    // Reject unexpected runtime imports rather than ever loading an OS capability.
    const body = program.replaceAll("await import('node:fs')", '_imports.fs').replaceAll("await import('node:child_process')", '_imports.child_process');
    assert.doesNotMatch(body, /\bimport\s*\(/u, 'the test must not execute an unrecognized runtime import');
    liveWrappers.add(pid);
    let exitCode = detached ? null : 0, stderr = '';
    try { await new AsyncFunction('_imports', 'process', 'console', 'Buffer', body)({ fs, child_process: { spawn } }, process, { log(value) { lines.push(String(value)); } }, Buffer); }
    catch (error) { if (error instanceof VirtualExit) exitCode = error.exitCode; else { exitCode = 1; stderr = error.message; } }
    if (!detached || exitCode !== null) liveWrappers.delete(pid);
    return { cmdId: `virtual-${pid}`, pid, exitCode, stdout: lines.join('\n'), stderr, events };
  }
  const sandbox = { async runCommand(name, request) {
    assert.equal(name, 'virtual-vm'); assert.equal(request.command, 'node');
    assert.deepEqual(request.args.slice(0, 3), ['--input-type=module', '-e', request.args[2]]);
    const record = { request, name }; calls.push(record);
    const result = await execute(request.args[2], request.args.slice(3), request); record.result = result; return result;
  } };
  const service = createCommandService(sandbox, { name: () => 'virtual-vm' }, { timeoutMs: 30000, apiKey: 'fixture-secret-to-hide' });
  return { service, task: { id: 'virtual-task' }, files, descriptors, fs, hooks, calls, children, signals, deliveredSignals, receipts, publicationsObserved, liveWrappers,
    receipt: id => JSON.parse(read(`${jobPrefix(id)}.json`).toString()),
    orphan(id) { liveWrappers.delete(this.receipt(id).pid); },
    boot(value) { files.set(BOOT, Buffer.from(value)); },
  };
}

test('cancellation before START persists a marker and never spawns a package command', async () => {
  const f = fixture(), id = 'cancel-before-start';
  await f.service.cancel(f.task, id); await f.service.start(f.task, id, 'npm', ['test']);
  assert.equal(f.children.length, 0); assert.equal(f.files.has(`${jobPrefix(id)}.cancel`), true);
  assert.equal(f.files.has(`${jobPrefix(id)}.lock`), true);
  assert.equal(f.receipt(id).state, 'failed'); assert.equal(f.receipt(id).exitCode, 130);
  await f.service.start(f.task, id, 'npm', ['test']); assert.equal(f.children.length, 0);
  const result = await f.service.poll(f.task, id); assert.equal(result.state, 'failed'); assert.equal(result.exitCode, 130);
});

test('cancel between spawn and the child PID receipt cannot let the child escape', async () => {
  const f = fixture(), id = 'cancel-before-pid-publication'; let requested, injected = false;
  f.hooks.beforeRename = ({ after, value }) => {
    if (after === `${jobPrefix(id)}.json` && value.childPid && !injected) {
      injected = true; assert.equal(f.receipt(id).childPid, undefined, 'CANCEL reads the earlier wrapper-only receipt');
      requested = f.service.cancel(f.task, id);
      assert.equal(f.files.has(`${jobPrefix(id)}.cancel`), true, 'cancel marker is visible before the child PID is published');
    }
  };
  await f.service.start(f.task, id, 'npm', ['run', 'build']); await requested;
  assert.equal(injected, true); assert.equal(f.children.length, 1);
  assert.deepEqual(f.deliveredSignals, [{ pid: -f.children[0].pid, signal: 'SIGTERM' }]);
  f.children[0].emit('close', null, 'SIGTERM');
  assert.equal((await f.service.poll(f.task, id)).state, 'failed');
});

test('cancel after PID publication signals its child process group without inventing completion', async () => {
  const f = fixture(), id = 'cancel-running';
  await f.service.start(f.task, id, 'node', ['test.mjs']); await f.service.cancel(f.task, id);
  assert.deepEqual(f.deliveredSignals, [{ pid: -f.children[0].pid, signal: 'SIGTERM' }]);
  assert.equal((await f.service.poll(f.task, id)).state, 'running', 'signal delivery is not a terminal command receipt');
  f.children[0].emit('close', 143); const result = await f.service.poll(f.task, id);
  assert.equal(result.state, 'failed'); assert.equal(result.exitCode, 143);
});

test('receipt readers see only complete JSON during temp writes and atomic publication', async () => {
  const f = fixture(), id = 'atomic-receipts', duringWrites = [];
  f.hooks.duringTempWrite = () => {
    const existing = f.files.get(`${jobPrefix(id)}.json`);
    if (existing) duringWrites.push(JSON.parse(existing.toString()));
  };
  await f.service.start(f.task, id, 'npm', ['test']); f.children[0].emit('close', 0);
  assert.deepEqual(f.receipts.map(receipt => receipt.value.state), ['running', 'running', 'passed']);
  assert.ok(duringWrites.length >= 2); assert.ok(f.publicationsObserved.length > 3);
  assert.ok(f.publicationsObserved.every(observation => ['running', 'passed'].includes(observation.value.state)));
  assert.equal(f.receipt(id).exitCode, 0);
  assert.equal([...f.files.keys()].some(name => name.includes('.tmp-')), false);
});

test('retry while running or after completion cannot start a second package command', async () => {
  const f = fixture(), id = 'one-command';
  await f.service.start(f.task, id, 'npm', ['run', 'build']); const first = f.receipt(id);
  await f.service.start(f.task, id, 'npm', ['run', 'build']);
  assert.equal(f.children.length, 1); assert.deepEqual(f.receipt(id), first);
  f.children[0].emit('close', 0); await f.service.start(f.task, id, 'npm', ['run', 'build']);
  assert.equal(f.children.length, 1); assert.equal(f.receipt(id).state, 'passed');
  assert.equal(f.children[0].options.detached, true); assert.equal(f.children[0].options.env.CI, '1');
});

test('spawn error followed by close publishes one failure and closes the log only once', async () => {
  const f = fixture(), id = 'spawn-error';
  await f.service.start(f.task, id, 'npm', ['test']);
  f.children[0].emit('error', new Error('fixture missing executable'));
  const afterError = f.receipt(id), publicationCount = f.receipts.length;
  assert.equal(afterError.state, 'failed'); assert.equal(afterError.exitCode, 127);
  assert.doesNotThrow(() => f.children[0].emit('close', -2));
  assert.equal(f.receipts.length, publicationCount); assert.deepEqual(f.receipt(id), afterError);
  assert.equal(f.descriptors.size, 0);
});

test('POLL kills an orphan child group if its wrapper disappeared on the same boot', async () => {
  const f = fixture(), id = 'orphan-wrapper';
  await f.service.start(f.task, id, 'npm', ['test']); f.orphan(id);
  const result = await f.service.poll(f.task, id);
  assert.equal(result.state, 'failed'); assert.equal(result.exitCode, 137);
  assert.deepEqual(f.deliveredSignals, [{ pid: -f.children[0].pid, signal: 'SIGKILL' }]);
  assert.match(result.error, /reinició/u);
  await f.service.start(f.task, id, 'npm', ['test']); assert.equal(f.children.length, 1);
});

test('a reboot never sends a signal to a possibly reused PID from the earlier boot', async () => {
  const f = fixture(), id = 'old-boot';
  await f.service.start(f.task, id, 'npm', ['test']); f.boot('different-boot\n');
  const result = await f.service.poll(f.task, id);
  assert.equal(result.state, 'failed'); assert.equal(result.exitCode, 137); assert.equal(f.signals.length, 0);
  await f.service.cancel(f.task, id); assert.equal(f.signals.length, 0);
});

test('POLL preserves real log tails and redacts configured secrets', async () => {
  const f = fixture(), id = 'log-tail';
  await f.service.start(f.task, id, 'npm', ['test']);
  f.files.set(`${jobPrefix(id)}.log`, Buffer.from('x'.repeat(50000) + '\nfixture-secret-to-hide\nfinished'));
  f.children[0].emit('close', 0); const result = await f.service.poll(f.task, id);
  assert.equal(result.state, 'passed'); assert.equal(result.truncated, true);
  assert.match(result.log, /\[secreto oculto\]\nfinished$/u); assert.doesNotMatch(result.log, /fixture-secret-to-hide/u);
});

test('a failed cancellation signal is reported instead of silently confirming cancel', async () => {
  const f = fixture(), id = 'cancel-permission-denied';
  await f.service.start(f.task, id, 'npm', ['test']);
  f.hooks.signal = (_pid, signal) => { if (signal === 'SIGTERM') throw osError('EPERM'); };
  await assert.rejects(f.service.cancel(f.task, id), error => error.status >= 400);
  assert.equal(f.deliveredSignals.length, 0); assert.equal(f.receipt(id).state, 'running');
});
