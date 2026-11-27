import { createCondition, createFlow, createStep } from "./flow-model.mjs";
import { FLOW_SESSION_VARIABLE, FLOW_USER_MESSAGE_VARIABLE } from "./flow-http.mjs";
import { createHttpApiConfig } from "./http-api.mjs";

export const HANDLER0_DEMO_KEY = "handler0-session-demo";
const backendOrigin = "https://viproomertest5.vercel.app";
const handlerPath = "/api/chatExtractWithRespuestaIAHandler0";

function handlerOutputs() {
  return [output("$.intencion", "intencion"), output("$.respuesta_ia", "respuesta_handler0")];
}

function output(path, name) {
  return { id: globalThis.crypto.randomUUID(), source: "body", path, name, type: "text", missing: "clear" };
}

function api(id, name, path, extraBody, outputs) {
  return {
    id, name, scope: "exclusive", outputs,
    request: {
      ...createHttpApiConfig(), method: "POST", url: `${backendOrigin}${path}`, bodyFormat: "json", timeoutMs: 18000,
      body: JSON.stringify({ session_id: `{{${FLOW_SESSION_VARIABLE}}}`, user_message: `{{${FLOW_USER_MESSAGE_VARIABLE}}}`, ...extraBody }, null, 2),
    },
  };
}

export function createHandler0Demo() {
  const flow = createFlow();
  const [inbound] = flow.steps;
  const entry = createStep("api");
  const handler = createStep("api");
  const reply = createStep();
  const entryApi = api("studio_demo_entrypoint", "entryPoint", "/api/entryPoint", {}, [
    output("$.session_id", "session_id_entrypoint"), output("$.idioma", "idioma"),
  ]);
  const handlerApi = api("studio_demo_handler0", "HANDLER0", handlerPath, { respuesta_ia: "" }, handlerOutputs());

  return addConversationLoop({
    ...flow,
    name: "Probar entryPoint y HANDLER0",
    exampleKey: HANDLER0_DEMO_KEY,
    apis: [entryApi, handlerApi],
    steps: [
      { ...inbound, name: "Recibir primer mensaje del huésped", waitForReply: true, defaultNextStepId: entry.id },
      { ...entry, name: "Crear sesión con entryPoint", apiMode: "http", operation: entryApi.id, conditions: [{
        ...createCondition(), variable: "session_id_entrypoint", operator: "equals", value: `{{${FLOW_SESSION_VARIABLE}}}`, nextStepId: handler.id,
      }] },
      { ...handler, name: "Detectar intención con HANDLER0", apiMode: "http", operation: handlerApi.id, defaultNextStepId: reply.id },
      { ...reply, name: "Mostrar respuesta de HANDLER0", message: "{{respuesta_handler0}}" },
    ],
  });
}

function addConversationLoop(flow) {
  const handler = flow.steps[2];
  const reply = flow.steps[3];
  const continuation = createStep("api");
  const handlerApi = flow.apis.find((definition) => definition.id === handler.operation);
  const body = JSON.parse(handlerApi.request.body);
  body.user_message = `{{${FLOW_USER_MESSAGE_VARIABLE}}}`;
  body.respuesta_ia = "{{respuesta_previa}}";

  return {
    ...flow,
    apis: flow.apis.map((definition) => definition === handlerApi
      ? { ...definition, request: { ...definition.request, body: JSON.stringify(body, null, 2) } }
      : definition),
    steps: [
      ...flow.steps.slice(0, 2),
      { ...handler, httpInputs: [{ name: "respuesta_previa", value: "" }] },
      { ...reply, waitForReply: true, defaultNextStepId: continuation.id },
      { ...continuation, name: "Continuar conversación con HANDLER0", apiMode: "http", operation: handlerApi.id,
        httpInputs: [{ name: "respuesta_previa", value: "{{respuesta_handler0}}" }], defaultNextStepId: reply.id },
    ],
  };
}

function configurationJson(value) {
  return JSON.stringify(value, (key, item) => {
    if (key === "body" && typeof item === "string") {
      try { return JSON.parse(item); } catch { return item; }
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]]));
  });
}

function sameStep(actual, expected) {
  return configurationJson(actual) === configurationJson({ ...expected, id: actual.id });
}

function sameApi(actual, expected) {
  if (!Array.isArray(actual?.outputs) || actual.outputs.length !== expected.outputs.length) return false;
  const outputs = expected.outputs.map((mapping, index) => ({ ...mapping, id: actual.outputs[index]?.id }));
  return configurationJson(actual) === configurationJson({ ...expected, outputs });
}

function isOriginalFourStepDemo(flow) {
  if (flow?.exampleKey !== HANDLER0_DEMO_KEY || !Array.isArray(flow.steps) || flow.steps.length !== 4 ||
      !Array.isArray(flow.apis) || flow.apis.length !== 2) return false;
  const namedRecord = (record) => record && typeof record === "object" && !Array.isArray(record) && typeof record.id === "string" && record.id.length > 0;
  if (!flow.steps.every(namedRecord) || !flow.apis.every(namedRecord) || flow.variables?.length || flow.prompts?.length) return false;
  const [receive, entry, handler, reply] = flow.steps;
  if (!receive?.id || flow.startStepId !== receive.id || new Set(flow.steps.map(({ id }) => id)).size !== 4) return false;
  const legacy = Array.isArray(receive.outputs) && receive.outputs.length === 1 && receive.outputs[0]?.name === "mensaje_huesped";
  const expectedReceive = {
    ...createStep(), name: "Recibir primer mensaje del huésped", defaultNextStepId: entry.id,
    ...(legacy ? { outputs: [{ id: receive.outputs[0].id, name: "mensaje_huesped", value: "reply" }],
      ...(receive.waitForReply === true ? { waitForReply: true } : {}) } : { waitForReply: true }),
  };
  const expectedEntry = {
    ...createStep("api"), name: "Crear sesión con entryPoint", apiMode: "http", operation: "studio_demo_entrypoint",
    conditions: [{ ...createCondition(), id: entry.conditions?.[0]?.id, variable: "session_id_entrypoint", operator: "equals",
      value: `{{${FLOW_SESSION_VARIABLE}}}`, nextStepId: handler.id }],
  };
  const expectedHandler = {
    ...createStep("api"), name: "Detectar intención con HANDLER0", apiMode: "http", operation: "studio_demo_handler0", defaultNextStepId: reply.id,
  };
  const expectedReply = { ...createStep(), name: "Mostrar respuesta de HANDLER0", message: "{{respuesta_handler0}}",
    ...(reply.waitForReply === false ? { waitForReply: false } : {}) };
  if (![expectedReceive, expectedEntry, expectedHandler, expectedReply].every((step, index) => sameStep(flow.steps[index], step))) return false;

  const expectedEntryApi = api("studio_demo_entrypoint", "entryPoint", "/api/entryPoint", {}, [
    output("$.session_id", "session_id_entrypoint"), output("$.idioma", "idioma"),
  ]);
  const expectedHandlerApi = api("studio_demo_handler0", "HANDLER0", handlerPath, { respuesta_ia: "" }, handlerOutputs());
  if (legacy) {
    for (const definition of [expectedEntryApi, expectedHandlerApi]) {
      const body = JSON.parse(definition.request.body);
      body.user_message = "{{mensaje_huesped}}";
      definition.request.body = JSON.stringify(body);
    }
  }
  return sameApi(flow.apis[0], expectedEntryApi) && sameApi(flow.apis[1], expectedHandlerApi);
}

export function upgradeHandler0Demo(flow) {
  return isOriginalFourStepDemo(flow) ? addConversationLoop(flow) : flow;
}
