import { absoluteWorkspace, configurationStatus, identifier, integer, invalid, providerFailure, requireConfiguration, requestOptions, stringValue } from './common.mjs';

const PROVIDER = 'openai_agents';
const MAX_REQUEST_BYTES = 3_900_000;

function boundedJSON(value) {
  let serialized;
  try { serialized = JSON.stringify(value); } catch { invalid(); }
  if (Buffer.byteLength(serialized ?? '', 'utf8') > MAX_REQUEST_BYTES) invalid('AGENTS_INPUT_TOO_LARGE');
  return value;
}

export function selfHostedEnvironment(session) {
  const environment = session?.environment;
  if (environment?.type !== 'self_hosted') invalid('INVALID_AGENTS_ENVIRONMENT');
  identifier(environment.id);
  stringValue(environment.remote_url, { max: 16384 });
  absoluteWorkspace(environment.workspace_directory);
  // remote_url is an opaque connection value: never rebuild/normalize it.
  return { ...environment };
}

export function isRootTerminalEvent(event) {
  if (['agent.session.failed', 'agent.session.error', 'agent.session.environment.failed', 'agent.session.budget_reached', 'error'].includes(event?.type)) return true;
  return ['agent.session.turn.completed', 'agent.session.turn.failed', 'agent.session.turn.cancelled'].includes(event?.type) && event?.turn?.subagent_id === null;
}

/** Server-only adapter for openai@7.65.0 beta.agents. No SDK/App Server fallback. */
export function createOpenAIAgentsProvider({ apiKey, model, client, workspaceDirectory = '/vercel/sandbox', timeoutMs = 360_000 } = {}) {
  const status = configurationStatus(PROVIDER, [...(!apiKey && !client ? ['OPENAI_API_KEY'] : []), ...(!model ? ['DEVELOPMENT_OPENAI_MODEL'] : [])]);
  const workspace = absoluteWorkspace(workspaceDirectory);
  integer(timeoutMs, { min: 1000, max: 900_000 });
  let clientPromise;
  async function officialClient() {
    requireConfiguration(status);
    clientPromise ??= client ? Promise.resolve(client) : import('openai').then(({ default: OpenAI }) => new OpenAI({ apiKey, maxRetries: 0, timeout: timeoutMs, logLevel: 'off' }));
    return clientPromise;
  }
  async function sdk() {
    const resolved = await officialClient();
    const sessions = resolved?.beta?.agents?.sessions;
    if (!sessions?.create || !sessions?.retrieve || !sessions?.events?.create || !sessions?.events?.stream || !sessions?.items?.list) invalid('OFFICIAL_AGENTS_SDK_UNAVAILABLE');
    return sessions;
  }
  async function invoke(fn) {
    try { return await fn(await sdk()); } catch (error) { throw providerFailure(PROVIDER, error); }
  }
  const api = {
    status: () => status,
    async createSession({ instructions = '', metadata, spendLimitCents, reasoning, tools, review = 'none' } = {}, options = {}) {
      if (typeof instructions !== 'string' || !['none', 'auto_review'].includes(review)) invalid();
      const body = boundedJSON({ agent: { model, instructions, ...(reasoning ? { reasoning } : {}), ...(tools ? { tools } : {}) }, environment: { type: 'self_hosted', workspace_directory: workspace }, stream: false, review,
        ...(metadata ? { metadata } : {}), ...(spendLimitCents != null ? { spend_control: { limit: integer(spendLimitCents) } } : {}) });
      return invoke(async sessions => {
        const result = await sessions.create(body, requestOptions(options));
        selfHostedEnvironment(result);
        return result;
      });
    },
    retrieveSession(sessionId, options = {}) {
      identifier(sessionId);
      return invoke(sessions => sessions.retrieve(sessionId, requestOptions(options)));
    },
    async retrieveEnvironment(sessionId, options = {}) {
      return selfHostedEnvironment(await api.retrieveSession(sessionId, options));
    },
    async environmentStatus(environmentId, options = {}) {
      identifier(environmentId);
      return invoke(async () => {
        const environments = (await officialClient())?.beta?.agents?.environments;
        if (!environments?.retrieve) invalid('OFFICIAL_AGENTS_ENVIRONMENT_STATUS_UNAVAILABLE');
        const result = await environments.retrieve(environmentId, requestOptions(options));
        if (result.id !== environmentId || result.type !== 'self_hosted' || !['pending', 'ready', 'connected', 'disconnected', 'suspended', 'expired', 'failed'].includes(result.status)) invalid('INVALID_AGENTS_ENVIRONMENT_STATUS');
        return { id: result.id, type: result.type, status: result.status, connected: result.status === 'connected' };
      });
    },
    async findSessionByTask(taskId, { metadataKey = 'development_task_id', ownerId, signal } = {}) {
      identifier(taskId);
      if (!/^[a-zA-Z0-9_-]{1,64}$/u.test(metadataKey)) invalid();
      if (ownerId != null) stringValue(ownerId, { max: 512 });
      const metadata = { [metadataKey]: taskId, ...(ownerId ? { development_owner_id: ownerId } : {}) };
      return invoke(async sessions => {
        if (!sessions.list) invalid('OFFICIAL_AGENTS_SESSION_LIST_UNAVAILABLE');
        const page = await sessions.list({ metadata, limit: 100, order: 'desc' }, requestOptions({ signal }));
        const matches = (page.data ?? []).filter(item => Object.entries(metadata).every(([key, value]) => item.metadata?.[key] === value));
        return { session: matches.length === 1 && !page.has_more ? matches[0] : null, matches, ambiguous: matches.length > 1 || Boolean(page.has_more), hasMore: Boolean(page.has_more), absenceIsConclusive: false };
      });
    },
    async sendInput(sessionId, text, { idempotencyKey, signal } = {}) {
      identifier(sessionId);
      if (typeof text !== 'string' || !text.trim()) invalid();
      if (idempotencyKey != null) stringValue(idempotencyKey, { max: 200 });
      const body = boundedJSON({ events: [{ type: 'agent.session.input.message', input: [{ role: 'user', content: [{ type: 'input_text', text }] }] }], ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) });
      await invoke(sessions => sessions.events.create(sessionId, body, requestOptions({ signal })));
      // 202 means accepted; it does not mean the turn completed.
      return { accepted: true };
    },
    openEventStream(sessionId, options = {}) {
      identifier(sessionId);
      return invoke(sessions => sessions.events.stream(sessionId, requestOptions(options)));
    },
    async streamTurn(sessionId, text, { onEvent, idempotencyKey, signal } = {}) {
      if (typeof onEvent !== 'function') invalid();
      const stream = await api.openEventStream(sessionId, { signal });
      let terminal = null;
      try {
        // Subscribe before submitting input; never replay automatically after uncertainty.
        await api.sendInput(sessionId, text, { idempotencyKey, signal });
        for await (const event of stream) {
          await onEvent(event);
          if (isRootTerminalEvent(event)) { terminal = event; break; }
        }
        if (!terminal) invalid('AGENTS_STREAM_ENDED_WITHOUT_TERMINAL', 'La conexión terminó antes del resultado. Consultá el historial antes de reenviar.');
        return terminal;
      } catch (error) { throw providerFailure(PROVIDER, error); }
      finally { stream.controller?.abort(); }
    },
    async listItems(sessionId, { after, limit = 100, order = 'asc', signal } = {}) {
      identifier(sessionId);
      integer(limit, { min: 1, max: 100 });
      if (!['asc', 'desc'].includes(order)) invalid();
      if (after != null) identifier(after);
      return invoke(async sessions => {
        const page = await sessions.items.list(sessionId, { limit, order, ...(after ? { after } : {}) }, requestOptions({ signal }));
        return { data: page.data, has_more: page.has_more, last_id: page.last_id ?? page.data?.at(-1)?.id ?? null };
      });
    },
    async listTurns(sessionId, { after, limit = 100, order = 'desc', signal } = {}) {
      identifier(sessionId);
      integer(limit, { min: 1, max: 100 });
      if (!['asc', 'desc'].includes(order)) invalid();
      if (after != null) identifier(after);
      return invoke(async sessions => {
        if (!sessions.turns?.list) invalid('OFFICIAL_AGENTS_TURNS_UNAVAILABLE');
        const page = await sessions.turns.list(sessionId, { limit, order, ...(after ? { after } : {}) }, requestOptions({ signal }));
        return { data: page.data, has_more: page.has_more, last_id: page.last_id ?? page.data?.at(-1)?.id ?? null };
      });
    },
    retrieveTurn(sessionId, turnId, options = {}) {
      identifier(sessionId); identifier(turnId);
      return invoke(sessions => {
        if (!sessions.turns?.retrieve) invalid('OFFICIAL_AGENTS_TURNS_UNAVAILABLE');
        return sessions.turns.retrieve(turnId, { session_id: sessionId }, requestOptions(options));
      });
    },
    async cancelSession(sessionId, options = {}) {
      identifier(sessionId);
      await invoke(sessions => sessions.events.create(sessionId, { events: [{ type: 'agent.session.input.cancel' }] }, requestOptions(options)));
      return { accepted: true };
    },
    async respondToAction(sessionId, action, text, {idempotencyKey,signal}={}) {
      identifier(sessionId);if(typeof text!=='string'||!text.trim())invalid();
      let event;
      if(action?.type==='function_call')event={type:'agent.session.input.tool_result',call_id:action.call_id,turn_id:action.turn_id,success:true,output:text};
      else if(action?.type==='mcp_approval_request') {
        const normalized=text.trim().toLocaleLowerCase('es');
        const decision=['aprobar','autorizar','sí','si'].includes(normalized)?'approve':['rechazar','denegar','no'].includes(normalized)?'deny':['cancelar'].includes(normalized)?'cancel':null;
        if(!decision)invalid('EXPLICIT_APPROVAL_REQUIRED','Respondé Aprobar, Rechazar o Cancelar para resolver esta autorización.');
        event={type:'agent.session.input.mcp_approval_request_result',request_id:action.request_id,response:{type:'mcp_tool_call',decision}};
      } else invalid('UNSUPPORTED_REQUIRED_ACTION','Esta acción requiere reconectar el entorno o detener el turno.');
      await invoke(sessions=>sessions.events.create(sessionId,{events:[event],...(idempotencyKey?{'Idempotency-Key':idempotencyKey}:{})},requestOptions({signal})));
      return {accepted:true};
    },
  };
  return Object.freeze(api);
}
