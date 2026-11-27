# Development providers (server only)

Verified 2026-11-27 against the installed official `openai@7.65.0` and `@vercel/sandbox@5.0.0` types. Node must be at least 22.19. No production mocks, Codex SDK, App Server, credential discovery, deployment calls or paid-resource calls occur on import/construction.

## Configuration and errors

`createDevelopmentProvidersFromEnvironment(env)` returns `{agents,sandbox}`. `status()` returns `configured`, Spanish `label`, `reasonCode` and missing **variable names only**. Operations throw `DevelopmentProviderError` with a safe `code`, `status`, `provider`, `retryable:false`; original SDK errors/headers/bodies/causes are not exposed. Missing config is `Sin configurar`, `MISSING_PROVIDER_CONFIGURATION`. A 403/404 is reported as access denied/unavailable, never replaced by another API.

Server configuration:

- `OPENAI_API_KEY`: the main backend key; never passed to the VM.
- `DEVELOPMENT_OPENAI_MODEL`: explicit supported model; no guessed model default.
- `OPENAI_EXECUTOR_API_KEY`: **separate** Agents environment key, same OpenAI project/org/user or service account as the session. Only this is passed as per-process `CODEX_API_KEY` to the executor. Provision it using the platform Agents environment-key workflow; the adapter does not create keys.
- `DEVELOPMENT_VERCEL_SANDBOX_TOKEN`, `_TEAM_ID`, `_PROJECT_ID`: dedicated Sandbox scope. No `VERCEL_TOKEN`, CLI auth files or production deployment token fallback.
- Optional `DEVELOPMENT_VERCEL_SANDBOX_AUTH_MODE=oidc`: SDK OIDC is allowed only when explicit dedicated Sandbox project/team equal the server's `VERCEL_PROJECT_ID` and `VERCEL_TEAM_ID`/`VERCEL_ORG_ID`. SDK calls then omit token/project/team together. It does not allow cross-project OIDC by passing `projectId` alone.
- `DEVELOPMENT_WORKSPACE_DIRECTORY`: default `/vercel/sandbox`, actually created/resolved inside the VM and also sent as Agents `environment.workspace_directory`.
- `DEVELOPMENT_VERCEL_SANDBOX_PLAN=hobby|pro|enterprise`: default hobby. Default session timeout 300000ms; max hobby 2700000ms, Pro/Enterprise 86400000ms. Optional `DEVELOPMENT_SANDBOX_TIMEOUT_MS` and `DEVELOPMENT_SANDBOX_IDLE_GRACE_MS` (default120000ms) validated. **Grace is application policy, not a fictitious Sandbox idleTimeout parameter.**
- `DEVELOPMENT_CODEX_EXECUTOR_VERSION`: explicit semver, preferably a tested exact version. Factory default `0.174.0-alpha.8` was the official npm `alpha` tag on2026-11-27; the self-hosted guide documents the alpha executor. No live executor was launched during implementation. This is the official Agents API executor CLI, not Codex SDK/App Server. Prefer a trusted prebuilt snapshot with a tested pinned executor for regular use.

## OpenAI interface

`createOpenAIAgentsProvider({apiKey,model,workspaceDirectory,timeoutMs})`:

| Method | Return / official call |
|---|---|
| `createSession({instructions,metadata?,spendLimitCents?,reasoning?,tools?,review?},{signal?})` | SDK session; `beta.agents.sessions.create({environment:{type:'self_hosted',workspace_directory},agent,...})`. No initial input; review defaults none. |
| `retrieveSession(id,{signal?})` | SDK session; `sessions.retrieve(id)` |
| `retrieveEnvironment(sessionId,{signal?})` | session's `self_hosted` environment; no invented environment retrieve endpoint |
| `environmentStatus(environmentId,{signal?})` | `{id,type,status,connected}` from real `beta.agents.environments.retrieve`. Session `environment` itself does not contain status. Only `status==='connected'` means connected. |
| `findSessionByTask(taskId,{metadataKey='development_task_id',ownerId?,signal?})` | Uses real `sessions.list({metadata,limit:100})`. Returns `{session,matches,ambiguous,hasMore,absenceIsConclusive:false}`. `ownerId` adds metadata `development_owner_id`. A single unambiguous match is returned as session. Metadata indexing is eventual: zero matches **never proves absence or authorizes another create**. No documented session-create idempotency is assumed. |
| `sendInput(id,text,{idempotencyKey?,signal?})` | `{accepted:true}` after `sessions.events.create` with `agent.session.input.message`; optional official `Idempotency-Key` |
| `openEventStream(id,{signal?})` | SDK async stream with `.controller.abort()` |
| `streamTurn(id,text,{onEvent,idempotencyKey?,signal?})` | Opens stream before input, awaits every callback, returns root terminal event, aborts stream in finally; does not terminate on idle or subagent completion |
| `listItems(id,{after?,limit?,order?,signal?})` | `{data,has_more,last_id}` from one SDK `sessions.items.list` page. Caller persists cursor; no unbounded collection. |
| `listTurns(id,{after?,limit?,order?,signal?})` | Same page shape from real `sessions.turns.list`; root turns have `subagent_id:null`; `completed/failed/cancelled` are terminal, `queued/in_progress/waiting` are not. Capture the previous root-turn ID before submission; never treat a prior completed turn or session idle as this submission's outcome. |
| `retrieveTurn(sessionId,turnId,{signal?})` | SDK `sessions.turns.retrieve(turnId,{session_id:sessionId})` |
| `cancelSession(id,{signal?})` | `{accepted:true}` after `agent.session.input.cancel`; acceptance is not completion |

The SDK sets `OpenAI-Beta: agents=v1`. Automatic SDK retries are disabled. Persist/reconcile session state and history before replaying uncertain operations. **Keep `session.environment.remote_url` exactly as returned, server only**; it is passed unchanged to executor `--remote`. It is not the browser development-preview URL.

## Sandbox interface

`createVercelSandboxProvider(config)` takes the config above; factory keys use camelCase (`token`, `teamId`, `projectId`, `authMode`, `executorApiKey`, `mainApiKey`, `workspaceDirectory`, `plan`, `timeoutMs`, `idleGraceMs`). `Sandbox`/OpenAI `client` injection exists for tests; defaults import the official SDKs.

All methods accept a final `{signal}` or an options object containing it. `name` is the SDK5 durable sandbox name. Returned SDK handles/credentials stay private. DTOs include `name,status,sessionId,workspaceDirectory,expiresAt,snapshotId`; command DTOs include `commandId,sessionId,running,exitCode`.

- `create({name,snapshotId?,signal?})`: named persistent sandbox, node24 image, exposed port5173, optional snapshot source. Empty workspace can receive GitHub tree files uploaded by the backend broker. No GitHub credential is installed in VM.
- `attach(name,{signal?})`: `Sandbox.get({name,resume:false})` metadata only; does not wake VM.
- `resume(name,{signal?})`: `Sandbox.get({name,resume:true})`; processes must restart.
- `pause(name,{signal?})`: documented `sandbox.stop()`; persistent filesystem snapshot, no process memory. Controller must first exclude incoming work with its durable lease.
- `snapshot(name,{expirationMs?,signal?})`: documented `.snapshot()` **also stops VM**. Returns snapshotId, never resumes automatically afterwards.
- `runCommand(name,{command,args?,cwd?,detached?,env?,timeoutMs?,signal?})`: args array, no shell interpolation. Executables node/npm/npx/pnpm/yarn/bun/python3; arbitrary Git args not accepted. Blocking results include bounded/redacted stdout/stderr; detached returns commandId immediately. Uses current `Session.runCommand` pinned to VM.
- `retrieveCommand(name,{commandId,sessionId,includeOutput?,signal?})`: fresh `Session.getCommand`; never waits for live server output. Rejects old process IDs after VM resume.
- `stopCommand(name,{commandId,sessionId,signal?})`: SIGTERM on same VM, no implicit resume.
- `installExecutor(name,{signal?})`: **detached** npm global install of documented CLI. Poll returned command; then `startExecutor`.
- `startExecutor(name,openaiSession,{signal?})`: `codex exec-server --remote <EXACT remote_url> --environment-id <id>`, correct workspace, environment key only in process env. Returns process record; connected readiness requires Agents event/current session state, not process-running alone.
- `executorHealth(name,{commandId,sessionId},{signal?})`: same process polling.
- `startDevServer(name,{command?,args?,port?,env?,accessToken?,expiresAt?,allowedFrameOrigin?,signal?})`: detached server; returns `{...,url,port,ready:false}` using **SDK `Session.domain(port)` exactly**. Verify readiness before showing preview. `env` permits nonsecret flags/public Firebase config and emulator hosts. Optional `accessToken` must be a 32–256 character nonce and requires expiry in epoch milliseconds within 30 minutes and an exact HTTPS frame origin. It is passed only as `STUDIO_PREVIEW_ACCESS_TOKEN`, `STUDIO_PREVIEW_EXPIRES_AT`, `STUDIO_PREVIEW_ALLOWED_FRAME_ORIGIN` in server-process env, never argv/result/log. Controller owns enforcing the exact authorized admin origin and preview access in the actual server. No permanent credentials are accepted through this option.
- `devServerHealth(name,{port?,signal?})`: fixed Node fetch against VM loopback `/__studio_health`, 3-second deadline, returns `{ready,port}`. Requires HTTP200 and exact JSON assertions `ready:true`, `backend:true`, `emulators:true`, `project:'demo-agent-studio'`; an unrelated Vite page, authorization failure or production Firebase project does not pass.
- `readFile(name,path,{encoding='utf8',signal?})`, `listFiles(name,directory?,{signal?})`, `writeFiles(name,[{path,content}],{signal?})`: POSIX workspace containment + realpath/symlink checks; no `.env`/credential directories; bounded files/outputs. `encoding:'base64'` reads actual Buffer bytes directly, up to 4 MiB, returns `{path,content,encoding:'base64',bytes}` without command-log truncation, and rejects files containing known provider keys. Buffer upload supports broker-supplied source blobs. No host filesystem access. Writes are not a multi-file atomic transaction.
- `git(name,action,{branch?,message?,files?,signal?})`: allowed init/status/diff/branch/add/commit/head only. Branch must start `codex/`. Hooks and global config disabled, prompts disabled. No fetch/push/deploy/auth helper. `diff(name,options)` is tracked binary diff versus HEAD; `git(status)` includes untracked filenames for the controller to read separately.
- `checkoutPublicRepository(name,{repository,baseSha,branch,signal?})`: detached fixed Node program invokes Git with argv and no shell. Repository must equal the factory-configured GitHub HTTPS URL (or its equivalent `owner/repo`). No credential helpers/global config/hooks/prompts. Fetches the exact 40-hex commit, checks commit type, checks out base and creates `codex/` branch. Retry reconciles the recorded same base/origin/branch and preserves subsequent commits/worktree changes; it never resets or cleans. An unrelated/nonempty checkout fails closed. Poll the returned command before proceeding. Configure `repository` or environment `DEVELOPMENT_REPOSITORY` server-side.

The controller must serialize lifecycle operations and use owner+task authorization and durable session↔sandbox mappings. SDK handles alone do not provide distributed idempotence. A failed create/setup can have created compute: reconcile by name; do not create another name automatically. `pause`/snapshot/delete of OpenAI session and provider compute are separate. An Agents idle event alone is **not** safe to stop a VM. The provider does not auto-pause or auto-resubmit. Snapshot filesystem retention defaults30days; process memory/handles do not survive resume. Watch expiry and coordinate cancellation/restart before timeout.

## Primary sources

- [Agents API self-hosted](https://developers.openai.com/api/docs/guides/agents-api/environments/self-hosted)
- [Vercel provider](https://developers.openai.com/api/docs/guides/agents-api/environments/providers/vercel)
- [Sessions and cancellation](https://developers.openai.com/api/docs/guides/agents-api/sessions)
- [Events and stored items](https://developers.openai.com/api/docs/guides/agents-api/sessions/events)
- [Environment lifecycle](https://developers.openai.com/api/docs/guides/agents-api/environments/lifecycle)
- [Vercel JS SDK](https://vercel.com/docs/sandbox/sdk/javascript)
- [Current duration and persistence](https://vercel.com/kb/guide/vercel-sandbox-duration-and-persistence)
- [Official executor package](https://www.npmjs.com/package/@openai/codex)

No live service mutation or charged Sandbox creation was used to validate these adapters. Unit tests exercise real OpenAI SDK request serialization through an in-memory fetch and inject Sandbox SDK fakes; access eligibility (including 403/404) still requires a separately authorized real-service smoke.
