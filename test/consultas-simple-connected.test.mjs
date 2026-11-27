import test from 'node:test';
import assert from 'node:assert/strict';
import { crearConversacionSimple } from '../../ViproomerChatbotBackend/lib/conversacion-simple/service.mjs';
import { crearBusquedaReservaSimple } from '../../ViproomerChatbotBackend/lib/conversacion-simple/buscar-service.mjs';
import { crearReservaFutura } from '../../ViproomerChatbotBackend/lib/conversacion-simple/futuro-service.mjs';
import { crearModificarReserva } from '../../ViproomerChatbotBackend/lib/conversacion-simple/modificar-service.mjs';
import { createSimpleConversationWorkspace, RESERVATION_SEARCH_FLOW_ID, FUTURE_RESERVATION_FLOW_ID, FUTURE_RESERVATION_DESTINATIONS } from '../lib/studio/simple-conversation-flows.mjs';
import { prepareMobileTest, prepareMobileExecution, validateMobileConsultasSession } from '../lib/studio/mobile-tests.mjs';
import { prepareHttpRequest } from '../lib/studio/http-api.mjs';
import { simulateFlow } from '../lib/studio/flow-preview.mjs';
import { visibleConversationHistory } from '../lib/studio/visible-conversation-history.mjs';
import { SIMPLE_TEST_PHONE } from '../lib/studio/simulation-context.mjs';
import {crearConsultasSimple,crearNovedadesConsultas} from '../../ViproomerChatbotBackend/lib/conversacion-simple/consultas-service.mjs';
import {CONSULTAS_FLOW_ID} from '../lib/studio/simple-conversation-flows.mjs';
import {adaptSimpleSnapshotRuntime} from '../lib/studio/mobile-runtime-compatibility.mjs';

const SNAPSHOT = '397af827-46dc-4124-908d-b1ad6330ce31';
const SESSION = `studio_${SNAPSHOT}_84d0d760-1fca-4538-98a4-55358ca50159`;
const HIDDEN = 'RESPUESTA INTERNA QUE NUNCA DEBE MOSTRARSE NI GUARDARSE EN EL HISTORIAL';
const ORIGINAL_NEED = 'Tengo una reserva y quiero saber cómo hacer el check-in';
const reservation = { id: '106_42', property_id: '106', property_name: 'Casa de prueba', wubook_reservation_id: '42',
  guest_name: 'Ale Ludueña', arrival_date: '2026-11-26', departure_date: '2026-11-29', room_document_ids: [], guest_count:4, requires_import: true, source: 'wubook' };
const routes = [
  ['consultar_reserva', '¿Para qué fechas quedó mi reserva?'],
  ['preparar_ingreso', '¿Cómo hago para ingresar?'],
  ['consultar_alojamiento', '¿La casa tiene pileta?'],
  ['solicitar_servicio_previo', 'Quiero pedir una cuna antes de llegar'],
  ['modificar_reserva', 'Quiero cambiar las fechas de mi reserva'],
  ['cancelar_reserva', 'Quiero cancelar mi reserva'],
  ['hablar_con_persona', 'Quiero hablar con una persona'],
];
const canonical=intention=>({consultar_reserva:'consultar',preparar_ingreso:'consultar',consultar_alojamiento:'consultar',cancelar_reserva:'modificar_reserva'})[intention]||intention;
const legacyDestination=(snapshot,intention)=>snapshot.flows.find(flow=>flow.name===({consultar:'Consultar reserva',modificar_reserva:'Modificar reserva',solicitar_servicio_previo:'Solicitar servicio previo',hablar_con_persona:'Hablar con una persona'})[canonical(intention)]);

function model(id, input) {
  const message = input.mensaje_huesped;
  if (id === 'INICIO_CONVERSACION_SILENCIOSO') return { intencion: /reserva/iu.test(message) ? 'identificar_reserva' : 'sin_definir', datos: /soy Ale/iu.test(message) ? { nombre_usuario: 'Ale Ludueña' } : {} };
  if (id === 'INICIO_CONVERSACION_CONVERSACIONAL') return { respuesta: input.intencion === 'sin_definir' ? 'Hola, Ale. ¿En qué puedo ayudarte?' : HIDDEN };
  if (id === 'DATOS_USUARIO_SILENCIOSO') return { intencion: input.confirmacion_pendiente && /^sí/iu.test(message) ? 'datos_confirmados' : 'continuar',
    datos: message === 'Está a mi nombre' ? { nombre_titular: input.contexto.nombre_usuario } : message === 'ale@example.com' ? { correo: 'ale@example.com' } : {} };
  if (id === 'DATOS_USUARIO_CONVERSACIONAL') return { respuesta: input.pregunta_confirmacion || (!input.contexto.nombre_titular ? '¿La reserva está a tu nombre, Ale?' : '¿Qué correo preferís usar?') };
  if (id === 'BUSQUEDA_RESERVA_SILENCIOSO') return { intencion: 'continuar', datos: message === 'para el 26' ? { fecha_ingreso: '26' } : {},
    confirmar_fecha: input.pendientes.fecha && /^sí/iu.test(message), confirmar_reserva: input.pendientes.reserva && /^sí/iu.test(message), confirmar_contactos: input.pendientes.contactos && /^sí/iu.test(message), evidencia: message };
  if (id === 'BUSQUEDA_RESERVA_CONVERSACIONAL') return { respuesta: input.intencion === 'reserva_identificada' ? HIDDEN : input.pregunta || input.resultado.texto_base };
  if (id === 'RESERVA_FUTURA_SILENCIOSO') {
    let intencion = routes.find(([, phrase]) => phrase === message)?.[0] || (/estado de la solicitud/iu.test(message)?'modificar_reserva':/cancelar/iu.test(message)?'cancelar_reserva':message === 'volver atrás' ? 'volver_atras' : 'sin_definir');
    if (input.recuperar_consulta_pendiente && /^sí/iu.test(message) && input.historial_conversacion.some(turn => turn.role === 'user' && turn.content === ORIGINAL_NEED)) intencion = 'preparar_ingreso';
    return { intencion };
  }
  if(id==='CONSULTAS_SILENCIOSO'){
    const pregunta=/check-in|pileta|personas/iu.test(message)?message:input.recuperar_consulta_pendiente?ORIGINAL_NEED:'';
    return {intencion:message==='Quiero cancelar la reserva'?'cambiar_intencion':'continuar',consulta_concreta:Boolean(pregunta),evidencia_consulta:pregunta===ORIGINAL_NEED?ORIGINAL_NEED:message,pregunta,tema:/personas/iu.test(message)?'cantidad_personas':/pileta/iu.test(message)?'pileta':'instrucciones_ingreso'};
  }
  if(id==='CONSULTAS_CONVERSACIONAL')return {respuesta:input.resultado.respuesta_verificada||'Respuesta sin fuente que el servidor debe descartar.'};
  if(id==='MODIFICAR_RESERVA_SILENCIOSO')return {intencion:'continuar',tipo:/cancelar/iu.test(message)?'cancelar':null,datos:{},evidencia_datos:{},confirmar:Boolean(input.confirmacion_pendiente&&/^sí/iu.test(message)),estado_solicitud:/estado de la solicitud/iu.test(message),evidencia:message};
  if(id==='MODIFICAR_RESERVA_CONVERSACIONAL')return {respuesta:input.resultado.texto_base,confirmacion:input.objetivo_confirmacion||null};
  assert.equal(id, 'RESERVA_FUTURA_CONVERSACIONAL');
  return { respuesta: input.intencion === 'sin_definir' ? 'Ale, ¿qué necesitás revisar o hacer con tu reserva?' : HIDDEN };
}

function visibleTranscript(result) {
  return result.trace.flatMap(entry => [
    ...(entry.message?.trim() ? [{ role: 'assistant', content: entry.message }] : []),
    ...(entry.reply === undefined || entry.reusedCurrentMessage ? [] : [{ role: 'user', content: entry.reply }]),
  ]);
}

function app({ workspace = createSimpleConversationWorkspace(), runModel = model,
  hostAnswer = 'El check-in de prueba se realiza con recepción en la entrada del lodge.', hostTopic = 'instrucciones_ingreso' } = {}) {
  const snapshot = { ...prepareMobileTest(workspace), id: SNAPSHOT };
  const fixtures = {}, states = new Map(), calls = [], llms = [], searches = [], reads = [], registrations = [], requestStatusReads = [];
  const sesiones = {
    cargar: async id => states.has(id) ? structuredClone(states.get(id)) : null,
    guardar: async (id, next, revision, create) => {
      if ((!states.has(id) && !create) || (states.get(id)?.revision || 0) !== revision) return false;
      states.set(id, structuredClone(next)); return true;
    },
  };
  const llamarIA = async (id, input) => { llms.push({ id, input: structuredClone(input) }); return runModel(id, input); };
  const simple = crearConversacionSimple({ sesiones, llamarIA });
  const buscar = crearBusquedaReservaSimple({ sesiones, llamarIA, clock: () => Date.UTC(2026, 10, 20, 15),
    buscarReservas: async input => {
      searches.push(structuredClone(input)); assert.equal(input.property, undefined);
      return { ok: true, status: 'unique', count: 1, candidates: [reservation], reservation, requires_channel_code: false };
    },
    leerReserva: async input => {
      reads.push(structuredClone(input)); assert.equal(input.read_only, true); assert.equal(input.guest, undefined);
      return { ok: true, session_id: SESSION, status: 'ready', read_only: true, write_performed: false,
        reservation: { ...reservation, units: [{ id: 'u1', name: 'Departamento 109', code: '109' }] },
        guest: { phone: SIMPLE_TEST_PHONE, email: 'ale@example.com' }, wubook_guest: { phone: SIMPLE_TEST_PHONE, email: 'ale@example.com' } };
    },
  });
  const futura = crearReservaFutura({ sesiones, llamarIA });
  const modificar=crearModificarReserva({sesiones,llamarIA,registrarSolicitud:async input=>{
    registrations.push(structuredClone(input));assert.equal(input.session_id,SESSION);assert.equal(input.simulation,true);assert.equal(input.operation,'request');assert.equal(input.request.confirmed,true);
    assert.equal(input.property_id,reservation.property_id);assert.equal(input.wubook_reservation_id,reservation.wubook_reservation_id);assert.equal(input.expected_arrival_date,reservation.arrival_date);assert.equal(input.expected_guest_name,reservation.guest_name);
    return {ok:true,status:'pending_operator',simulated:true,request:{...input.request,status:'pending_operator'}};
  },consultarSolicitud:async input=>{
    requestStatusReads.push(structuredClone(input));return {ok:true,status:'pending_operator',request:{id:input.request_id,status:'pending_operator'}};
  }});
  const knowledgeCalls=[],queries=new Map();let approved=false;
  const conocimiento=async input=>{
    knowledgeCalls.push(structuredClone(input));assert.equal(input.session_id,SESSION);assert.equal(input.simulation,true);assert.equal(input.namespace,'test');
    if(input.operation==='retrieve')return {ok:true,namespace:'test',status:'missing',answer:null,sources:[]};
    if(input.operation==='query')queries.set(input.query_id,{id:input.query_id,property_id:input.property_id,unit_id:input.unit_id||null,reservation_specific:input.reservation_specific});
    const query=queries.get(input.query_id);assert.ok(query);
    return {ok:true,namespace:'test',query_id:input.query_id,session_id:SESSION,status:approved?'answered':'pending_configuration',query,answer:approved?hostAnswer:null,sources:approved?[{namespace:'test',collection:'guest_knowledge_test_versions',id:'version_test',scope:'unit',topic:hostTopic}]:[]};
  };
  const consultas=crearConsultasSimple({sesiones,llamarIA,conocimiento});
  const novedades=crearNovedadesConsultas({sesiones,conocimiento});
  let assistantEvents=[];
  const run = () => simulateFlow({ flow: snapshot.flows.find(flow => flow.id === snapshot.flowId), flows: snapshot.flows,
    genericApis: snapshot.genericApis, assistantEvents, stepInputHistory: fixtures, sessionId: SESSION, initialContext: { telefono_conversacion: SIMPLE_TEST_PHONE } });
  const save = (entry, value) => { (fixtures[`${entry.flowId}:${entry.stepId}`] ||= []).push(value); };
  return { snapshot, calls, llms, searches, reads, states, registrations, requestStatusReads,run,knowledgeCalls,queries,novedades,approve(){approved=true;},setEvents(events){assistantEvents=events;},
    send(message) { const entry = run().trace.at(-1); assert.equal(entry.awaitingInput, 'reply'); save(entry, message); },
    async drive() {
      for (let index = 0; index < 16; index++) {
        const result = run(), entry = result.trace.at(-1);
        if (entry.awaitingInput !== 'http') return result;
        const flow = snapshot.flows.find(item => item.id === entry.flowId), step = flow.steps.find(item => item.id === entry.stepId);
        const request = flow.apis.find(item => item.id === step.operation).request;
        const prepared = prepareMobileExecution(snapshot, request, entry.inputs), materialized = prepareHttpRequest(prepared.config, prepared.variables);
        const body = JSON.parse(materialized.body), path = new URL(materialized.url).pathname;
        assert.deepEqual(Object.keys(body), ['id_sesion', 'mensaje_huesped', 'respuesta_anterior', 'historial_conversacion', 'contexto']);
        assert.equal(body.id_sesion, SESSION);
        const before = llms.length;
        let output;
        if (path === '/api/inicioConversacion') output = await simple('inicio', body);
        else if (path === '/api/datosUsuario') output = await simple('datos', body);
        else if (path === '/api/buscarReserva') output = await buscar(body);
        else if(path==='/api/consultas')output=await consultas(body);
        else if(path==='/api/modificarReserva')output=await modificar(body);
        else { assert.equal(path, '/api/reservaFutura', 'No se permiten APIs operativas ni red en este recorrido'); output = await futura(body); }
        assert.equal(llms.length - before, 2, `Dos llamadas IA por handler: ${path}`);
        assert.deepEqual(Object.keys(output), ['id_sesion', 'intencion', 'respuesta', 'contexto', 'historial_conversacion']);
        calls.push({ path, body, output: structuredClone(output) }); save(entry, { ok: true, status: 200, body: output });
      }
      assert.fail('El recorrido hizo un bucle sin esperar al huésped');
    },
  };
}

async function identify(subject, originalNeed = ORIGINAL_NEED) {
  let result;
  for (const message of ['Hola, soy Ale Ludueña', originalNeed, 'Está a mi nombre', 'para el 26', 'sí, esa fecha', 'sí, confirmo la reserva', 'sí, confirmo los contactos']) {
    subject.send(message); result = await subject.drive();
  }
  assert.equal(subject.searches.length, 1); assert.equal(subject.reads.length, 1);
  assert.equal(result.variables.contexto.contactos_confirmados, true);
  return result;
}

function assertContext(subject, result, expected) {
  assert.equal(result.variables.id_sesion, SESSION); assert.equal(result.variables.session_id, SESSION);
  assert.deepEqual(result.variables.contexto, expected); assert.equal(subject.states.size, 1);
  assert.equal(subject.searches.length, 1); assert.equal(subject.reads.length, 1);
  assert.deepEqual(visibleConversationHistory(result.variables.historial_conversacion, result.variables.conversation_history), visibleTranscript(result));
  assert.equal(visibleTranscript(result).some(turn => turn.content.includes(HIDDEN)), false);
}

test('flujo completo conserva reserva/contactos y recibe al anfitrión sin un turno ficticio del huésped',async()=>{
  const subject=app();let result=await identify(subject);
  assert.equal(result.trace.at(-1).flowId,CONSULTAS_FLOW_ID);assert.equal(result.trace.at(-1).awaitingInput,'reply');
  assert.equal(subject.calls.at(-1).path,'/api/consultas');assert.equal(subject.queries.size,1);
  assert.match(result.trace.at(-1).message,/guardada para el equipo.*todavía no pude enviarla al anfitrión/u);
  assert.doesNotMatch(result.trace.at(-1).message,/se envió|configuración|versión de prueba/u);
  const canonical=structuredClone(result.variables.contexto);delete canonical.consulta;delete canonical.consultas_actuales;
  subject.send('¿Cuántas personas figuran en la reserva?');result=await subject.drive();
  assert.match(result.trace.at(-1).message,/4 personas/u);assert.equal(subject.queries.size,1);
  const beforeHistory=visibleTranscript(result),beforeMessage=result.variables.user_message,beforeLLM=subject.llms.length;
  const pending=await subject.novedades({id_sesion:SESSION});assert.equal(pending.notificaciones.length,0);assert.equal(pending.pendientes.length,1);
  subject.approve();const notices=await subject.novedades({id_sesion:SESSION});assert.equal(subject.llms.length,beforeLLM);assert.equal(notices.notificaciones.length,1);
  const current=result.trace.at(-1),notice=notices.notificaciones[0];
  subject.setEvents([{...notice,sessionId:SESSION,flowId:current.flowId,stepId:current.stepId,visitIndex:current.visitIndex}]);
  result=subject.run();assert.equal(result.variables.user_message,beforeMessage);assert.equal(result.variables.session_id,SESSION);
  assert.equal(result.trace.filter(entry=>entry.assistantEventId===notice.id).length,1);assert.equal(result.trace.at(-1).awaitingInput,'reply');
  const afterHistory=visibleTranscript(result);assert.equal(afterHistory.length,beforeHistory.length+1);assert.equal(afterHistory.at(-1).role,'assistant');assert.match(afterHistory.at(-1).content,/check-in de prueba/u);
  assert.equal(afterHistory.filter(turn=>turn.role==='user').length,beforeHistory.filter(turn=>turn.role==='user').length);
  const context=structuredClone(result.variables.contexto);delete context.consulta;delete context.consultas_actuales;assert.deepEqual(context,canonical);
  assert.equal(result.variables.contexto.consultas_actuales[0].tema,'cantidad_personas');assert.equal(result.variables.contexto.consultas_actuales[0].estado,'respondida');
  assert.equal((await subject.novedades({id_sesion:SESSION,desde:notice.id})).notificaciones.length,0);
  const originalBooking=structuredClone(result.variables.contexto.reserva);
  subject.send('Quiero cancelar la reserva');result=await subject.drive();assert.deepEqual(subject.calls.slice(-3).map(call=>[call.path,call.output.intencion]),[['/api/consultas','cambiar_intencion'],['/api/reservaFutura','modificar_reserva'],['/api/modificarReserva','continuar']]);
  assert.equal(result.trace.at(-1).flowId,'96a887d1-3364-4f09-8d71-c0649e880009');assert.ok(result.trace.at(-1).message.trim(),'El cambio de tarea recibe una respuesta sin exigir repetir el pedido');
  assert.match(result.trace.at(-1).message,/confirmás.*solicitud de cancelación.*revisión/iu);assert.equal(subject.registrations.length,0,'Proponer cancelar no registra la solicitud ni modifica la reserva');assert.equal(subject.requestStatusReads.length,0);
  assert.equal(subject.states.get(SESSION).modificar_reserva.pendiente.objetivo.datos.tipo,'cancelar');assert.equal(subject.states.get(SESSION).modificar_reserva.solicitud,undefined);
  assert.ok(subject.calls.at(-1).body.historial_conversacion.some(turn=>turn.role==='assistant'&&turn.content===notice.texto));
  assert.equal(result.variables.contexto.reserva.fecha_ingreso,'2026-11-26');assert.equal(subject.reads.length,1);assert.equal(subject.searches.length,1);
  subject.send('sí, confirmo que registres la solicitud');result=await subject.drive();
  assert.equal(subject.calls.at(-1).path,'/api/modificarReserva');assert.equal(subject.calls.at(-1).output.intencion,'solicitud_registrada');assert.equal(subject.registrations.length,1);assert.equal(subject.registrations[0].simulation,true);assert.equal(subject.registrations[0].request.kind,'cancel_request');
  assert.match(result.trace.at(-1).message,/registrada.*revisión/iu);assert.doesNotMatch(result.trace.at(-1).message,/reserva cancelada|cancelé|reembolsé/iu);assert.deepEqual(result.variables.contexto.reserva,originalBooking);
  const requestId=subject.states.get(SESSION).modificar_reserva.solicitud.id;
  subject.send('¿Cuál es el estado de la solicitud?');result=await subject.drive();
  assert.deepEqual(subject.calls.slice(-2).map(call=>call.path),['/api/reservaFutura','/api/modificarReserva']);assert.match(result.trace.at(-1).message,/pendiente de revisión/iu);
  assert.equal(subject.registrations.length,1,'Preguntar el estado no vuelve a registrar ni confirma una acción nueva');assert.equal(subject.requestStatusReads.length,0,'La solicitud simulada conserva su estado local sin consultar ni modificar una reserva real');assert.equal(subject.states.get(SESSION).modificar_reserva.solicitud.id,requestId);
  assert.equal(result.variables.session_id,SESSION);assert.equal(result.variables.id_sesion,SESSION);assert.deepEqual(result.variables.contexto.reserva,originalBooking);assert.equal(subject.states.size,1);
  assert.equal(subject.searches.length,1);assert.equal(subject.reads.length,1);assert.deepEqual(reservation.arrival_date,'2026-11-26');
});

test('asistencia alojada en snapshot personalizado llega al Consultas canónico y recibe respuesta host mientras sigue conversando',async()=>{
  const need='Ya estoy alojada y no logro conectarme al wifi. Necesito la clave de mi unidad.';
  const saved=createSimpleConversationWorkspace(),legacy=createSimpleConversationWorkspace({version:3});
  saved.flows[0]={...saved.flows[0],name:'Mi recepción',steps:structuredClone(legacy.flows[0].steps)};
  saved.flows[0].apis[0].request.timeoutMs=17000;
  const before=structuredClone(saved),adapted=adaptSimpleSnapshotRuntime(saved);
  assert.deepEqual(saved,before);assert.equal(adapted.changed,true);assert.equal(adapted.snapshot.flows[0].apis[0].request.timeoutMs,17000);
  const subject=app({workspace:adapted.snapshot,hostAnswer:'La red wifi de prueba es CasaPrueba y la clave es prueba123.',hostTopic:'wifi',runModel:(id,input)=>{
    if(id==='INICIO_CONVERSACION_SILENCIOSO'&&input.mensaje_huesped===need)return {intencion:'asistencia_estadia',datos:{nombre_usuario:'Ale Ludueña'}};
    if(id==='RESERVA_FUTURA_SILENCIOSO'&&input.contexto.intencion_inicial==='asistencia_estadia')return {intencion:'asistencia_estadia'};
    if(id==='CONSULTAS_SILENCIOSO'&&input.contexto.intencion_inicial==='asistencia_estadia'&&!/personas/iu.test(input.mensaje_huesped))return {intencion:'continuar',consulta_concreta:true,evidencia_consulta:need,pregunta:need,tema:'wifi'};
    return model(id,input);
  }});
  let result=await identify(subject,need);
  assert.equal(result.trace.at(-1).flowId,CONSULTAS_FLOW_ID);assert.equal(result.trace.at(-1).awaitingInput,'reply');
  assert.equal(result.variables.contexto.intencion_inicial,'asistencia_estadia');assert.equal(subject.queries.size,1);
  assert.equal(validateMobileConsultasSession(subject.snapshot,SESSION),SESSION);
  assert.equal(subject.calls.at(-1).path,'/api/consultas');
  assert.equal(visibleTranscript(result).some(turn=>/versión de prueba|contactar.*alojamiento|RESPUESTA INTERNA/iu.test(turn.content)),false);
  const reservationBefore=structuredClone(result.variables.contexto.reserva);
  subject.send('Mientras tanto, ¿cuántas personas figuran en la reserva?');result=await subject.drive();
  assert.match(result.trace.at(-1).message,/4 personas/u);assert.equal(subject.queries.size,1);
  const pending=await subject.novedades({id_sesion:SESSION});assert.equal(pending.pendientes.length,1);
  const beforeHistory=visibleTranscript(result),beforeLLM=subject.llms.length,current=result.trace.at(-1);
  subject.approve();const notices=await subject.novedades({id_sesion:SESSION});assert.equal(notices.notificaciones.length,1);assert.equal(subject.llms.length,beforeLLM);
  subject.setEvents([{...notices.notificaciones[0],sessionId:SESSION,flowId:current.flowId,stepId:current.stepId,visitIndex:current.visitIndex}]);
  result=subject.run();const transcript=visibleTranscript(result);
  assert.equal(transcript.length,beforeHistory.length+1);assert.match(transcript.at(-1).content,/red wifi de prueba/u);
  assert.equal(transcript.filter(turn=>turn.role==='user').length,beforeHistory.filter(turn=>turn.role==='user').length);
  assert.deepEqual(result.variables.contexto.reserva,reservationBefore);assert.equal(result.variables.session_id,SESSION);
});

