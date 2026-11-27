import { isFlowImageUrl, waitsForGuestMessage } from "./flow-model.mjs";
import { asText, getPath, getVariable, renderTemplate } from "./flow-variables.mjs";
import { createSimulationContext } from './simulation-context.mjs';
import { isNewReservationStep, runNewReservation } from './new-reservation-logic.mjs';
import { reservationInteractionReply } from './reservation-media.mjs';
import { FLOW_SESSION_VARIABLE, FLOW_USER_MESSAGE_VARIABLE, FLOW_USER_MESSAGE_HISTORY_VARIABLE, FLOW_ASSISTANT_MESSAGE_VARIABLE, FLOW_CONVERSATION_HISTORY_VARIABLE, getFlowHttpApi, isHttpApiStep, resolveHttpStepInputs, resolveHttpStepOutputs, writeHttpOutput } from "./flow-http.mjs";

const MAX_STEPS = 50;
const MAX_HISTORY_STEPS = 2000;
const MAX_GUEST_HISTORY_MESSAGES = 20;
const MAX_GUEST_HISTORY_BYTES = 16 * 1024;
const MAX_CONVERSATION_MESSAGE_LENGTH = 4096;
const utf8 = new TextEncoder();

function appendGuestMessage(previous, message) {
  const messages = [...previous, message].slice(-MAX_GUEST_HISTORY_MESSAGES);
  while (messages.length && utf8.encode(JSON.stringify(messages)).byteLength > MAX_GUEST_HISTORY_BYTES) messages.shift();
  return messages;
}

function appendConversationMessage(previous, role, content) {
  let contextual = content.slice(0, MAX_CONVERSATION_MESSAGE_LENGTH);
  if (/[\uD800-\uDBFF]$/u.test(contextual)) contextual = contextual.slice(0, -1);
  const messages = [...previous, { role, content: contextual }].slice(-MAX_GUEST_HISTORY_MESSAGES);
  while (messages.length && utf8.encode(JSON.stringify(messages)).byteLength > MAX_GUEST_HISTORY_BYTES) messages.shift();
  return messages;
}

function asNumber(value) {
  if (typeof value === "number") return value;
  return typeof value === "string" && value.trim() ? Number(value) : NaN;
}

function equals(left, right) {
  if (left === right) return true;
  if (typeof left === "number") return Number.isFinite(left) && left === asNumber(right);
  if (typeof left === "boolean") return String(left) === right;
  if (left === null) return right === "null";
  return false;
}

function conditionMatches(condition, readVariable) {
  const left = readVariable(condition.variable);
  if (condition.operator === "exists") return left != null;
  if (condition.operator === "not_exists") return left == null;
  if (left === undefined) return false;

  const right = renderTemplate(condition.value, readVariable, true, false);
  if (right === undefined) return false;
  switch (condition.operator) {
    case "equals":
      return equals(left, right);
    case "not_equals":
      return !equals(left, right);
    case "contains":
      if (Array.isArray(left)) return left.some((item) => equals(item, right));
      return typeof left === "string" && right != null && left.includes(asText(right));
    case "greater_than":
    case "less_than": {
      const first = asNumber(left);
      const second = asNumber(right);
      if (!Number.isFinite(first) || !Number.isFinite(second)) return false;
      return condition.operator === "greater_than" ? first > second : first < second;
    }
    default:
      return false;
  }
}

export function isHttpStepResult(value) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    (value.status === null || Number.isInteger(value.status) && value.status >= 100 && value.status <= 599) &&
    Object.hasOwn(value, "body");
}

export function simulateFlow({ flow, flows = [], genericApis = [], stepsInputs = {}, stepInputHistory, sessionId, initialContext, assistantEvents = [] }) {
  const availableFlows = new Map(flows.map((item) => [item.id, item]));
  if (flow) availableFlows.set(flow.id, flow);
  const trace = [];
  const variables = Object.create(null);
  const context = createSimulationContext(initialContext);
  if (Object.keys(context).length) variables.contexto = { ...context };
  variables[FLOW_USER_MESSAGE_VARIABLE] = "";
  variables[FLOW_USER_MESSAGE_HISTORY_VARIABLE] = [];
  variables[FLOW_ASSISTANT_MESSAGE_VARIABLE] = "";
  variables[FLOW_CONVERSATION_HISTORY_VARIABLE] = [];
  const emitAssistantMessage = (message) => {
    if (typeof message !== "string" || !message.trim()) return;
    variables[FLOW_ASSISTANT_MESSAGE_VARIABLE] = message;
    variables[FLOW_CONVERSATION_HISTORY_VARIABLE] = appendConversationMessage(variables[FLOW_CONVERSATION_HISTORY_VARIABLE], "assistant", message);
  };
  const hasSessionId = typeof sessionId === "string" && sessionId.trim().length > 0;
  if (hasSessionId) variables[FLOW_SESSION_VARIABLE] = sessionId;
  const visits = new Map();
  const emittedEvents = new Set();
  const result = (status) => ({ status, trace, variables });

  let currentFlow = flow;
  let stepId = flow?.startStepId;
  let arrivedFromAnotherFlow = false;
  let stepsWithoutGuestReply = 0;
  let lastReservationPresentation = null;
  for (let index = 0; index < MAX_HISTORY_STEPS; index++) {
    if (stepsWithoutGuestReply >= MAX_STEPS) return { ...result("limit"), limitReason: "turn" };
    stepsWithoutGuestReply++;
    const step = currentFlow?.steps?.find((item) => item.id === stepId);
    if (!step) {
      const entry = trace.at(-1) ?? { flowId: currentFlow?.id, stepId };
      entry.error = "No se encontró el paso de destino.";
      if (!trace.length) trace.push(entry);
      return result("error");
    }

    const visitKey = `${currentFlow.id}:${step.id}`;
    const visitIndex = visits.get(visitKey) ?? 0;
    visits.set(visitKey, visitIndex + 1);
    const entry = {
      flowId: currentFlow.id,
      flowName: currentFlow.name,
      stepId: step.id,
      visitIndex,
      stepName: step.name,
      type: step.type,
      missingVariables: [],
    };
    trace.push(entry);
    const localVariables = Object.create(null);
    const stepScoped = new Set((currentFlow.variables ?? [])
      .filter((variable) => variable.scope === "step" && variable.stepId === step.id)
      .map((variable) => variable.name));
    const readVariable = (name, options) => {
      const key = typeof name === "string" ? name.trim() : "";
      const keyRoot = key.split(/[.\[]/, 1)[0];
      const systemVariable = [FLOW_USER_MESSAGE_VARIABLE, FLOW_USER_MESSAGE_HISTORY_VARIABLE, FLOW_ASSISTANT_MESSAGE_VARIABLE, FLOW_CONVERSATION_HISTORY_VARIABLE].includes(keyRoot) || hasSessionId && keyRoot === FLOW_SESSION_VARIABLE;
      const scoped = (stepScoped.has(key) || stepScoped.has(keyRoot)) && !systemVariable;
      const value = getVariable(scoped ? localVariables : variables, key);
      if (value === undefined) {
        if (key && !options?.optional && !entry.missingVariables.includes(key)) entry.missingVariables.push(key);
      }
      return value;
    };
    const fail = (message) => {
      entry.error = message;
      return result("error");
    };
    const bindings = step.outputs ?? [];
    const stepHistory = stepInputHistory?.[visitKey] ?? stepInputHistory?.[step.id] ?? [];
    const hasFixture = stepInputHistory ? Object.hasOwn(stepHistory, visitIndex) : Object.hasOwn(stepsInputs, step.id);
    let fixture = stepInputHistory ? stepHistory[visitIndex] : stepsInputs[step.id];

    const http = isHttpApiStep(step);
    const receivesReply = waitsForGuestMessage(step);
    const currentMessage = variables[FLOW_USER_MESSAGE_VARIABLE];
    const reuseCondition = step.useCurrentMessageCondition;
    const reuseCurrentMessage = receivesReply && step.useCurrentMessage === true && arrivedFromAnotherFlow &&
      step.id === currentFlow.startStepId && (reuseCondition ? conditionMatches(reuseCondition, readVariable) : visitIndex === 0) &&
      typeof currentMessage === "string" && currentMessage.trim().length > 0;
    arrivedFromAnotherFlow = false;
    const api = http ? getFlowHttpApi(currentFlow, step.operation, genericApis) : null;
    let httpError = false;

    if (step.type === "whatsapp") {
      if ((typeof step.message !== "string" || !step.message.trim()) && !receivesReply) {
        return fail("El paso necesita un mensaje de WhatsApp o esperar una respuesta del huésped.");
      }
      entry.message = renderTemplate(step.message, readVariable);
      const presentsReservationMessage = currentFlow.steps.some(isNewReservationStep) ||
        /^\s*\{\{\s*nr_message\s*\}\}\s*$/u.test(step.message || '');
      if (presentsReservationMessage && entry.message === lastReservationPresentation?.message &&
          lastReservationPresentation.attachments.length) {
        entry.attachments = structuredClone(lastReservationPresentation.attachments);
      }
      emitAssistantMessage(entry.message);
      if (receivesReply && hasSessionId && Array.isArray(assistantEvents)) {
        const notifications = [];
        for (const event of assistantEvents) {
          if (!event || event.sessionId !== sessionId || event.flowId !== currentFlow.id || event.stepId !== step.id || event.visitIndex !== visitIndex ||
              typeof event.id !== 'string' || !event.id.trim() || event.id.length > 200 || emittedEvents.has(event.id) ||
              typeof event.texto !== 'string' || !event.texto.trim() || event.texto.length > MAX_CONVERSATION_MESSAGE_LENGTH ||
              event.contexto != null && (typeof event.contexto !== 'object' || Array.isArray(event.contexto))) continue;
          let context;
          try { const encoded = JSON.stringify(event.contexto || {});if (utf8.encode(encoded).byteLength > 300000) continue;context = JSON.parse(encoded); }
          catch { continue; }
          emittedEvents.add(event.id);
          notifications.push({ ...event, contexto: context });
        }
        if (notifications.length) {
          const prelude = { ...entry };
          entry.message = '';
          trace[trace.length - 1] = prelude;
          for (const event of notifications) {
            variables.contexto = { ...(variables.contexto || {}), ...event.contexto };
            trace.push({ flowId:currentFlow.id,flowName:currentFlow.name,stepId:step.id,stepName:'Respuesta del anfitrión',visitIndex,
              type:'event',assistantEventId:event.id,message:event.texto,missingVariables:[] });
            emitAssistantMessage(event.texto);
          }
          trace.push(entry);
        }
      }
      if (receivesReply && bindings.some(({ value }) => value !== "reply")) {
        return fail("Usá la respuesta de WhatsApp como origen de cada salida.");
      }
      const rawReply = reuseCurrentMessage ? currentMessage : fixture;
      const mediaReply = rawReply && typeof rawReply === 'object' && !Array.isArray(rawReply) ? reservationInteractionReply({...rawReply.interaction,label:rawReply.text}) : null;
      const incomingReply = mediaReply ? mediaReply.text : rawReply;
      if (receivesReply && !hasFixture && !reuseCurrentMessage) {
        entry.awaitingInput = "reply";
        return result("awaiting_input");
      }
      if (receivesReply && typeof incomingReply !== "string") {
        return fail("Ingresá una respuesta de WhatsApp en texto.");
      }
      if (receivesReply) {
        entry.reply = incomingReply;
        if(mediaReply)entry.interaction=mediaReply.interaction;
        if(!reuseCurrentMessage)variables.nr_interaction=mediaReply?.interaction||null;
        if (reuseCurrentMessage) entry.reusedCurrentMessage = true;
        variables[FLOW_USER_MESSAGE_VARIABLE] = incomingReply;
        if (!reuseCurrentMessage) {
          stepsWithoutGuestReply = 0;
          variables[FLOW_USER_MESSAGE_HISTORY_VARIABLE] = appendGuestMessage(variables[FLOW_USER_MESSAGE_HISTORY_VARIABLE], incomingReply);
          variables[FLOW_CONVERSATION_HISTORY_VARIABLE] = appendConversationMessage(variables[FLOW_CONVERSATION_HISTORY_VARIABLE], "user", incomingReply);
        }
      }
    } else if (http) {
      if (!api) return fail("No se encontró la solicitud HTTP de este paso.");
      entry.operation = api.name || api.id;
      entry.httpMethod = api.request.method;
      entry.inputs = resolveHttpStepInputs(step, api, readVariable);
      if (!hasFixture) {
        entry.awaitingInput = "http";
        return result("awaiting_input");
      }
      if (!isHttpStepResult(fixture)) return fail("La respuesta HTTP necesita un código y un cuerpo.");
      httpError = fixture.ok === false || !(fixture.status >= 200 && fixture.status < 300);
      entry.httpStatus = fixture.status;
      entry.httpDurationMs = fixture.durationMs;
      entry.httpError = httpError ? fixture.error || "La solicitud HTTP tomó la salida de error." : "";
    } else if (isNewReservationStep(step)) {
      entry.operation = step.operation;
      entry.inputs = Object.fromEntries((step.inputs ?? []).map(({name,value}) => [name.trim(),renderTemplate(value,readVariable,true,false)]));
      try {
        fixture = runNewReservation(entry.inputs.action, {
          state: variables.nueva_reserva,
          response: variables.nr_response,
          message: variables[FLOW_USER_MESSAGE_VARIABLE],
          previous: variables[FLOW_ASSISTANT_MESSAGE_VARIABLE],
          context: variables.contexto || {},
          interaction: variables.nr_interaction,
        });
        variables.nr_attachments=Array.isArray(fixture.attachments)?structuredClone(fixture.attachments):[];
        lastReservationPresentation = {
          message: fixture.message,
          attachments: structuredClone(variables.nr_attachments),
        };
      } catch {
        return fail('No se pudo resolver la etapa de nueva reserva. Conservá el borrador y revisá la operación local.');
      }
    } else if (step.type === "api") {
      if (typeof step.operation !== "string" || !step.operation.trim()) {
        return fail("El paso necesita una operación de API.");
      }
      entry.operation = step.operation;
      entry.inputs = Object.fromEntries((step.inputs ?? []).map(({ name, value }) => [
        name.trim(), renderTemplate(value, readVariable, true),
      ]));
      if (!hasFixture) {
        entry.awaitingInput = "api";
        return result("awaiting_input");
      }
      if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
        return fail("Ingresá un objeto JSON como respuesta de la API.");
      }
    } else if (step.type === "image") {
      if (!isFlowImageUrl(step.imageUrl)) return fail("Ingresá una URL HTTPS válida para la imagen.");
      entry.imageUrl = step.imageUrl.trim();
      entry.message = renderTemplate(step.message, readVariable);
      emitAssistantMessage(entry.message);
    } else {
      return fail("El tipo de paso no está disponible.");
    }

    if (http && httpError && step.preserveOutputsOnError === true) {
      entry.outputs = {};
    } else if (step.type === "whatsapp" && !receivesReply) {
      entry.outputs = {};
    } else {
      entry.outputs = http ? resolveHttpStepOutputs(step, api, fixture) : Object.fromEntries(bindings.map(({ name, value }) => [
        name.trim(), step.type === "api" ? getPath(fixture, value) : entry.reply,
      ]));
    }
    for (const [name, value] of Object.entries(entry.outputs)) {
      if ([FLOW_ASSISTANT_MESSAGE_VARIABLE, FLOW_CONVERSATION_HISTORY_VARIABLE].includes(name.split(/[.\[]/, 1)[0])) {
        delete entry.outputs[name];
        if (value !== undefined) entry.ignoredConversationContextOutput = true;
        continue;
      }
      if (name.split(/[.\[]/, 1)[0] === FLOW_USER_MESSAGE_HISTORY_VARIABLE) {
        delete entry.outputs[name];
        if (value !== undefined) entry.ignoredUserMessageHistoryOutput = true;
        continue;
      }
      if (name.split(/[.\[]/, 1)[0] === FLOW_USER_MESSAGE_VARIABLE) {
        if (name !== FLOW_USER_MESSAGE_VARIABLE || value !== variables[FLOW_USER_MESSAGE_VARIABLE]) {
          delete entry.outputs[name];
          if (value !== undefined) entry.ignoredUserMessageOutput = true;
        }
        continue;
      }
      if (hasSessionId && name.split(/[.\[]/, 1)[0] === FLOW_SESSION_VARIABLE) {
        if (name !== FLOW_SESSION_VARIABLE || value !== sessionId) {
          delete entry.outputs[name];
          if (value !== undefined) entry.ignoredSessionOutput = true;
        }
        continue;
      }
      const scoped = stepScoped.has(name) || http && stepScoped.has(name.split(".", 1)[0]);
      const target = scoped ? localVariables : variables;
      if (http) writeHttpOutput(target, name, value);
      else target[name] = value;
    }

    const condition = httpError ? null : step.conditions?.find((item) => conditionMatches(item, readVariable));
    const destination = httpError ? step.errorNextStepId : condition ? condition.nextStepId : step.defaultNextStepId;
    entry.matchedCondition = condition?.id ?? null;
    entry.nextStepId = destination || "";
    if (!destination) return result("finished");
    if (destination.startsWith("flow:")) {
      arrivedFromAnotherFlow = destination.slice(5) !== currentFlow.id;
      currentFlow = availableFlows.get(destination.slice(5));
      if (!currentFlow) return fail("No se encontró el flujo de destino.");
      stepId = currentFlow.startStepId;
    } else {
      stepId = destination;
    }
  }
  return { ...result("limit"), limitReason: "history" };
}
