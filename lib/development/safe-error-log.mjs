const ACTIONS = new Set(['diagnostics', 'list', 'create', 'load', 'events', 'cancel', 'versions', 'diff', 'files', 'file_read', 'instruct', 'preview', 'checks', 'commit', 'deploy_preview', 'publish', 'file_write']);
const PHASES = new Set(['require_bearer', 'load_services', 'auth', 'parse', 'validate', 'store_list', 'store_create', 'store_update', 'store_load', 'coordinator_submit', 'coordinator_wake', 'store_events', 'coordinator_cancel', 'git_diff', 'workspace_read', 'response']);
const NAMES = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'DevelopmentError', 'StudioHttpError', 'DevelopmentProviderError', 'QueueError', 'MessageNotFoundError', 'MessageNotAvailableError', 'MessageCorruptedError', 'QueueEmptyError', 'MessageLockedError', 'ConcurrencyCoalescedPendingError', 'TooManyRequestsError', 'UnauthorizedError', 'ForbiddenError', 'BadRequestError', 'PayloadTooLargeError', 'InternalServerError', 'InvalidLimitError', 'MessageAlreadyProcessedError', 'ConsumerDiscoveryError', 'ConsumerRegistryNotConfiguredError']);
const NODE_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ABORT_ERR', 'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_VALUE', 'ERR_OUT_OF_RANGE', 'ERR_CRYPTO_INVALID_KEYLEN', 'ERR_OSSL_EVP_UNSUPPORTED']);
const FILES = [
  'api/development.mjs', 'lib/development/store.mjs', 'lib/development/coordinator.mjs', 'lib/development/server.mjs', 'lib/development/model.mjs', 'lib/development/config.mjs', 'lib/development/queue.mjs', 'lib/development/vercel-runtime-identity.mjs',
  'lib/development/providers/vercel-sandbox.mjs', 'lib/development/providers/openai-agents.mjs',
  'node_modules/@vercel/queue/dist/index.js',
  'node_modules/@google-cloud/firestore/build/src/transaction.js', 'node_modules/@google-cloud/firestore/build/src/write-batch.js', 'node_modules/@google-cloud/firestore/build/src/document-reader.js',
];
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const property = (value, key) => { try { return value?.[key]; } catch { return undefined; } };
const httpStatus = value => Number.isInteger(value) && value >= 100 && value <= 599;

function frames(error) {
  const stack = property(error, 'stack');
  if (typeof stack !== 'string') return [];
  const result = [];
  // Exclude the message line, function names, absolute paths, URLs and queries.
  for (const line of stack.slice(0, 32768).split('\n').slice(1, 41)) {
    if (!/^\s+at\s/.test(line)) continue;
    const normalized = line.replaceAll('\\', '/');
    for (const file of FILES) {
      const index = normalized.lastIndexOf(`/${file}:`);
      if (index < 0) continue;
      const suffix = normalized.slice(index + file.length + 2);
      const match = /^(\d{1,7}):(\d{1,7})\)?\s*$/.exec(suffix);
      if (!match || Number(match[1]) < 1 || Number(match[2]) < 1) continue;
      result.push({ file, line: Number(match[1]), column: Number(match[2]) });
      break;
    }
    if (result.length === 6) break;
  }
  return result;
}

/** An allowlist-only operational record. Never copy messages, causes or payloads. */
export function developmentFailureRecord(error, context = {}) {
  const name = property(error, 'name'), code = property(error, 'code');
  const status = property(error, 'status'), statusCode = property(error, 'statusCode');
  return {
    type: 'development_failure', version: 1,
    phase: PHASES.has(context.phase) ? context.phase : 'unknown',
    action: ACTIONS.has(context.action) ? context.action : 'unknown',
    operationId: typeof context.operationId === 'string' && context.operationId.length === 36 && UUID.test(context.operationId) ? context.operationId : null,
    error: {
      name: NAMES.has(name) ? name : 'UnknownError',
      ...(Number.isInteger(code) && code >= 0 && code <= 16 || NODE_CODES.has(code) ? { code } : {}),
      ...(httpStatus(status) ? { status } : httpStatus(statusCode) ? { status: statusCode } : {}),
    },
    frames: frames(error),
  };
}

export function logDevelopmentFailure(error, context, { write = value => console.error(value) } = {}) {
  try { write(JSON.stringify(developmentFailureRecord(error, context))); }
  catch { /* Observability must not alter the HTTP response or retry a mutation. */ }
}
