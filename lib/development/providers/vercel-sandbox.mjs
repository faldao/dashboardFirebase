import path from 'node:path';
import { absoluteWorkspace, configurationStatus, developmentBranch, DevelopmentProviderError, identifier, integer, invalid, providerFailure, redact, repositoryUrl, requireConfiguration, stringValue, workspacePath } from './common.mjs';
import { selfHostedEnvironment } from './openai-agents.mjs';

const PROVIDER = 'vercel_sandbox';
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_OUTPUT = 256 * 1024;
const COMMANDS = new Set(['node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'python3']);
const BLOCKED_ENV = /(?:^|_)(?:TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL|AUTH)(?:_|$)/iu;
const PUBLIC_ENV_EXCEPTIONS = new Set(['FIREBASE_AUTH_EMULATOR_HOST', 'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_AUTH_DOMAIN']);
const SENSITIVE_PATH = /(?:^|\/)(?:\.git|\.npmrc|\.netrc|\.ssh|\.aws|\.vercel|credentials(?:\.json)?)(?:\/|$)/iu;
function sensitivePath(value) {
  return SENSITIVE_PATH.test(value) || value.split('/').some(part => part === '.env' || (part.startsWith('.env.') && part !== '.env.example'));
}

// Fixed program; user data is passed only in argv. Nothing invokes a shell.
const CHECKOUT_PUBLIC_REPOSITORY = String.raw`
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const [repository,baseSha,branch,workspace]=process.argv.slice(1);
const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_ASKPASS:'/bin/false'};
const prefix=['-c','core.hooksPath=/dev/null','-c','credential.helper=','-c','core.askPass=/bin/false'];
function git(args,allowFailure=false){const p=spawnSync('git',[...prefix,...args],{cwd:workspace,env,encoding:'utf8',maxBuffer:1048576});if(p.error)throw Error('GIT_PROCESS_FAILED');if(p.status!==0&&!allowFailure)throw Error('GIT_OPERATION_FAILED');return {ok:p.status===0,text:(p.stdout||'').trim()};}
const exists=fs.existsSync(workspace+'/.git');
if(exists){
 if(git(['remote','get-url','origin']).text!==repository)throw Error('GIT_ORIGIN_MISMATCH');
 const recorded=git(['config','--local','studio.baseSha'],true).text;
 if(recorded!==baseSha)throw Error('GIT_BASE_MISMATCH');
 const current=git(['symbolic-ref','--short','HEAD'],true).text;
 const head=git(['rev-parse','--verify','HEAD'],true);
 if(head.ok){if(current!==branch&&!(current===''&&head.text===baseSha))throw Error('GIT_BRANCH_MISMATCH');if(current===branch){if(!git(['merge-base','--is-ancestor',baseSha,'HEAD'],true).ok)throw Error('GIT_BASE_MISMATCH');process.stdout.write(JSON.stringify({ready:true,reconciled:true,baseSha,branch,head:head.text}));process.exit(0);}}
}else{
 if(fs.readdirSync(workspace).length)throw Error('WORKSPACE_NOT_EMPTY');
 git(['init']);git(['remote','add','origin',repository]);git(['config','--local','studio.baseSha',baseSha]);
}
git(['fetch','--no-tags','--depth=1','origin',baseSha]);
if(git(['cat-file','-t',baseSha]).text!=='commit')throw Error('GIT_BASE_NOT_COMMIT');
git(['checkout','--detach',baseSha]);
git(['switch','--create',branch]);
if(git(['rev-parse','--verify','HEAD']).text!==baseSha)throw Error('GIT_HEAD_MISMATCH');
process.stdout.write(JSON.stringify({ready:true,reconciled:false,baseSha,branch,head:baseSha}));
`;

function safeCommand(command, args = []) {
  stringValue(command, { max: 80 });
  if (!COMMANDS.has(command) || !Array.isArray(args) || args.length > 128) invalid('INVALID_SANDBOX_COMMAND');
  for (const arg of args) stringValue(arg, { max: 8192, empty: true });
  return { cmd: command, args };
}

function safeEnv(env = {}) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) invalid();
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Z_][A-Z0-9_]*$/u.test(key) || (BLOCKED_ENV.test(key) && !PUBLIC_ENV_EXCEPTIONS.has(key))) invalid('SECRET_ENVIRONMENT_NOT_ALLOWED');
    stringValue(value, { max: 4096, empty: true });
  }
  return { ...env };
}

function date(value) { return value instanceof Date ? value.toISOString() : null; }
function canonicalRepository(value) {
  return repositoryUrl(typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/u.test(value) ? `https://github.com/${value.replace(/\.git$/u, '')}.git` : value);
}
function commandDTO(command, sessionId) {
  return { commandId: command.cmdId, sessionId, exitCode: command.exitCode, startedAt: command.startedAt ?? null, durationMs: command.durationMs ?? null, running: command.exitCode === null };
}

/** Server-only adapter. SDK handles/credentials never leave this closure. */
export function createVercelSandboxProvider({ token, projectId, teamId, authMode = 'token', oidcProjectId = process.env.VERCEL_PROJECT_ID, oidcTeamId = process.env.VERCEL_TEAM_ID ?? process.env.VERCEL_ORG_ID,
  executorApiKey, mainApiKey, workspaceDirectory = '/vercel/sandbox', plan = 'hobby', timeoutMs = 300_000, idleGraceMs = 120_000, commandPollWaitMs = 2000,
  image = 'vercel/sandbox/node:24', executorPackage = '@openai/codex@0.174.0-alpha.8', ports = [5173], repository = 'https://github.com/faldao/dashboardFirebase.git', Sandbox,
} = {}) {
  const workspace = absoluteWorkspace(workspaceDirectory);
  if (!['token', 'oidc'].includes(authMode) || !['hobby', 'pro', 'enterprise'].includes(plan)) invalid();
  const missing = [...(!projectId ? ['DEVELOPMENT_VERCEL_SANDBOX_PROJECT_ID'] : []), ...(!teamId ? ['DEVELOPMENT_VERCEL_SANDBOX_TEAM_ID'] : []), ...(authMode === 'token' && !token ? ['DEVELOPMENT_VERCEL_SANDBOX_TOKEN'] : [])];
  if (authMode === 'oidc' && (!oidcProjectId || oidcProjectId !== projectId || !oidcTeamId || oidcTeamId !== teamId)) missing.push('DEDICATED_SANDBOX_OIDC_SCOPE');
  const status = configurationStatus(PROVIDER, missing);
  const maxRuntimeMs = plan === 'hobby' ? 45 * 60_000 : 24 * 60 * 60_000;
  integer(timeoutMs, { min: 60_000, max: maxRuntimeMs });
  integer(idleGraceMs, { min: 0, max: timeoutMs });
  integer(commandPollWaitMs, { min: 1, max: 5000 });
  if (!Array.isArray(ports) || !ports.length || ports.length > 15) invalid();
  for (const port of ports) integer(port, { min: 1024, max: 65535 });
  if (!/^@openai\/codex@(?:alpha|\d+\.\d+\.\d+(?:-[\w.-]+)?)$/u.test(executorPackage)) invalid('INVALID_EXECUTOR_PACKAGE');
  stringValue(image, { max: 300 });
  repository = canonicalRepository(repository);
  if (mainApiKey && executorApiKey && mainApiKey === executorApiKey) invalid('EXECUTOR_KEY_MUST_BE_SEPARATE');
  const secrets = [token, executorApiKey, mainApiKey];
  const credentials = authMode === 'token' ? { token, projectId, teamId } : {};
  let sandboxClass;
  async function sdk() {
    requireConfiguration(status);
    sandboxClass ??= Sandbox ? Promise.resolve(Sandbox) : import('@vercel/sandbox').then(module => module.Sandbox);
    return sandboxClass;
  }
  async function invoke(fn) {
    try { return await fn(await sdk()); } catch (error) { throw providerFailure(PROVIDER, error); }
  }
  async function handle(name, { resume = false, signal } = {}) {
    identifier(name);
    return invoke(cls => cls.get({ ...credentials, name, resume, ...(signal ? { signal } : {}) }));
  }
  async function running(name, options) {
    const sandbox = await handle(name, options);
    if (sandbox.status !== 'running') invalid('SANDBOX_NOT_RUNNING', 'El entorno está detenido. Reanudalo explícitamente antes de ejecutar.');
    return sandbox;
  }
  function sandboxDTO(sandbox) {
    return { name: sandbox.name, status: sandbox.status, sessionId: sandbox.currentSession().sessionId, persistent: sandbox.persistent, workspaceDirectory: workspace, timeoutMs: sandbox.timeout ?? null, expiresAt: date(sandbox.expiresAt), snapshotId: sandbox.currentSnapshotId ?? null, image: sandbox.image ?? null, processesMustRestart: sandbox.status !== 'running' };
  }
  async function checkedPath(sandbox, value, { create = false, signal } = {}) {
    const target = workspacePath(workspace, value);
    if (sensitivePath(target)) invalid('SENSITIVE_WORKSPACE_PATH');
    // Validate actual sandbox paths as well as lexical containment (symlinks).
    const realRoot = await sandbox.fs.realpath(workspace, { signal });
    if (realRoot !== workspace) invalid('WORKSPACE_SYMLINK_NOT_ALLOWED');
    let ancestor = target;
    while (true) {
      try {
        const resolved = await sandbox.fs.realpath(ancestor, { signal });
        workspacePath(workspace, resolved);
        if (sensitivePath(resolved)) invalid('SENSITIVE_WORKSPACE_PATH');
        return target;
      } catch (error) {
        if (error?.code !== 'ENOENT' || !create || ancestor === workspace) throw error;
        ancestor = path.posix.dirname(ancestor);
      }
    }
  }
  async function output(command, sessionId, { signal } = {}) {
    // SDK stdout()/stderr() cache the entire log. Bound streaming before retaining it.
    const lookahead = Math.max(0, ...secrets.filter(Boolean).map(secret => secret.length));
    const limit = MAX_OUTPUT + lookahead;
    const chunks = { stdout: '', stderr: '' };
    let truncated = false;
    for await (const log of command.logs({ signal })) {
      if (!['stdout', 'stderr'].includes(log.stream)) continue;
      const remaining = limit - chunks[log.stream].length;
      chunks[log.stream] += String(log.data).slice(0, Math.max(remaining, 0));
      if (String(log.data).length > remaining || chunks.stdout.length + chunks.stderr.length >= limit) { truncated = true; break; }
    }
    return { ...commandDTO(command, sessionId), stdout: redact(chunks.stdout, secrets).slice(0, MAX_OUTPUT), stderr: redact(chunks.stderr, secrets).slice(0, MAX_OUTPUT), truncated: truncated || chunks.stdout.length > MAX_OUTPUT || chunks.stderr.length > MAX_OUTPUT };
  }
  async function run(sandbox, command, args, { cwd = '.', detached = false, env = {}, timeout = 120_000, signal } = {}) {
    const directory = await checkedPath(sandbox, cwd, { signal });
    integer(timeout, { min: 1, max: maxRuntimeMs });
    const session = sandbox.currentSession();
    // Pin to one VM: Session.runCommand never auto-resumes another VM.
    const result = await session.runCommand({ cmd: command, args, cwd: directory, detached, env, timeoutMs: timeout, ...(signal ? { signal } : {}) });
    return detached ? commandDTO(result, session.sessionId) : output(result, session.sessionId, { signal });
  }
  const api = {
    status: () => ({ ...status, executorConfigured: Boolean(executorApiKey), executorReasonCode: executorApiKey ? null : 'MISSING_EXECUTOR_ENVIRONMENT_KEY', lifecycle: { maxRuntimeMs, timeoutMs, idleGraceMs, persistent: true, idleManagedByApplication: true } }),
    async create({ name, snapshotId, signal } = {}) {
      identifier(name);
      if (snapshotId != null) identifier(snapshotId);
      return invoke(async cls => {
        const sandbox = await cls.create({ ...credentials, name, image, ports: [...ports], timeout: timeoutMs, persistent: true,
          networkPolicy:{allow:['api.openai.com','codex-cloud-environments.chatgpt.com','github.com','api.github.com','codeload.github.com','registry.npmjs.org','*.npmjs.org','*.githubusercontent.com','storage.googleapis.com'],subnets:{allow:['127.0.0.0/8']}},
          snapshotExpiration: 30 * 24 * 60 * 60_000, ...(snapshotId ? { source: { type: 'snapshot', snapshotId } } : {}), ...(signal ? { signal } : {}) });
        // No production API key, GitHub token or deployment credential in VM env.
        await sandbox.fs.mkdir(workspace, { recursive: true, ...(signal ? { signal } : {}) });
        if (await sandbox.fs.realpath(workspace, { signal }) !== workspace) invalid('WORKSPACE_SYMLINK_NOT_ALLOWED');
        return sandboxDTO(sandbox);
      });
    },
    async attach(name, options = {}) { return sandboxDTO(await handle(name, { ...options, resume: false })); },
    async resume(name, options = {}) {
      const sandbox = await handle(name, { ...options, resume: true });
      return { ...sandboxDTO(sandbox), processesMustRestart: true };
    },
    async pause(name, { signal } = {}) {
      const sandbox = await handle(name, { signal });
      // Caller owns work/lease coordination. Do not call based on an idle event alone.
      const stopped = await invoke(() => sandbox.stop({ signal }));
      return { name, status: 'stopped', snapshotId: stopped.snapshot?.id ?? null, processesMustRestart: true };
    },
    async snapshot(name, { expirationMs = 30 * 24 * 60 * 60_000, signal } = {}) {
      integer(expirationMs, { min: 86_400_000, max: 365 * 86_400_000 });
      const sandbox = await running(name, { signal });
      const snapshot = await invoke(() => sandbox.snapshot({ expiration: expirationMs, signal }));
      return { name, status: 'stopped', snapshotId: snapshot.snapshotId, expiresAt: date(snapshot.expiresAt), processesMustRestart: true };
    },
    async runCommand(name, { command, args = [], cwd = '.', detached = false, env = {}, timeoutMs: commandTimeout = 120_000, signal } = {}) {
      const parsed = safeCommand(command, args);
      const sanitizedEnv = safeEnv(env);
      if (args.some(arg => secrets.some(secret => secret && arg.includes(secret)))) invalid('SECRET_ARGUMENT_NOT_ALLOWED');
      return invoke(async () => run(await running(name, { signal }), parsed.cmd, parsed.args, { cwd, detached, env: sanitizedEnv, timeout: commandTimeout, signal }));
    },
    async retrieveCommand(name, { commandId, sessionId, includeOutput = false, signal } = {}) {
      identifier(commandId); identifier(sessionId);
      return invoke(async () => {
        const sandbox = await running(name, { signal });
        const session = sandbox.currentSession();
        if (session.sessionId !== sessionId) invalid('SANDBOX_PROCESS_SESSION_CHANGED');
        let command = await session.getCommand(commandId, { signal });
        if (command.exitCode === null) {
          // getCommand metadata may retain a null exit code after the process exits.
          // SDK wait aborts only the request, never the underlying process.
          const pollTimeout = AbortSignal.timeout(commandPollWaitMs);
          const waitSignal = signal ? AbortSignal.any([signal, pollTimeout]) : pollTimeout;
          try { command = await command.wait({ signal: waitSignal }); }
          catch (error) {
            const ownTimeout = pollTimeout.aborted && !signal?.aborted && waitSignal.reason === pollTimeout.reason
              && (error === pollTimeout.reason || error?.name === 'AbortError' || error?.code === 'ABORT_ERR');
            if (!ownTimeout) throw error;
            return commandDTO(command, sessionId);
          }
        }
        // stdout/stderr may wait until exit; never await them for a live server.
        return includeOutput && command.exitCode !== null ? output(command, sessionId, { signal }) : commandDTO(command, sessionId);
      });
    },
    async stopCommand(name, { commandId, sessionId, signal } = {}) {
      identifier(commandId); identifier(sessionId);
      return invoke(async () => {
        const sandbox = await running(name, { signal });
        const session = sandbox.currentSession();
        if (session.sessionId !== sessionId) invalid('SANDBOX_PROCESS_SESSION_CHANGED');
        const command = await session.getCommand(commandId, { signal });
        if (command.exitCode === null) await command.kill('SIGTERM', { signal });
        return { commandId, sessionId, terminationRequested: true };
      });
    },
    async installExecutor(name, { signal } = {}) {
      // Official self-hosted executor CLI, not Codex SDK or App Server.
      return api.runCommand(name, { command: 'npm', args: ['install', '--global', executorPackage], detached: true, timeoutMs, signal });
    },
    async startExecutor(name, session, { signal } = {}) {
      if (!executorApiKey) throw new DevelopmentProviderError('MISSING_EXECUTOR_ENVIRONMENT_KEY', 'Sin configurar: falta la clave separada del entorno de Agents.', { status: 503, provider: PROVIDER });
      const environment = selfHostedEnvironment(session);
      if (environment.workspace_directory !== workspace) invalid('AGENTS_WORKSPACE_MISMATCH');
      return invoke(async () => run(await running(name, { signal }), 'codex', ['exec-server', '--remote', environment.remote_url, '--environment-id', environment.id], { env: { CODEX_API_KEY: executorApiKey }, detached: true, timeout: timeoutMs, signal }));
    },
    executorHealth(name, process, options = {}) { return api.retrieveCommand(name, { ...process, ...options, includeOutput: false }); },
    async startDevServer(name, { command = 'npm', args = ['run', 'dev', '--', '--host', '0.0.0.0', '--port', '5173'], port = 5173, env = {}, accessToken, expiresAt, allowedFrameOrigin, signal } = {}) {
      if (!ports.includes(port)) invalid('SANDBOX_PORT_NOT_EXPOSED');
      const parsed = safeCommand(command, args);
      const processEnv = safeEnv(env);
      if (accessToken != null) {
        if (typeof accessToken !== 'string' || !/^[a-zA-Z0-9_-]{32,256}$/u.test(accessToken)) invalid('INVALID_PREVIEW_ACCESS_TOKEN');
        integer(expiresAt, { min: Date.now() + 1, max: Date.now() + 30 * 60_000 });
        let origin;
        try { origin = new URL(allowedFrameOrigin); } catch { invalid('INVALID_PREVIEW_FRAME_ORIGIN'); }
        if (origin.origin !== allowedFrameOrigin || origin.protocol !== 'https:' || origin.username || origin.password) invalid('INVALID_PREVIEW_FRAME_ORIGIN');
        secrets.push(accessToken);
        Object.assign(processEnv, { STUDIO_PREVIEW_ACCESS_TOKEN: accessToken, STUDIO_PREVIEW_EXPIRES_AT: String(expiresAt), STUDIO_PREVIEW_ALLOWED_FRAME_ORIGIN: allowedFrameOrigin });
      } else if (expiresAt != null || allowedFrameOrigin != null) invalid('INVALID_PREVIEW_ACCESS_TOKEN');
      if (args.some(arg => secrets.some(secret => secret && arg.includes(secret)))) invalid('SECRET_ARGUMENT_NOT_ALLOWED');
      const launchingSandbox = await running(name, { signal });
      if (accessToken != null) processEnv.STUDIO_PREVIEW_HOST = new URL(launchingSandbox.currentSession().domain(port)).hostname;
      const process = await invoke(async () => run(launchingSandbox, parsed.cmd, parsed.args, { env: processEnv, detached: true, timeout: timeoutMs, signal }));
      const sandbox = await running(name, { signal });
      if (sandbox.currentSession().sessionId !== process.sessionId) invalid('SANDBOX_PROCESS_SESSION_CHANGED');
      return { ...process, url: sandbox.currentSession().domain(port), port, ready: false };
    },
    async devServerHealth(name, { port = 5173, signal } = {}) {
      if (!ports.includes(port)) invalid('SANDBOX_PORT_NOT_EXPOSED');
      // Only loopback inside the VM, fixed program, numeric validated port.
      const probe = 'fetch("http://127.0.0.1:"+process.argv[1]+"/__studio_health",{signal:AbortSignal.timeout(3000)}).then(async r=>{if(r.status!==200)return process.exit(1);const h=await r.json();process.exit(h.ready===true&&h.backend===true&&h.emulators===true&&h.project==="demo-agent-studio"?0:1)}).catch(()=>process.exit(1))';
      const result = await api.runCommand(name, { command: 'node', args: ['-e', probe, String(port)], timeoutMs: 5000, signal });
      return { ready: result.exitCode === 0, port };
    },
    async readFile(name, filePath, { encoding = 'utf8', signal } = {}) {
      if (!['utf8', 'base64'].includes(encoding)) invalid('INVALID_FILE_ENCODING');
      return invoke(async () => {
        const sandbox = await running(name, { signal });
        const target = await checkedPath(sandbox, filePath, { signal });
        const stats = await sandbox.fs.stat(target, { signal });
        if (!stats.isFile() || stats.size > MAX_FILE_BYTES) invalid('WORKSPACE_FILE_TOO_LARGE_OR_NOT_FILE');
        const bytes = Buffer.from(await sandbox.fs.readFile(target, { signal }));
        if (bytes.length > MAX_FILE_BYTES) invalid('WORKSPACE_FILE_TOO_LARGE_OR_NOT_FILE');
        if (secrets.filter(Boolean).some(secret => bytes.includes(Buffer.from(secret)))) invalid('SECRET_FILE_CONTENT_NOT_ALLOWED');
        return { path: path.posix.relative(workspace, target), content: bytes.toString(encoding), ...(encoding === 'base64' ? { encoding, bytes: bytes.length } : {}) };
      });
    },
    async listFiles(name, directory = '.', { signal } = {}) {
      return invoke(async () => {
        const sandbox = await running(name, { signal });
        const target = await checkedPath(sandbox, directory, { signal });
        const entries = await sandbox.fs.readdir(target, { withFileTypes: true, signal });
        return entries.filter(entry => !sensitivePath(entry.name)).slice(0, 2000).map(entry => ({ name: entry.name, directory: entry.isDirectory(), symbolicLink: entry.isSymbolicLink() }));
      });
    },
    async writeFiles(name, files, { signal } = {}) {
      if (!Array.isArray(files) || !files.length || files.length > 1000) invalid();
      let total = 0;
      for (const file of files) {
        if (typeof file.content !== 'string' && !Buffer.isBuffer(file.content)) invalid();
        if (secrets.filter(Boolean).some(secret => Buffer.from(file.content).includes(Buffer.from(secret)))) invalid('SECRET_FILE_CONTENT_NOT_ALLOWED');
        total += Buffer.byteLength(file.content);
        if (total > 32 * MAX_FILE_BYTES || Buffer.byteLength(file.content) > MAX_FILE_BYTES) invalid('WORKSPACE_FILE_TOO_LARGE');
      }
      return invoke(async () => {
        const sandbox = await running(name, { signal });
        const targets = [];
        for (const file of files) targets.push({ path: await checkedPath(sandbox, file.path, { create: true, signal }), content: file.content });
        for (const target of targets) {
          await sandbox.fs.mkdir(path.posix.dirname(target.path), { recursive: true, signal });
          await sandbox.fs.writeFile(target.path, target.content, { signal });
        }
        return { written: targets.map(target => path.posix.relative(workspace, target.path)) };
      });
    },
    async checkoutPublicRepository(name, { repository: requestedRepository = repository, baseSha, branch, signal } = {}) {
      if (canonicalRepository(requestedRepository) !== repository) invalid('REPOSITORY_SCOPE_MISMATCH');
      if (typeof baseSha !== 'string' || !/^[a-f0-9]{40}$/u.test(baseSha)) invalid('INVALID_GIT_BASE_SHA');
      developmentBranch(branch);
      return invoke(async () => run(await running(name, { signal }), 'node', ['-e', CHECKOUT_PUBLIC_REPOSITORY, repository, baseSha, branch, workspace], { detached: true, timeout: timeoutMs, signal }));
    },
    async git(name, action, { branch, message, files = [], signal } = {}) {
      let args;
      if (action === 'init') args = ['init'];
      else if (action === 'status') args = ['status', '--porcelain=v1', '-z'];
      else if (action === 'diff') args = ['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--'];
      else if (action === 'branch') args = ['switch', '--create', developmentBranch(branch)];
      else if (action === 'add') {
        if (!Array.isArray(files) || !files.length || files.length > 1000) invalid();
        args = ['add', '--', ...files.map(file => workspacePath(workspace, file))];
      } else if (action === 'commit') {
        stringValue(message, { max: 500 });
        args = ['-c', 'user.name=Studio Development', '-c', 'user.email=studio-development@localhost', '-c', 'commit.gpgSign=false', 'commit', '--no-verify', '-m', message];
      } else if (action === 'head') args = ['rev-parse', '--verify', 'HEAD'];
      else invalid('UNSUPPORTED_GIT_ACTION');
      return invoke(async () => {
        const sandbox = await running(name, { signal });
        if (action === 'add') for (const file of files) await checkedPath(sandbox, file, { signal });
        // Global config/credentials and hooks are disabled for broker operations.
        return run(sandbox, 'git', ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'core.askPass=/bin/false', ...args], { env: { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/bin/false' }, signal });
      });
    },
    diff(name, options = {}) { return api.git(name, 'diff', options); },
  };
  return Object.freeze(api);
}

