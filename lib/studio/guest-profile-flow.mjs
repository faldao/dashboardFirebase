import { createCondition, createFlow, createStep } from './flow-model.mjs';
import { createHttpApiConfig } from './http-api.mjs';
import { getFlowHttpApi, isHttpApiStep } from './flow-http.mjs';
import { canSaveFlowVersion, publishFlowVersion } from './flow-versions.mjs';
import { GUEST_ASSISTANCE_DOMAINS } from './guest-assistance-flows.mjs';
import { RESERVATION_IDENTIFICATION_FLOW_KEY, RESERVATION_IDENTIFICATION_CREDENTIAL_ID } from './reservation-identification-flow.mjs';

export const GUEST_PROFILE_FLOW_KEY = 'guest-contact-verification-v1';
export const GUEST_PROFILE_VERSION = 1;
const ORIGIN = 'https://viproomertest5.vercel.app';
const uid = () => globalThis.crypto.randomUUID();
const route = (variable, value, nextStepId) => ({ ...createCondition(), variable, value, nextStepId });
const snapshot = (flow, now) => canSaveFlowVersion(flow) ? publishFlowVersion(flow, { activate: false, now }) : flow;
const familyKey = domain => domain === 'other' ? 'guest-assistance-hub-v1' : `guest-assistance-${domain}-v1`;
const variableTypes = {
  variables_conversacion: 'json', contacto_persona: 'json', preferencias_contacto: 'json', estado_contacto: 'text',
  nombre_contacto: 'text', telefono_contacto: 'text', email_contacto: 'text',
  propiedad_id: 'text', propiedad_nombre: 'text', unidades_id: 'json', unidades_nombre: 'json',
  fecha_ingreso: 'date', fecha_salida: 'date',
};
const contactFlowVariables = {
  estado_registro: 'text', respuesta_reservas: 'text', datos_reserva: 'json', contacto_huesped: 'json', reserva_identificada: 'json',
  telefono: 'text', email: 'text', nombre_titular: 'text',
  datos_contacto_faltantes: 'json', requiere_identificacion: 'boolean', intencion_asistencia: 'text', ruta_asistencia: 'text',
  estado_asistencia: 'text', requiere_reserva: 'boolean', reserva_verificada: 'boolean', requiere_accion: 'boolean',
  datos_asistencia: 'json', contexto_asistencia: 'json', respuesta_asistencia: 'text', solicitud_asistencia: 'json',
  prompt_asistencia: 'text', componente_asistencia: 'text', reserva_asistencia: 'json',
};
const profileMappings = [
  ['$.conversation_variables', 'variables_conversacion', 'json'],
  ['$.conversation_profile', 'contacto_persona', 'json'],
  ['$.contact_preferences', 'preferencias_contacto', 'json'],
  ['$.contact_stage', 'estado_contacto', 'text'],
  ['$.conversation_variables.contact_name', 'nombre_contacto', 'text'],
  ['$.conversation_variables.phone', 'telefono_contacto', 'text'],
  ['$.conversation_variables.email', 'email_contacto', 'text'],
  ['$.conversation_variables.property_id', 'propiedad_id', 'text'],
  ['$.conversation_variables.property_name', 'propiedad_nombre', 'text'],
  ['$.conversation_variables.unit_ids', 'unidades_id', 'json'],
  ['$.conversation_variables.unit_names', 'unidades_nombre', 'json'],
  ['$.conversation_variables.checkin_date', 'fecha_ingreso', 'text'],
  ['$.conversation_variables.checkout_date', 'fecha_salida', 'text'],
];
const mapping = (path, name, type = 'auto') => ({ id: uid(), source: 'body', path, name, type, missing: 'null' });

function endpoint(api, path) {
  try {
    const url = new URL(api?.request?.url);
    return api.request.method === 'POST' && api.request.bodyFormat === 'json' && api.request.authType === 'bearer' &&
      api.request.credentialId === RESERVATION_IDENTIFICATION_CREDENTIAL_ID && url.origin === ORIGIN &&
      url.pathname.replace(/\.(?:mjs|js)$/u, '') === path && !url.search && !url.hash;
  } catch { return false; }
}

function withMappings(api) {
  const outputs = [...(api.outputs || [])];
  for (const [path, name, type] of profileMappings) {
    // Preserve operator aliases and existing canonical mappings in identification.
    if (outputs.some(item => item.name === name)) continue;
    outputs.push(mapping(path, name, type));
  }
  return outputs.length === (api.outputs || []).length ? api : { ...api, outputs };
}

function withChosenContactAliases(api) {
  if (!endpoint(api, '/api/reservationGuest')) return api;
  let changed = false;
  const outputs = (api.outputs || []).map(output => {
    if (output.source !== 'body' || output.type !== 'text') return output;
    const path = output.name === 'telefono' && output.path === '$.guest.phone' ? '$.conversation_variables.phone'
      : output.name === 'email' && output.path === '$.guest.email' ? '$.conversation_variables.email' : null;
    if (!path) return output;
    changed = true;
    return { ...output, path };
  });
  return changed ? { ...api, outputs } : api;
}

function withGuestHistory(api) {
  if (!endpoint(api, '/api/reservationGuest') || typeof api.request.body !== 'string' || /"historial_usuario"\s*:/u.test(api.request.body)) return api;
  const body = api.request.body;
  if (!['"session_id"', '"user_message"', '"datos"', '{{session_id}}'].every(part => body.includes(part)) || !body.trim().startsWith('{') || !body.trim().endsWith('}')) return api;
  return { ...api, request: { ...api.request, body: body.replace(/\s*\}\s*$/u, ',\n  "historial_usuario": {{user_message_history}}\n}') } };
}

function withVariables(flow) {
  const variables = [...(flow.variables || [])];
  for (const [name, type] of Object.entries(variableTypes)) if (!variables.some(item => item.name === name)) {
    variables.push({ id: uid(), name, type, scope: 'session', stepId: '' });
  }
  return variables.length === (flow.variables || []).length ? flow : { ...flow, variables };
}

function phaseApi(genericApis, phase) {
  return genericApis.find(api => endpoint(api, '/api/guestAssistance') && api.guestAssistancePhase === phase);
}

function assistanceStep(apis, phase, name) {
  return { ...createStep('api'), name, apiMode: 'http', operation: apis[phase].id, color: '#2563eb',
    httpInputs: [{ name: 'domain', value: 'other' }, { name: 'respuesta_previa', value: '{{respuesta_asistencia}}', fallbackValue: '' }],
    promptId: phase === 'intent' ? 'GUEST_ASSISTANCE_INTENT' : phase === 'respond' ? 'GUEST_ASSISTANCE_CONVERSATIONAL' : '',
  };
}

function makeGuestApi() {
  return withMappings({ id: 'guest_profile_reservation_guest_v1', name: 'Consultar y elegir datos de contacto', scope: 'exclusive',
    request: { ...createHttpApiConfig(), method: 'POST', url: `${ORIGIN}/api/reservationGuest`, bodyFormat: 'json', timeoutMs: 20000,
      authType: 'bearer', credentialId: RESERVATION_IDENTIFICATION_CREDENTIAL_ID,
      body: '{\n  "session_id": "{{session_id}}",\n  "user_message": "{{user_message}}",\n  "respuesta_ia": "{{respuesta_reservas}}",\n  "datos": {{datos_reserva}},\n  "historial_usuario": {{user_message_history}}\n}',
    },
    outputs: [mapping('$.status', 'estado_registro', 'text'), mapping('$.respuesta_ia', 'respuesta_reservas', 'text'),
      mapping('$.datos', 'datos_reserva', 'json'), mapping('$.guest', 'contacto_huesped', 'json'),
      mapping('$.conversation_variables.phone', 'telefono', 'text'), mapping('$.conversation_variables.email', 'email', 'text'), mapping('$.datos.guest_name', 'nombre_titular', 'text'),
      mapping('$.reservation', 'reserva_identificada', 'json'), mapping('$.missing_fields', 'datos_contacto_faltantes', 'json'),
      mapping('$.requires_identification', 'requiere_identificacion', 'boolean')],
  });
}

export function createGuestProfileFlow({ ids, identificationId, apis }) {
  const flow = createFlow(), api = makeGuestApi();
  const register = { ...createStep('api'), name: 'Comparar y guardar el contacto elegido', apiMode: 'http', operation: api.id,
    color: '#7c3aed', httpInputs: [{ name: 'respuesta_reservas', value: '{{respuesta_reservas}}', fallbackValue: '' }, { name: 'datos_reserva', value: '{{datos_reserva}}', fallbackValue: null }] };
  const ask = { ...createStep(), name: 'Preguntar la preferencia y esperar', message: '{{respuesta_reservas}}', waitForReply: true };
  const intent = assistanceStep(apis, 'intent', 'Interpretar la respuesta o nueva consulta');
  const resume = assistanceStep(apis, 'resume', 'Retomar la consulta después del contacto');
  const general = assistanceStep(apis, 'respond', 'Responder sin imponer un formulario');
  const wait = { ...createStep(), name: 'Esperar la siguiente consulta', message: '{{respuesta_asistencia}}', waitForReply: true, defaultNextStepId: intent.id };
  const farewell = assistanceStep(apis, 'respond', 'Redactar despedida');
  const goodbye = { ...createStep(), name: 'Despedir al huésped', message: '{{respuesta_asistencia}}', waitForReply: false };
  const error = { ...createStep(), name: 'Informar dificultad y esperar', message: 'No pude completar la consulta de tus datos ahora. Conservé el contexto. Podés volver a intentarlo o seguir con otra consulta.', waitForReply: true, defaultNextStepId: intent.id };
  const routes = () => [route('ruta_asistencia', 'verify_contact', register.id), route('ruta_asistencia', 'identify_reservation', `flow:${identificationId}`),
    route('ruta_asistencia', 'farewell', farewell.id), route('ruta_asistencia', 'other', general.id),
    ...GUEST_ASSISTANCE_DOMAINS.filter(([domain]) => domain !== 'other').map(([domain]) => route('ruta_asistencia', domain, `flow:${ids[domain]}`))];
  register.conditions = [route('requiere_identificacion', true, `flow:${identificationId}`),
    route('estado_registro', 'collecting_contact', ask.id), route('estado_registro', 'unique', resume.id), route('estado_registro', 'ready', resume.id)];
  register.defaultNextStepId = error.id; register.errorNextStepId = error.id;
  ask.defaultNextStepId = intent.id;
  intent.conditions = [route('estado_asistencia', 'unavailable', error.id), ...routes()]; intent.defaultNextStepId = general.id;
  resume.conditions = [route('estado_asistencia', 'unavailable', error.id), ...routes()]; resume.defaultNextStepId = general.id;
  general.defaultNextStepId = wait.id; farewell.defaultNextStepId = goodbye.id;
  for (const step of [intent, resume, general, farewell]) step.errorNextStepId = error.id;
  return withVariables({ ...flow, name: 'Verificar datos de contacto', exampleKey: GUEST_PROFILE_FLOW_KEY,
    guestProfileVersion: GUEST_PROFILE_VERSION, status: 'development', startStepId: register.id,
    apis: [api], steps: [register, ask, intent, resume, general, wait, farewell, goodbye, error],
    variables: Object.entries(contactFlowVariables).map(([name, type]) => ({ id: uid(), name, type, scope: 'session', stepId: '' })),
    prompts: [{ id: 'GUEST_ASSISTANCE_INTENT', scope: 'generic' }, { id: 'GUEST_ASSISTANCE_CONVERSATIONAL', scope: 'generic' }],
  });
}

const knownFamilyNames = new Set(['Recibir consulta del huésped', 'Identificar intención y seleccionar proceso', 'Extraer datos de la consulta',
  'Consultar información operativa en Hosts', 'Validar y registrar solicitud confirmada', 'Redactar respuesta con información comprobada',
  'Responder y esperar siguiente consulta', 'Responder consulta general', 'Esperar aclaración del huésped', 'Redactar despedida', 'Despedir al huésped', 'Informar error y esperar reintento']);
function knownFamily(flow) {
  return flow?.guestAssistanceVersion === 1 && flow.exampleKey === familyKey(flow.guestAssistanceDomain) &&
    flow.steps?.every(step => knownFamilyNames.has(step.name)) && flow.steps.some(step => step.id === flow.startStepId) &&
    flow.steps.filter(step => step.type === 'whatsapp').every(step => !step.message || ['{{respuesta_asistencia}}', 'No pude completar la consulta en este momento. ¿Querés que volvamos a intentarlo?'].includes(step.message));
}

/** One-time, version-preserving upgrade for the built-in guest assistance family. */
export function ensureGuestProfileWorkspace(workspace, { now = Date.now() } = {}) {
  const warnings = [], flows = workspace.flows || [], generics = workspace.genericApis || [];
  const matches = domain => flows.filter(flow => flow.exampleKey === familyKey(domain));
  if (GUEST_ASSISTANCE_DOMAINS.some(([domain]) => matches(domain).length !== 1)) return { workspace, changed: false, warnings, eligible: false };
  const identifications = flows.filter(flow => flow.exampleKey === RESERVATION_IDENTIFICATION_FLOW_KEY);
  const profiles = flows.filter(flow => flow.exampleKey === GUEST_PROFILE_FLOW_KEY);
  if (identifications.length !== 1 || profiles.length > 1) return { workspace, changed: false, eligible: false, warnings: ['Revisá las definiciones de identificación y contacto antes de conectarlas.'] };
  const ids = Object.fromEntries(GUEST_ASSISTANCE_DOMAINS.map(([domain]) => [domain, matches(domain)[0].id]));
  const apis = Object.fromEntries(['intent', 'resume', 'respond'].map(phase => [phase, phaseApi(generics, phase)]));
  if (Object.values(apis).some(api => !api)) return { workspace, changed: false, eligible: false, warnings: ['Las APIs de asistencia fueron personalizadas; se conservó su configuración.'] };
  if (profiles[0]?.guestProfileVersion === GUEST_PROFILE_VERSION) return { workspace, changed: false, warnings, eligible: true, contactFlowId: profiles[0].id };
  if (profiles.length) return { workspace, changed: false, eligible: false, warnings: ['El flujo de contacto existente fue personalizado; no se reemplazó.'] };
  const identification = identifications[0];
  const register = identification.steps?.find(step => step.name === 'Importar y completar contacto del huésped');
  const currentDestination = register?.conditions?.find(condition => condition.variable === 'estado_registro' && condition.operator === 'equals' && condition.value === 'collecting_contact');
  const resume = identification.steps?.find(step => step.name === 'Reanudar la consulta original del huésped');
  if (identification.guestAssistanceVersion !== 1 || !register || !endpoint(getFlowHttpApi(identification, register.operation, generics), '/api/reservationGuest') || currentDestination?.nextStepId !== resume?.id) return { workspace, changed: false, eligible: false, warnings: ['La identificación fue personalizada; se conservó su continuación de contacto.'] };
  const profile = createGuestProfileFlow({ ids, identificationId: identification.id, apis });
  const target = `flow:${profile.id}`;
  const genericApis = generics.map(api => endpoint(api, '/api/guestAssistance') ? withMappings(api) : api);
  const changedFlowIds = [];
  const updated = flows.map(flow => {
    if (flow.id !== identification.id && !Object.values(ids).includes(flow.id)) return flow;
    if (flow.id !== identification.id && !knownFamily(flow)) { warnings.push(`El flujo ${flow.name} fue personalizado; se conservaron sus conexiones.`); return flow; }
    let next = withVariables(flow);
    const nextApis = (flow.apis || []).map(api => endpoint(api, '/api/guestAssistance') || endpoint(api, '/api/identifyReservation') || endpoint(api, '/api/reservationGuest') ? withGuestHistory(withMappings(withChosenContactAliases(api))) : api);
    const steps = flow.steps.map(step => {
      if (flow.id === identification.id && step.id === register.id) return { ...step, conditions: step.conditions.map(condition => condition === currentDestination ? { ...condition, nextStepId: target } : condition) };
      const api = isHttpApiStep(step) ? getFlowHttpApi(flow, step.operation, genericApis) : null;
      if (!endpoint(api, '/api/guestAssistance') || !['intent', 'resume'].includes(api.guestAssistancePhase)) return step;
      if ((step.conditions || []).some(condition => condition.variable === 'ruta_asistencia' && condition.value === 'verify_contact')) return step;
      return { ...step, conditions: [route('ruta_asistencia', 'verify_contact', target), ...(step.conditions || [])] };
    });
    next = { ...next, apis: nextApis, steps, guestProfileVersion: GUEST_PROFILE_VERSION };
    changedFlowIds.push(flow.id);
    const saved = snapshot(flow, now);
    return { ...saved, ...next, versions: saved.versions, productionVersion: flow.productionVersion ?? null };
  });
  return { workspace: { ...workspace, flows: [...updated, profile], genericApis }, changed: true, warnings, eligible: true,
    contactFlowId: profile.id, identificationFlowId: identification.id, changedFlowIds };
}
