import { createCondition, createStep } from './flow-model.mjs';
import { createHttpApiConfig } from './http-api.mjs';
import { RESERVATION_IDENTIFICATION_CREDENTIAL_ID } from './reservation-identification-flow.mjs';
import { canSaveFlowVersion, publishFlowVersion } from './flow-versions.mjs';
import { adaptNewReservationFlows, ensureNewReservationWorkspace } from './new-reservation-flows.mjs';

export const SIMPLE_CONVERSATION_VERSION = 5;
export const INITIAL_CONVERSATION_FLOW_KEY = 'inicio-conversacion-simple-v1';
export const USER_DATA_FLOW_KEY = 'datos-usuario-simple-v1';
export const RESERVATION_SEARCH_FLOW_KEY = 'buscar-reserva-simple-v1';
export const FUTURE_RESERVATION_FLOW_KEY = 'reserva-futura-simple-v1';
export const CONSULTAS_FLOW_KEY = 'consultas-simple-v1';
const id = number => `96a887d1-3364-4f09-8d71-c0649e88${number.toString(16).padStart(4, '0')}`;
export const INITIAL_CONVERSATION_FLOW_ID = id(1);
export const USER_DATA_FLOW_ID = id(2);
export const RESERVATION_SEARCH_FLOW_ID = id(3);
export const FUTURE_RESERVATION_FLOW_ID = id(4);
export const CONSULTAS_FLOW_ID = id(13);
export const MODIFICAR_RESERVA_FLOW_ID = id(9);
export const FUTURE_RESERVATION_V4_DESTINATIONS = [
  { intention: 'consultar', id: CONSULTAS_FLOW_ID, name: 'Consultas' },
  { intention: 'solicitar_servicio_previo', id: id(8), name: 'Solicitar servicio previo' },
  { intention: 'modificar_reserva', id: id(9), name: 'Modificar reserva' },
  { intention: 'hablar_con_persona', id: id(11), name: 'Hablar con una persona' },
];
export const FUTURE_RESERVATION_DESTINATIONS = [
  { intention: 'consultar_reserva', id: id(5), key: 'consultar-reserva-simple-v1', name: 'Consultar reserva',
    message: 'Tu reserva identificada es en {{contexto.reserva.propiedad_nombre}}, con ingreso el {{contexto.reserva.fecha_ingreso}} y salida el {{contexto.reserva.fecha_salida}}. En esta prueba puedo mostrarte este resumen; la atención detallada de consultas y pagos todavía está en desarrollo.' },
  { intention: 'preparar_ingreso', id: id(6), key: 'preparar-ingreso-simple-v1', name: 'Preparar ingreso',
    message: 'La preparación del ingreso está en desarrollo en esta prueba. Conservamos tu consulta y los datos de la reserva para continuar la conversación.' },
  { intention: 'consultar_alojamiento', id: id(7), key: 'consultar-alojamiento-simple-v1', name: 'Consultar alojamiento',
    message: 'Las consultas sobre características y servicios del alojamiento están en desarrollo en esta prueba. Conservamos el contexto de tu reserva para seguir conversando.' },
  { intention: 'solicitar_servicio_previo', id: id(8), key: 'solicitar-servicio-previo-simple-v1', name: 'Solicitar servicio previo',
    message: 'La gestión de servicios previos al ingreso está pendiente en esta prueba. Conservamos tu consulta y podés continuar con otro tema de tu reserva.' },
  { intention: 'modificar_reserva', id: id(9), key: 'modificar-reserva-simple-v1', name: 'Modificar reserva',
    message: 'La gestión de modificaciones de reservas está pendiente en esta prueba. Conservamos los datos originales de tu reserva y tu consulta para seguir conversando.' },
  { intention: 'cancelar_reserva', id: id(10), key: 'cancelar-reserva-simple-v1', name: 'Cancelar reserva',
    message: 'La gestión de cancelaciones está pendiente en esta prueba. Conservamos el contexto de tu reserva para seguir conversando.' },
  { intention: 'hablar_con_persona', id: id(11), key: 'hablar-con-persona-simple-v1', name: 'Hablar con una persona',
    message: 'La derivación a una persona está pendiente en esta prueba. Conservamos tu consulta para continuar la conversación.' },
];
export const IN_HOUSE_GUEST_FLOW_ID = id(12);
export const IN_HOUSE_GUEST_FLOW_KEY = 'huesped-alojado-simple-v1';
const ORIGIN = 'https://viproomertest5.vercel.app';

const variableDefinitions = [
  ['id_sesion', 'text'], ['mensaje_huesped', 'text'], ['respuesta_anterior', 'text'],
  ['historial_conversacion', 'json'], ['contexto', 'json'], ['intencion', 'text'], ['respuesta', 'text'],
];
const inputBindings = () => [
  { name: 'id_sesion', value: '{{session_id}}' },
  { name: 'mensaje_huesped', value: '{{user_message}}' },
  { name: 'respuesta_anterior', value: '{{assistant_message}}', fallbackValue: '' },
  { name: 'historial_conversacion', value: '{{conversation_history}}', fallbackValue: [] },
  { name: 'contexto', value: '{{contexto}}', fallbackValue: {} },
];
const variables = seed => variableDefinitions.map(([name, type], index) => ({ id: id(seed + index), name, type, scope: 'session', stepId: '' }));
const output = (number, path, name, type) => ({ id: id(number), source: 'body', path, name, type, missing: 'clear' });
function api(number, name, path, seed) {
  return {
    id: id(number), name, scope: 'exclusive',
    request: {
      ...createHttpApiConfig(), method: 'POST', url: `${ORIGIN}/api/${path}`, authType: 'bearer',
      credentialId: RESERVATION_IDENTIFICATION_CREDENTIAL_ID, bodyFormat: 'json', timeoutMs: 20000,
      body: '{\n  "id_sesion": "{{id_sesion}}",\n  "mensaje_huesped": "{{mensaje_huesped}}",\n  "respuesta_anterior": "{{respuesta_anterior}}",\n  "historial_conversacion": {{historial_conversacion}},\n  "contexto": {{contexto}}\n}',
    },
    outputs: [
      output(seed, '$.id_sesion', 'id_sesion', 'text'),
      output(seed + 1, '$.intencion', 'intencion', 'text'),
      output(seed + 2, '$.respuesta', 'respuesta', 'text'),
      output(seed + 3, '$.contexto', 'contexto', 'json'),
      output(seed + 4, '$.historial_conversacion', 'historial_conversacion', 'json'),
    ],
  };
}
const condition = (number, value, nextStepId) => ({ ...createCondition(), id: id(number), variable: 'intencion', value, nextStepId });
const outsideScopeCondition = () => ({ ...condition(0xa26, 'fuera_de_alcance', `flow:${INITIAL_CONVERSATION_FLOW_ID}`), variable: 'contexto.motivo_cambio_intencion' });
const reuseOutsideScope = () => ({ variable: 'contexto.motivo_cambio_intencion', operator: 'equals', value: 'fuera_de_alcance' });
const receive = (number, name, nextStepId, message = '') => ({ ...createStep(), id: id(number), name, message, waitForReply: true,
  outputs: [{ id: id(number + 0x800), name: 'mensaje_huesped', value: 'reply' }], defaultNextStepId: nextStepId });
const execute = (number, name, operation, nextStepId, errorNextStepId) => ({ ...createStep('api'), id: id(number), name,
  apiMode: 'http', operation, color: '#2563eb', httpInputs: inputBindings(), defaultNextStepId: nextStepId, errorNextStepId });

/** Reconstruct the original definition for precise migration and private comparison snapshots. */
function createInitialConversationWorkspace() {
  const startApi = api(0x301, 'Inicio conversación', 'inicioConversacion', 0x401);
  const userApi = api(0x302, 'Datos del usuario', 'datosUsuario', 0x411);
  const startCall = execute(0x102, 'Identificar la intención y conversar', startApi.id, id(0x103), id(0x105));
  startCall.promptId = 'INICIO_CONVERSACION_SILENCIOSO';
  startCall.conditions = [condition(0x601, 'identificar_reserva', `flow:${USER_DATA_FLOW_ID}`),
    condition(0x602, 'nueva_reserva', id(0x104)), condition(0x603, 'asistencia_estadia', id(0x104))];
  const inicio = {
    id: INITIAL_CONVERSATION_FLOW_ID, name: 'Inicio conversación', exampleKey: INITIAL_CONVERSATION_FLOW_KEY,
    description: 'Primer contacto y reconocimiento de intención. La prueba conecta únicamente la identificación de una reserva existente.',
    simpleConversationVersion: 1, status: 'development', startStepId: id(0x101),
    prompts: [{ id: 'INICIO_CONVERSACION_SILENCIOSO', scope: 'exclusive' }, { id: 'INICIO_CONVERSACION_CONVERSACIONAL', scope: 'exclusive' }],
    variables: variables(0x501), apis: [startApi], steps: [
      receive(0x101, 'Recibir mensaje del huésped', startCall.id), startCall,
      receive(0x103, 'Responder y esperar la intención', startCall.id, '{{respuesta}}'),
      receive(0x104, 'Esperar: derivación pendiente', startCall.id, '{{respuesta}}\n\nEsta derivación queda pendiente en la versión de prueba.'),
      receive(0x105, 'Informar dificultad y esperar', startCall.id, 'No pude completar la respuesta ahora. Conservé lo que ya me contaste; podés volver a intentarlo.'),
    ],
  };
  const dataCall = execute(0x201, 'Recoger o confirmar los datos del usuario', userApi.id, id(0x202), id(0x205));
  dataCall.promptId = 'DATOS_USUARIO_SILENCIOSO';
  dataCall.conditions = [condition(0x611, 'datos_confirmados', id(0x203)), condition(0x612, 'volver_atras', id(0x204)),
    condition(0x613, 'cambiar_intencion', id(0x204))];
  const datos = {
    id: USER_DATA_FLOW_ID, name: 'Datos del usuario', exampleKey: USER_DATA_FLOW_KEY,
    description: 'Flujo reutilizable que recibe el mensaje y contexto de otro flujo, confirma titular, teléfono y correo y devuelve el control según su intención.',
    simpleConversationVersion: 1, status: 'development', startStepId: dataCall.id,
    prompts: [{ id: 'DATOS_USUARIO_SILENCIOSO', scope: 'exclusive' }, { id: 'DATOS_USUARIO_CONVERSACIONAL', scope: 'exclusive' }],
    variables: variables(0x521), apis: [userApi], steps: [
      dataCall,
      receive(0x202, 'Responder y esperar los datos', dataCall.id, '{{respuesta}}'),
      { ...createStep(), id: id(0x203), name: 'Finalizar: búsqueda de reserva pendiente', message: '{{respuesta}}', waitForReply: false, color: '#2e8058' },
      { ...createStep(), id: id(0x204), name: 'Volver a Inicio conversación', message: '{{respuesta}}', waitForReply: false,
        defaultNextStepId: `flow:${INITIAL_CONVERSATION_FLOW_ID}`, color: '#7c3aed' },
      receive(0x205, 'Informar dificultad y esperar', dataCall.id, 'No pude completar la respuesta ahora. Conservé tus datos; podés volver a intentarlo.'),
    ],
  };
  return { flowId: inicio.id, flows: [inicio, datos], genericApis: [] };
}

function createReservationSearchFlow({ initialFlowId = INITIAL_CONVERSATION_FLOW_ID, dataFlowId = USER_DATA_FLOW_ID } = {}) {
  const searchApi = api(0x303, 'Buscar reserva', 'buscarReserva', 0x421);
  searchApi.request.timeoutMs = 45000;
  const call = execute(0x701, 'Interpretar la consulta y buscar la reserva', searchApi.id, id(0x702), id(0x705));
  call.preserveOutputsOnError = true;
  call.promptId = 'BUSQUEDA_RESERVA_SILENCIOSO';
  call.conditions = [condition(0x621, 'reserva_identificada', id(0x703)), condition(0x622, 'volver_atras', id(0x704)),
    condition(0x623, 'cambiar_intencion', id(0x706))];
  return {
    id: RESERVATION_SEARCH_FLOW_ID, name: 'Buscar reserva', exampleKey: RESERVATION_SEARCH_FLOW_KEY,
    description: 'Recibe los datos confirmados, interpreta la fecha y busca por titular en Hosts. La propiedad es opcional; solicita el código del canal sólo ante varias coincidencias. No importa ni modifica reservas.',
    simpleConversationVersion: 2, status: 'development', startStepId: call.id,
    prompts: [{ id: 'BUSQUEDA_RESERVA_SILENCIOSO', scope: 'exclusive' }, { id: 'BUSQUEDA_RESERVA_CONVERSACIONAL', scope: 'exclusive' }],
    variables: variables(0x541), apis: [searchApi], steps: [
      call,
      receive(0x702, 'Responder y esperar datos de la reserva', call.id, '{{respuesta}}'),
      { ...createStep(), id: id(0x703), name: 'Reserva identificada', message: '{{respuesta}}', waitForReply: false, color: '#2e8058' },
      receive(0x704, 'Volver a Datos y esperar respuesta', `flow:${dataFlowId}`, '{{respuesta}}'),
      receive(0x705, 'Informar dificultad y esperar', call.id, 'No pude completar la búsqueda ahora. Conservé los datos de la conversación; podés volver a intentarlo.'),
      { ...createStep(), id: id(0x706), name: 'Volver a Inicio para cambiar intención', message: '{{respuesta}}', waitForReply: false,
        defaultNextStepId: `flow:${initialFlowId}`, color: '#7c3aed' },
    ],
  };
}

/** One API per handler, with its two LLM calls encapsulated by the backend. Search only reads reservations. */
function createSearchConversationWorkspace() {
  const initial = createInitialConversationWorkspace();
  const [inicio, datos] = initial.flows;
  const updated = { ...datos, simpleConversationVersion: 2,
    description: 'Flujo reutilizable que confirma titular, teléfono y correo y deriva directamente a Buscar reserva, conservando sesión, contexto e historial.',
    steps: datos.steps.filter(step => step.id !== id(0x203)).map(step => step.id === datos.startStepId ? { ...step,
      conditions: step.conditions.map(item => item.value === 'datos_confirmados' ? { ...item, nextStepId: `flow:${RESERVATION_SEARCH_FLOW_ID}` } : item),
    } : step),
  };
  return { ...initial, flows: [{ ...inicio, simpleConversationVersion: 2 }, updated, createReservationSearchFlow()] };
}

function linkFutureReservation(search) {
  return { ...search, simpleConversationVersion: 3,
    steps: search.steps.filter(step => step.id !== id(0x703)).map(step => step.id === search.startStepId ? { ...step,
      conditions: step.conditions.map(item => item.value === 'reserva_identificada' ? { ...item, nextStepId: `flow:${FUTURE_RESERVATION_FLOW_ID}` } : item),
    } : step),
  };
}

function createFutureReservationFamily({ searchFlowId = RESERVATION_SEARCH_FLOW_ID } = {}) {
  const futureApi = api(0x304, 'Reserva futura', 'reservaFutura', 0x431);
  const call = execute(0x801, 'Identificar la intención de la reserva futura', futureApi.id, id(0x802), id(0x804));
  call.preserveOutputsOnError = true;
  call.promptId = 'RESERVA_FUTURA_SILENCIOSO';
  call.conditions = [...FUTURE_RESERVATION_DESTINATIONS.map((target, index) => condition(0x631 + index, target.intention, `flow:${target.id}`)),
    condition(0x638, 'asistencia_estadia', `flow:${IN_HOUSE_GUEST_FLOW_ID}`), condition(0x639, 'volver_atras', id(0x803))];
  const future = {
    id: FUTURE_RESERVATION_FLOW_ID, name: 'Reserva futura', exampleKey: FUTURE_RESERVATION_FLOW_KEY,
    description: 'Recibe la reserva identificada y reconoce qué necesita el huésped antes del ingreso. Cada intención tiene un destino editable y conserva la misma sesión y contexto.',
    simpleConversationVersion: 3, status: 'development', startStepId: call.id,
    prompts: [{ id: 'RESERVA_FUTURA_SILENCIOSO', scope: 'exclusive' }, { id: 'RESERVA_FUTURA_CONVERSACIONAL', scope: 'exclusive' }],
    variables: variables(0x561), apis: [futureApi], steps: [
      call,
      receive(0x802, 'Conversar y esperar el motivo de la consulta', call.id, '{{respuesta}}'),
      receive(0x803, 'Volver a Buscar y esperar respuesta', `flow:${searchFlowId}`, '{{respuesta}}'),
      receive(0x804, 'Informar dificultad y esperar', call.id, 'No pude completar la respuesta ahora. Conservé el contexto de tu reserva; podés volver a intentarlo.'),
    ],
  };
  const targets = [...FUTURE_RESERVATION_DESTINATIONS, { id: IN_HOUSE_GUEST_FLOW_ID, key: IN_HOUSE_GUEST_FLOW_KEY, name: 'Huésped alojado',
    message: 'La asistencia durante la estadía tiene su propio flujo y todavía está pendiente en esta prueba. Conservamos el contexto para seguir conversando.' }];
  return [future, ...targets.map((target, index) => ({
    id: target.id, name: target.name, exampleKey: target.key,
    description: 'Destino de gestión en desarrollo. Conserva el contexto, informa el alcance actual de la prueba y vuelve a Reserva futura con el siguiente mensaje.',
    simpleConversationVersion: 3, status: 'development', startStepId: id(0x901 + index),
    prompts: [], apis: [], variables: variables(0x581 + index * 0x10),
    steps: [receive(0x901 + index, target.name, `flow:${FUTURE_RESERVATION_FLOW_ID}`, target.message)],
  }))];
}

function createVersionThreeWorkspace({ version = 3 } = {}) {
  if (version === 1) return createInitialConversationWorkspace();
  const workspace = createSearchConversationWorkspace();
  if (version === 2) return workspace;
  if (version !== 3) throw new Error('Versión de conversación no disponible.');
  return { ...workspace, flows: [...workspace.flows.map(flow => flow.id === RESERVATION_SEARCH_FLOW_ID ? linkFutureReservation(flow) : { ...flow, simpleConversationVersion: 3 }), ...createFutureReservationFamily()] };
}

function linkConsultas(future) {
  const routes = [
    ...FUTURE_RESERVATION_V4_DESTINATIONS.map(target => [target.intention, `flow:${target.id}`]),
    ...['consultar_reserva','preparar_ingreso','consultar_alojamiento'].map(value => [value, `flow:${CONSULTAS_FLOW_ID}`]),
    ['cancelar_reserva', `flow:${id(9)}`], ['asistencia_estadia', `flow:${CONSULTAS_FLOW_ID}`], ['volver_atras', id(0x803)],
    ['cambiar_reserva', `flow:${RESERVATION_SEARCH_FLOW_ID}`],
  ];
  return { ...future, simpleConversationVersion: SIMPLE_CONVERSATION_VERSION,
    steps: future.steps.map(step => step.id === future.startStepId ? { ...step, conditions: routes.map(([value,target], index) => condition(0xa10 + index, value, target)) } : step) };
}

function createConsultasFlow() {
  const definition = api(0x305, 'Consultas', 'consultas', 0xa31);
  definition.request.timeoutMs = 45000;
  const call = execute(0xa01, 'Interpretar y responder la consulta', definition.id, id(0xa02), id(0xa04));
  call.promptId = 'CONSULTAS_SILENCIOSO'; call.preserveOutputsOnError = true;
  call.conditions = [outsideScopeCondition(), ...['continuar','respondida','esperando_anfitrion'].map((value,index) => condition(0xa21 + index, value, id(0xa02))),
    condition(0xa24, 'volver_atras', id(0xa03)), condition(0xa25, 'cambiar_intencion', `flow:${FUTURE_RESERVATION_FLOW_ID}`)];
  return { id: CONSULTAS_FLOW_ID, name: 'Consultas', exampleKey: CONSULTAS_FLOW_KEY, status: 'development',
    description: 'Atiende consultas de la reserva y el alojamiento; puede dejar una pregunta pendiente al anfitrión y recibir su respuesta en la misma conversación.',
    simpleConversationVersion: SIMPLE_CONVERSATION_VERSION, startStepId: call.id,
    prompts: [{ id: 'CONSULTAS_SILENCIOSO', scope: 'exclusive' }, { id: 'CONSULTAS_CONVERSACIONAL', scope: 'exclusive' }],
    variables: variables(0xa51), apis: [definition], steps: [call,
      receive(0xa02, 'Responder y esperar la siguiente consulta', call.id, '{{respuesta}}'),
      receive(0xa03, 'Volver a Reserva futura y esperar', `flow:${FUTURE_RESERVATION_FLOW_ID}`, '¿Qué necesitás revisar o hacer con tu reserva?'),
      receive(0xa04, 'Informar dificultad y esperar', call.id, 'No pude completar la consulta ahora. Conservé el contexto; podés volver a intentarlo.'),
    ] };
}

export function createReservationChangeFlow(){
  const definition=api(0x306,'Modificar o cancelar reserva','modificarReserva',0xb31);
  definition.request.timeoutMs=45000;
  const call=execute(0xb01,'Interpretar y registrar solicitud de cambio',definition.id,id(0xb02),id(0xb04));
  call.promptId='MODIFICAR_RESERVA_SILENCIOSO';call.preserveOutputsOnError=true;
  call.conditions=[condition(0xb21,'solicitud_registrada',id(0xb03)),condition(0xb22,'volver_atras',id(0xb03)),condition(0xb23,'cambiar_intencion',`flow:${FUTURE_RESERVATION_FLOW_ID}`)];
  return{id:MODIFICAR_RESERVA_FLOW_ID,name:'Modificar reserva',exampleKey:'modificar-reserva-simple-v2',status:'development',simpleConversationVersion:SIMPLE_CONVERSATION_VERSION,
    description:'Comprende cambios o cancelación, confirma la solicitud y registra su revisión. Conserva la reserva oficial y permite consultar el estado del pedido.',startStepId:call.id,
    prompts:[{id:'MODIFICAR_RESERVA_SILENCIOSO',scope:'exclusive'},{id:'MODIFICAR_RESERVA_CONVERSACIONAL',scope:'exclusive'}],variables:variables(0xb51),apis:[definition],steps:[call,
      receive(0xb02,'Conversar y confirmar la solicitud',call.id,'{{respuesta}}'),
      receive(0xb03,'Continuar asistencia después de la solicitud',`flow:${FUTURE_RESERVATION_FLOW_ID}`,'{{respuesta}}'),
      receive(0xb04,'Conservar solicitud y esperar',call.id,'No pude completar la solicitud ahora. Conservé tus datos; podés volver a intentarlo.'),
    ]};
}

/** Update only recognized application routes; saved versions stay immutable. */
/** Add only the recognized out-of-scope route, preserving custom designs and saved versions. */
export function adaptConsultasTopicFlows(flows) {
  if (!Array.isArray(flows)) return { flows, changed: false, warnings: [] };
  let changed = false;
  const hasInitial = flows.some(flow => flow.id === INITIAL_CONVERSATION_FLOW_ID && flow.apis?.some(item => item.request?.url?.endsWith('/api/inicioConversacion')));
  const hasConsultas = flows.some(flow => flow.id === CONSULTAS_FLOW_ID && flow.apis?.some(item => item.request?.url?.endsWith('/api/consultas')));
  const next = flows.map(flow => {
    if (hasConsultas && hasInitial && flow.id === INITIAL_CONVERSATION_FLOW_ID) {
      const steps = flow.steps.map(step => {
        if (step.id !== flow.startStepId || step.id !== id(0x101) || step.message !== '' || step.defaultNextStepId !== id(0x102) || step.useCurrentMessageCondition) return step;
        changed = true;
        return { ...step, useCurrentMessage: true, useCurrentMessageCondition: reuseOutsideScope() };
      });
      return steps.some((step,index) => step !== flow.steps[index]) ? { ...flow, steps } : flow;
    }
    if (flow.id !== CONSULTAS_FLOW_ID || !hasInitial) return flow;
    const steps = flow.steps.map(step => {
      if (step.type !== 'api' || !flow.apis?.some(item => item.id === step.operation && item.request?.url?.endsWith('/api/consultas')) ||
          step.conditions?.some(item => item.variable === 'contexto.motivo_cambio_intencion') ||
          !step.conditions?.some(item => item.variable === 'intencion' && item.operator === 'equals' && item.value === 'cambiar_intencion' && item.nextStepId === `flow:${FUTURE_RESERVATION_FLOW_ID}`)) return step;
      changed = true;
      return { ...step, conditions: [outsideScopeCondition(), ...step.conditions] };
    });
    return steps.some((step,index) => step !== flow.steps[index]) ? { ...flow, steps } : flow;
  });
  return { flows: changed ? next : flows, changed, warnings: [] };
}

export function adaptReservationRemediationFlows(flows){
  if(!Array.isArray(flows))return{flows,changed:false,warnings:[]};
  if(!flows.some(flow=>flow.id===CONSULTAS_FLOW_ID))return{flows,changed:false,warnings:[]};
  let changed=false;const warnings=[];
  const legacyChange=createVersionThreeWorkspace().flows.find(flow=>flow.id===MODIFICAR_RESERVA_FLOW_ID);
  const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
  const same=(left,right)=>JSON.stringify(canonical(left))===JSON.stringify(canonical(right));
  const next=flows.map(flow=>{
    if(flow.id===MODIFICAR_RESERVA_FLOW_ID){
      const prior=FUTURE_RESERVATION_DESTINATIONS.find(target=>target.id===flow.id);
      const knownKey=flow.exampleKey===prior?.key||!flow.exampleKey;
      if(knownKey&&!(flow.apis||[]).length&&!(flow.prompts||[]).length&&flow.startStepId===legacyChange.startStepId&&same(flow.steps,legacyChange.steps)&&same(flow.variables,legacyChange.variables)){changed=true;return{...createReservationChangeFlow(),name:flow.name,status:flow.status};}
      if(!flow.apis?.some(api=>api.request?.url?.endsWith('/api/modificarReserva')))warnings.push('El flujo de modificación tiene cambios propios; conservamos su diseño.');
    }
    if(flow.id===FUTURE_RESERVATION_FLOW_ID){
      const steps=flow.steps.map(step=>{
        if(step.type!=='api'||!flow.apis?.some(api=>api.id===step.operation&&api.request?.url?.endsWith('/api/reservaFutura'))||step.conditions?.some(condition=>condition.value==='cambiar_reserva'))return step;
        changed=true;return{...step,conditions:[...(step.conditions||[]),condition(0xb24,'cambiar_reserva',`flow:${RESERVATION_SEARCH_FLOW_ID}`)]};
      });
      return steps.some((step,index)=>step!==flow.steps[index])?{...flow,steps}:flow;
    }
    return flow;
  });
  return{flows:next,changed,warnings};
}

const retiredTargetIds = new Set([id(5),id(6),id(7),id(10)]);
function linkInitialScopeConversation(flow) {
  return { ...flow, steps: flow.steps.map(step => step.id === id(0x101)
    ? { ...step, useCurrentMessage: true, useCurrentMessageCondition: reuseOutsideScope() }
    : step.id === id(0x104) ? { ...step, name: 'Conversar sobre el alcance y esperar', message: '{{respuesta}}' } : step) };
}
export function createSimpleConversationWorkspace({ version = SIMPLE_CONVERSATION_VERSION } = {}) {
  if ([1,2,3].includes(version)) return createVersionThreeWorkspace({ version });
  if (![4,SIMPLE_CONVERSATION_VERSION].includes(version)) throw new Error('Versión de conversación no disponible.');
  const prior = createVersionThreeWorkspace();
  const workspace = { ...prior, flows: [...prior.flows.filter(flow => !retiredTargetIds.has(flow.id)).map(flow => {
    const current = { ...flow, simpleConversationVersion: version };
    return flow.id === FUTURE_RESERVATION_FLOW_ID ? linkConsultas(current)
      : flow.id === INITIAL_CONVERSATION_FLOW_ID ? linkInitialScopeConversation(current) : current;
  }), createConsultasFlow()] };
  const current = { ...workspace, flows: adaptReservationRemediationFlows(adaptInHouseAssistanceFlows(workspace.flows).flows).flows };
  return version === 4 ? current : { ...current, flows: adaptNewReservationFlows(current.flows).flows };
}

function definition(flow) {
  const { name, status, versions, productionVersion, draftVersion, ...rest } = flow;
  const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
  return JSON.stringify(ordered(rest));
}

const PENDING_DERIVATION_SUFFIX = '\n\nEsta derivación queda pendiente en la versión de prueba.';
export const IN_HOUSE_ASSISTANCE_MIGRATION = 'asistenciaEstadiaConsultasV1';

/** Patch only assistance routes and the known obsolete notice; archive the unused shipped guest placeholder. */
export function adaptInHouseAssistanceFlows(flows) {
  const unchanged = warning => ({ flows, changed: false, warnings: warning ? [warning] : [] });
  if (!Array.isArray(flows)) return unchanged();
  const required = [INITIAL_CONVERSATION_FLOW_ID, USER_DATA_FLOW_ID, RESERVATION_SEARCH_FLOW_ID, FUTURE_RESERVATION_FLOW_ID];
  if (!required.every(flowId => flows.filter(flow => flow.id === flowId).length === 1)) return unchanged();
  const legacyGuest = createVersionThreeWorkspace().flows.find(flow => flow.id === IN_HOUSE_GUEST_FLOW_ID);
  const consultasCount = flows.filter(flow => flow.id === CONSULTAS_FLOW_ID).length;
  if (!consultasCount) return unchanged('Esta prueba anterior no contiene Consultas. Generá un enlace nuevo desde el flujo actualizado para probar la asistencia durante la estadía.');
  if (consultasCount > 1) return unchanged('Consultas tiene definiciones repetidas. Conservamos los flujos antes de conectar la asistencia durante la estadía.');
  let changed = false;
  const nextFlows = flows.map(flow => {
    if (flow.id === IN_HOUSE_GUEST_FLOW_ID) {
      const recognizedGuest = definition(flow) === definition({ ...legacyGuest, simpleConversationVersion: flow.simpleConversationVersion });
      if (!recognizedGuest || flow.status === 'inactive') return flow;
      changed = true;
      return { ...flow, status: 'inactive' };
    }
    if (flow.id === FUTURE_RESERVATION_FLOW_ID) {
      let changedFuture = false;
      const steps = flow.steps.map(step => {
        const futureApi = step.type === 'api' && (step.promptId === 'RESERVA_FUTURA_SILENCIOSO' ||
          flow.apis?.some(item => item.id === step.operation && item.request?.url?.endsWith('/api/reservaFutura')));
        if (!futureApi) return step;
        const conditions = (step.conditions || []).map(item => {
          if (item.variable !== 'intencion' || item.operator !== 'equals' || item.value !== 'asistencia_estadia' || item.nextStepId === `flow:${CONSULTAS_FLOW_ID}`) return item;
          changedFuture = true;
          return { ...item, nextStepId: `flow:${CONSULTAS_FLOW_ID}` };
        });
        return conditions.some((item,index) => item !== step.conditions?.[index]) ? { ...step, conditions } : step;
      });
      if (!changedFuture) return flow;
      changed = true;
      return { ...flow, steps };
    }
    if (flow.id !== INITIAL_CONVERSATION_FLOW_ID) return flow;
    let changedInitial = false;
    const steps = flow.steps.map(step => {
      const initialApi = step.type === 'api' && (step.promptId === 'INICIO_CONVERSACION_SILENCIOSO' ||
        flow.apis?.some(item => item.id === step.operation && item.request?.url?.endsWith('/api/inicioConversacion')));
      let current = step;
      if (initialApi) {
        let found = false;
        const conditions = (step.conditions || []).map(item => {
          if (item.variable !== 'intencion' || item.operator !== 'equals' || item.value !== 'asistencia_estadia') return item;
          found = true;
          if (item.nextStepId === `flow:${USER_DATA_FLOW_ID}`) return item;
          changedInitial = true;
          return { ...item, nextStepId: `flow:${USER_DATA_FLOW_ID}` };
        });
        if (!found) { conditions.push(condition(0xb61, 'asistencia_estadia', `flow:${USER_DATA_FLOW_ID}`)); changedInitial = true; }
        if (conditions.some((item,index) => item !== step.conditions?.[index])) current = { ...current, conditions };
      }
      if (typeof step.message === 'string' && step.message.endsWith(PENDING_DERIVATION_SUFFIX)) {
        changedInitial = true;
        current = { ...current, message: step.message.slice(0, -PENDING_DERIVATION_SUFFIX.length),
          ...(step.name === 'Esperar: derivación pendiente' ? { name: 'Conversar sobre el alcance y esperar' } : {}) };
      }
      return current;
    });
    if (!changedInitial) return flow;
    changed = true;
    return { ...flow, steps };
  });
  return changed ? { flows: nextFlows, changed: true, warnings: [] } : unchanged();
}

/** Save affected drafts once; restored versions remain intentional after this migration receipt. */
function ensureInHouseAssistanceWorkspace(workspace, now) {
  if (workspace.studioMigrations?.[IN_HOUSE_ASSISTANCE_MIGRATION]) return { workspace, changed: false, warnings: [] };
  const adapted = adaptInHouseAssistanceFlows(workspace.flows);
  if (!adapted.changed) return { workspace, changed: false, warnings: adapted.warnings };
  const flows = adapted.flows.map((flow,index) => {
    const original = workspace.flows[index];
    if (!original || flow === original) return flow;
    const saved = canSaveFlowVersion(original) ? publishFlowVersion(original, { now, activate: false }) : original;
    return { ...flow, ...Object.fromEntries(['versions','productionVersion','draftVersion']
      .filter(key => Object.hasOwn(saved,key)).map(key => [key,saved[key]])) };
  });
  return { workspace: { ...workspace, flows, studioMigrations: { ...workspace.studioMigrations,
    [IN_HOUSE_ASSISTANCE_MIGRATION]: { appliedAt: now, flowIds: flows.filter((flow,index) => flow !== workspace.flows[index]).map(flow => flow.id) } } },
    changed: true, warnings: [], linked: true };
}

function ensureReservationRemediationWorkspace(workspace,now){
  if(workspace.studioMigrations?.['remediacion-reservas-20261121-v1'])return{workspace,changed:false,warnings:[]};
  const adapted=adaptReservationRemediationFlows(workspace.flows);
  if(!adapted.changed)return{workspace,changed:false,warnings:adapted.warnings};
  const flows=adapted.flows.map((flow,index)=>{
    const original=workspace.flows[index];if(flow===original)return flow;
    const saved=canSaveFlowVersion(original)?publishFlowVersion(original,{now,activate:false}):original;
    return{...flow,...Object.fromEntries(['versions','productionVersion','draftVersion','publishedSnapshot'].filter(key=>Object.hasOwn(saved,key)).map(key=>[key,saved[key]]))};
  });
  return{workspace:{...workspace,flows,studioMigrations:{...workspace.studioMigrations,'remediacion-reservas-20261121-v1':{appliedAt:now}}},changed:true,warnings:adapted.warnings,linked:true};
}

/** Add missing definitions. Only the exact original Datos definition receives the automatic link. */
function ensureSearchConversationWorkspace(workspace, { now = Date.now() } = {}) {
  const flows = Array.isArray(workspace?.flows) ? workspace.flows : [];
  const keys = new Set([INITIAL_CONVERSATION_FLOW_KEY, USER_DATA_FLOW_KEY, RESERVATION_SEARCH_FLOW_KEY]);
  const existing = flows.filter(flow => keys.has(flow.exampleKey));
  const created = createSearchConversationWorkspace();
  const unchanged = warning => ({ workspace, changed: false, warnings: warning ? [warning] : [] });
  if (existing.length) {
    if (new Set(existing.map(flow => flow.exampleKey)).size !== existing.length) return unchanged('Hay varias definiciones de la prueba. Revisá el destino antes de conectar Buscar reserva.');
    const inicio = existing.find(flow => flow.exampleKey === INITIAL_CONVERSATION_FLOW_KEY);
    const datos = existing.find(flow => flow.exampleKey === USER_DATA_FLOW_KEY);
    const search = existing.find(flow => flow.exampleKey === RESERVATION_SEARCH_FLOW_KEY);
    if (!inicio || !datos) return unchanged('La prueba de conversación está instalada parcialmente. Revisá Inicio conversación y Datos del usuario antes de conectarla.');
    // A restored or edited draft remains intentional after the search definition has been installed.
    if (search) return unchanged();
    if (flows.some(flow => flow.id === RESERVATION_SEARCH_FLOW_ID)) return unchanged('El identificador de Buscar reserva ya pertenece a otro flujo. Su configuración se conservó.');
    const originalData = createInitialConversationWorkspace().flows[1];
    const canConnect = definition(datos) === definition(originalData);
    let connected = datos;
    if (canConnect) {
      const backed = canSaveFlowVersion(datos) ? publishFlowVersion(datos, { now, activate: false }) : datos;
      const next = created.flows[1];
      connected = { ...backed, description: next.description, simpleConversationVersion: 2, steps: next.steps };
    }
    const addedSearch = createReservationSearchFlow({ initialFlowId: inicio.id, dataFlowId: datos.id });
    return { workspace: { ...workspace, flows: [...flows.map(flow => flow === datos ? connected : flow), addedSearch] }, changed: true,
      warnings: canConnect ? [] : ['Se agregó Buscar reserva. Datos del usuario tiene cambios propios: su borrador y sus versiones se conservaron. Conectá manualmente la salida datos_confirmados al nuevo flujo.'],
      inicioFlowId: inicio.id, datosFlowId: datos.id, searchFlowId: addedSearch.id, linked: canConnect };
  }
  if (flows.some(flow => created.flows.some(item => item.id === flow.id))) return { workspace, changed: false,
    warnings: ['Un identificador de la prueba ya pertenece a otro flujo. Su configuración se conservó.'] };
  return { workspace: { ...workspace, flows: [...created.flows, ...flows], genericApis: workspace?.genericApis || [] }, changed: true,
    warnings: [], inicioFlowId: INITIAL_CONVERSATION_FLOW_ID, datosFlowId: USER_DATA_FLOW_ID, searchFlowId: RESERVATION_SEARCH_FLOW_ID, linked: true };
}

/** Preserve previous drafts and versions; link only the exact shipped search definition. */
function ensureVersionThreeWorkspace(workspace, { now = Date.now() } = {}) {
  const flows = Array.isArray(workspace?.flows) ? workspace.flows : [];
  const all = createVersionThreeWorkspace();
  const family = createFutureReservationFamily();
  const keys = new Set(all.flows.map(flow => flow.exampleKey));
  const familyKeys = new Set(family.map(flow => flow.exampleKey));
  const existingFamily = flows.filter(flow => familyKeys.has(flow.exampleKey));
  const unchanged = warning => ({ workspace, changed: false, warnings: warning ? [warning] : [] });
  if (existingFamily.length) {
    if (existingFamily.length !== family.length || new Set(existingFamily.map(flow => flow.exampleKey)).size !== family.length) return unchanged('Reserva futura está instalada parcialmente o tiene copias repetidas. Sus flujos y versiones se conservaron.');
    if (![INITIAL_CONVERSATION_FLOW_KEY, USER_DATA_FLOW_KEY, RESERVATION_SEARCH_FLOW_KEY].every(key => flows.filter(flow => flow.exampleKey === key).length === 1)) return unchanged('La prueba tiene una instalación incompleta o repetida de Inicio, Datos o Buscar. Sus flujos y versiones se conservaron.');
    return unchanged();
  }
  if (!flows.some(flow => keys.has(flow.exampleKey))) {
    if (flows.some(flow => all.flows.some(target => target.id === flow.id))) return unchanged('Un identificador de la prueba ya pertenece a otro flujo. Su configuración se conservó.');
    return { workspace: { ...workspace, flows: [...all.flows, ...flows], genericApis: workspace?.genericApis || [] }, changed: true, warnings: [], linked: true,
      inicioFlowId: INITIAL_CONVERSATION_FLOW_ID, datosFlowId: USER_DATA_FLOW_ID, searchFlowId: RESERVATION_SEARCH_FLOW_ID, futureFlowId: FUTURE_RESERVATION_FLOW_ID };
  }
  if (flows.some(flow => family.some(target => target.id === flow.id))) return unchanged('Un identificador de Reserva futura o sus destinos ya pertenece a otro flujo. Su configuración se conservó.');
  const base = ensureSearchConversationWorkspace(workspace, { now });
  if (!base.changed && base.warnings.length) return base;
  const source = base.workspace.flows.find(flow => flow.exampleKey === RESERVATION_SEARCH_FLOW_KEY);
  const inicio = base.workspace.flows.find(flow => flow.exampleKey === INITIAL_CONVERSATION_FLOW_KEY);
  const datos = base.workspace.flows.find(flow => flow.exampleKey === USER_DATA_FLOW_KEY);
  if (!source || !inicio || !datos) return unchanged('Revisá Inicio, Datos del usuario y Buscar reserva antes de vincular Reserva futura.');
  const original = createReservationSearchFlow({ initialFlowId: inicio.id, dataFlowId: datos.id });
  const canConnect = definition(source) === definition(original);
  const existed = flows.some(flow => flow === source);
  const backed = canConnect && existed && canSaveFlowVersion(source) ? publishFlowVersion(source, { now, activate: false }) : source;
  const connected = canConnect ? linkFutureReservation(backed) : source;
  const added = createFutureReservationFamily({ searchFlowId: source.id });
  return { workspace: { ...base.workspace, flows: [...base.workspace.flows.map(flow => flow === source ? connected : flow), ...added] }, changed: true,
    warnings: [...base.warnings, ...(canConnect ? [] : ['Se agregaron Reserva futura y sus destinos. Buscar reserva tiene cambios propios: su borrador y versiones se conservaron. Conectá manualmente reserva_identificada al nuevo flujo.'])],
    linked: canConnect && base.linked !== false, inicioFlowId: inicio.id, datosFlowId: datos.id, searchFlowId: source.id, futureFlowId: FUTURE_RESERVATION_FLOW_ID };
}

function ensureSimpleConversationWorkspaceBase(workspace, { now = Date.now() } = {}) {
  const flows = workspace?.flows || [], latest = createSimpleConversationWorkspace();
  const unchanged = warning => ({ workspace, changed: false, warnings: warning ? [warning] : [] });
  const installed = flows.filter(flow => flow.exampleKey === CONSULTAS_FLOW_KEY);
  if (installed.length) {
    if (installed.length !== 1 || ![INITIAL_CONVERSATION_FLOW_KEY,USER_DATA_FLOW_KEY,RESERVATION_SEARCH_FLOW_KEY,FUTURE_RESERVATION_FLOW_KEY].every(key => flows.filter(flow => flow.exampleKey === key).length === 1)) return unchanged('Consultas tiene una instalación incompleta o repetida. Sus flujos y versiones se conservaron.');
    const assistance=ensureInHouseAssistanceWorkspace(workspace,now),remediation=ensureReservationRemediationWorkspace(assistance.workspace,now);
    return{...remediation,changed:assistance.changed||remediation.changed,warnings:[...assistance.warnings,...remediation.warnings]};
  }
  const keys = new Set(createVersionThreeWorkspace().flows.map(flow => flow.exampleKey));
  if (!flows.some(flow => keys.has(flow.exampleKey))) {
    if (flows.some(flow => latest.flows.some(item => item.id === flow.id))) return unchanged('Un identificador de la prueba ya pertenece a otro flujo. Su configuración se conservó.');
    return { workspace: { ...workspace, flows: [...latest.flows,...flows], genericApis: workspace?.genericApis || [] }, changed:true, warnings:[], linked:true,
      inicioFlowId:INITIAL_CONVERSATION_FLOW_ID,datosFlowId:USER_DATA_FLOW_ID,searchFlowId:RESERVATION_SEARCH_FLOW_ID,futureFlowId:FUTURE_RESERVATION_FLOW_ID,consultasFlowId:CONSULTAS_FLOW_ID };
  }
  if (flows.some(flow => flow.id === CONSULTAS_FLOW_ID)) return unchanged('El identificador de Consultas ya pertenece a otro flujo. Su configuración se conservó.');
  const base = ensureVersionThreeWorkspace(workspace,{now});
  if (!base.changed && base.warnings.length) return base;
  const future = base.workspace.flows.find(flow => flow.exampleKey === FUTURE_RESERVATION_FLOW_KEY);
  if (!future) return unchanged('Revisá Reserva futura antes de vincular Consultas.');
  const originals = createVersionThreeWorkspace(), original = originals.flows.find(flow => flow.id === FUTURE_RESERVATION_FLOW_ID);
  const canConnect = definition(future) === definition(original), existed = flows.includes(future);
  const backed = canConnect && existed && canSaveFlowVersion(future) ? publishFlowVersion(future,{now,activate:false}) : future;
  const updated = canConnect ? linkConsultas(backed) : future;
  const nextFlows = base.workspace.flows.map(flow => {
    if (flow === future) return updated;
    if (!retiredTargetIds.has(flow.id) || flow.productionVersion || flow.status !== 'development') return flow;
    const previous = originals.flows.find(item => item.id === flow.id);
    if (!previous || flow.name !== previous.name || definition(flow) !== definition(previous)) return flow;
    const saved = flows.includes(flow) && canSaveFlowVersion(flow) ? publishFlowVersion(flow,{now,activate:false}) : flow;
    return {...saved,status:'inactive'};
  });
  const initialAssistance = ensureInHouseAssistanceWorkspace({...base.workspace,flows:[...nextFlows,createConsultasFlow()]},now);
  const initialScope=ensureReservationRemediationWorkspace(initialAssistance.workspace,now);
  return { workspace:initialScope.workspace,changed:true,
    warnings:[...base.warnings,...initialScope.warnings,...(canConnect?[]:['Se agregó Consultas. Reserva futura tiene cambios propios: sus pasos y versiones se conservaron. Conectá manualmente las consultas al nuevo flujo.'])],
    linked:canConnect&&base.linked!==false,inicioFlowId:INITIAL_CONVERSATION_FLOW_ID,datosFlowId:USER_DATA_FLOW_ID,searchFlowId:RESERVATION_SEARCH_FLOW_ID,futureFlowId:future.id,consultasFlowId:CONSULTAS_FLOW_ID };
}

export function ensureSimpleConversationWorkspace(workspace, { now = Date.now() } = {}) {
  const result = ensureSimpleConversationWorkspaceWithTopics(workspace, {now});
  const next = ensureNewReservationWorkspace(result.workspace,{now});
  return {...result,...next,changed:result.changed||next.changed,warnings:[...result.warnings,...next.warnings],
    linked:result.linked===false||next.linked===false?false:result.linked??next.linked};
}

function ensureSimpleConversationWorkspaceWithTopics(workspace, { now = Date.now() } = {}) {
  const result = ensureSimpleConversationWorkspaceBase(workspace,{now});
  const key = 'consultas-temas-20261122-v1';
  if (result.workspace.studioMigrations?.[key]) return result;
  const topics = adaptConsultasTopicFlows(result.workspace.flows);
  if (!topics.changed) return result;
  const flows = topics.flows.map((flow,index) => {
    if (flow === result.workspace.flows[index]) return flow;
    const original = workspace.flows?.find(item => item.id === flow.id);
    if (!original) return flow;
    const current = result.workspace.flows[index];
    // One snapshot per original draft, even if another migration changed it in this invocation.
    const saved = (current.versions?.length || 0) > (original.versions?.length || 0) ? current
      : canSaveFlowVersion(original) ? publishFlowVersion(original,{now,activate:false}) : original;
    return { ...flow, ...Object.fromEntries(['versions','productionVersion','draftVersion','publishedSnapshot'].filter(field => Object.hasOwn(saved,field)).map(field => [field,saved[field]])) };
  });
  return { ...result, changed:true, workspace:{...result.workspace,flows,studioMigrations:{...result.workspace.studioMigrations,[key]:{appliedAt:now}}} };
}
