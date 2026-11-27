import { adaptConsultasTopicFlows, adaptInHouseAssistanceFlows, adaptReservationRemediationFlows, createSimpleConversationWorkspace, FUTURE_RESERVATION_FLOW_ID } from './simple-conversation-flows.mjs';
import { adaptNewReservationFlows, adaptNewReservationProbeFlows } from './new-reservation-flows.mjs';

const fields=['id','name','description','startStepId','steps','apis','prompts','exampleKey','variables'];
const CONSULTAS_FLOW_ID='96a887d1-3364-4f09-8d71-c0649e88000d';
const ordered=value=>Array.isArray(value)?value.map(ordered):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])])):value;
const definition=flow=>JSON.stringify(ordered(Object.fromEntries(fields.filter(key=>flow?.[key]!==undefined).map(key=>[key,flow[key]]))));

/** Adapt immutable snapshots in memory; unrelated definitions and the saved document remain untouched. */
export function adaptSimpleSnapshotRuntime(snapshot){
  const unchanged=warning=>({snapshot,changed:false,warnings:warning?[warning]:[]});
  if(!Array.isArray(snapshot?.flows))return unchanged();
  const assistance=adaptInHouseAssistanceFlows(snapshot.flows);
  const remediation=adaptReservationRemediationFlows(assistance.flows);
  const topics=adaptConsultasTopicFlows(remediation.flows);
  const reservations=adaptNewReservationFlows(topics.flows);
  // The simulation hook upgrades this exact managed H1 request independently of
  // family installation. Apply the same narrow upgrade before server ownership
  // checks, including when an unrelated stage has an operator-owned design.
  const probes=adaptNewReservationProbeFlows(reservations.flows);
  const changed=assistance.changed||remediation.changed||topics.changed||reservations.changed||probes.changed;
  const current=changed?{...snapshot,flows:probes.flows}:snapshot;
  const result=warning=>({snapshot:current,changed,warnings:[...new Set([...assistance.warnings,...remediation.warnings,...reservations.warnings,...probes.warnings,...(warning?[warning]:[])])]});
  if(snapshot.flows.some(flow=>flow.id===CONSULTAS_FLOW_ID))return result();
  const originalFuture=snapshot.flows.find(flow=>flow.id===FUTURE_RESERVATION_FLOW_ID);
  const future=current.flows.find(flow=>flow.id===FUTURE_RESERVATION_FLOW_ID);
  if(!future)return result();
  const reference=createSimpleConversationWorkspace({version:3});
  const expected=reference.flows.find(flow=>flow.id===future.id);
  const legacyRoute=expected.steps[0].conditions.find(condition=>condition.value==='consultar_reserva');
  const targetId=legacyRoute.nextStepId.slice(5),target=snapshot.flows.find(flow=>flow.id===targetId);
  if(definition(originalFuture)!==definition(expected)||!target||definition(target)!==definition(reference.flows.find(flow=>flow.id===targetId)))return result('Esta prueba anterior tiene cambios propios. Conservamos su diseño; revisá en el editor la ruta consultar de Reserva futura.');
  const patched={...future,steps:future.steps.map(step=>step.id===future.startStepId?{...step,conditions:[{...legacyRoute,id:'compat-consultar-v3',value:'consultar'},...step.conditions]}:step)};
  return{snapshot:{...current,flows:current.flows.map(flow=>flow===future?patched:flow)},changed:true,warnings:assistance.warnings};
}
