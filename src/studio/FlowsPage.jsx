import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, Copy, ExternalLink, Plus, Smartphone, Trash2, Workflow } from "lucide-react";
import {
  createBinding,
  createCondition,
  createFlow,
  createStep,
  FLOW_STEP_LABELS,
  getPredecessors,
  removeFlowStep,
  validateFlow,
} from "../../lib/studio/flow-model.mjs";
import { getReservationExampleGroup, RESERVATION_EXAMPLE_KEY } from "../../lib/studio/flow-catalog.mjs";
import { deleteFlowFromCatalog, getFlowDeletionReferences } from "../../lib/studio/flow-deletion.mjs";
import { flowProductionVersion, getDraftVersion } from "../../lib/studio/flow-versions.mjs";
import { httpApiUsedBy } from "../../lib/studio/flow-http.mjs";
import { organizeHttpStepOutputs } from "../../lib/studio/flow-http-ownership.mjs";
import { createHandler0Demo, HANDLER0_DEMO_KEY, upgradeHandler0Demo } from "../../lib/studio/handler0-demo.mjs";
import { ensureReservationIdentificationFlow, RESERVATION_IDENTIFICATION_FLOW_KEY } from "../../lib/studio/reservation-identification-flow.mjs";
import { ensureGuestAssistanceWorkspace, GUEST_ASSISTANCE_HUB_KEY } from "../../lib/studio/guest-assistance-flows.mjs";
import { ApiLibrary, saveApiDefinition } from "./ApiLibrary";
import { EmptyState, Modal, useStudio } from "./StudioShell";
import { useHttpBackend } from "./HttpBackend";
import { mobileTestPayload } from "../../lib/studio/mobile-test-payload.mjs";
import FlowStepEditor from "./FlowStepEditor";
import FlowStepMap from "./FlowStepMap";
import FlowResources from "./FlowResources";
import FlowPreview from "./FlowPreview";
import FlowVersions from "./FlowVersions";
import { useFlowStorage } from "./flow-storage";
import { ensureSimpleConversationWorkspace, INITIAL_CONVERSATION_FLOW_ID, RESERVATION_SEARCH_FLOW_ID, FUTURE_RESERVATION_FLOW_ID, CONSULTAS_FLOW_ID } from '../../lib/studio/simple-conversation-flows.mjs';
import { CONVERSATION_BASELINE, belongsToPreviousConversation } from '../../lib/studio/conversation-baseline.mjs';
import ResguardosPanel from './ResguardosPanel';
import { agentPath, useAgentWorkspace } from "./AgentWorkspace";
import "./flows.css";

const flowStatuses = {
  production: "Producción en Studio",
  development: "Desarrollo",
  inactive: "Inactivo",
};
const useFlowPath = () => {
  const agent = useAgentWorkspace();
  return id => agent ? agentPath(agent.agentId, "flujos", id) : id ? `/flujos/${encodeURIComponent(id)}` : "/flujos";
};
const flowStatus = (flow) => flow.status === "inactive" ? "inactive" : flowProductionVersion(flow) ? "production" : "development";
const flowName = (flow) => flow.name?.trim() || "Flujo sin nombre";
const flowTabs = [
  ["steps", "Flujo"],
  ["prompts", "Prompts del flujo"],
  ["apis", "APIs del flujo"],
  ["variables", "Variables del flujo"],
  ["versions", "Versiones"],
];

function FlowCatalog({ flows, onCreateExample, onDelete }) {
  const agent = useAgentWorkspace(), flowPath = useFlowPath();
  if (!flows.length) {
    return (
      <section className="studio-panel flow-empty" aria-label="Flujos guardados">
        <EmptyState icon="flow" title="Creá tu primer flujo" action={
          !agent && <button className="studio-button secondary" type="button" onClick={onCreateExample}>Cargar ejemplo de reservas</button>
        }>
          {agent ? "Agregá un flujo nuevo. También podés importar un espacio existente desde Agentes." : "Empezá con un flujo nuevo o revisá el ejemplo de identificación de reservas."}
        </EmptyState>
      </section>
    );
  }

  return (
    <ul className="flow-catalog" aria-label="Flujos guardados">
      {flows.map((flow) => {
        const status = flowStatus(flow);
        const published = flowProductionVersion(flow);
        return (
          <li key={flow.id} className="studio-panel flow-catalog-row">
            <Link to={flowPath(flow.id)} className="flow-catalog-card">
              <span className="flow-catalog-icon"><Workflow size={20} aria-hidden="true" /></span>
              <div className="flow-catalog-details">
                <div className="flow-catalog-title">
                  <h2>{flowName(flow)}</h2>
                  <span className={`flow-status flow-status-${agent && status !== "inactive" ? "development" : status}`}>{agent ? status === "inactive" ? "Inactivo" : "Borrador del agente" : flowStatuses[status]}{!agent && status === "production" && ` · v${published}`}</span>
                </div>
                <p>Borrador v{getDraftVersion(flow)} · {flow.steps.length} {flow.steps.length === 1 ? "paso" : "pasos"}</p>
              </div>
              <span className="flow-catalog-open">Abrir flujo <ArrowRight size={16} aria-hidden="true" /></span>
            </Link>
            <button className="studio-button secondary flow-catalog-delete" type="button"
              aria-label={`Eliminar flujo ${flowName(flow)}`} onClick={(event) => onDelete(flow, event.currentTarget)}>
              <Trash2 size={16} aria-hidden="true" /> Eliminar
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function DeleteFlowDialog({ flow, flows, onClose, onDelete }) {
  const flowPath = useFlowPath();
  const [stage, setStage] = useState(1);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const references = getFlowDeletionReferences(flows, flow.id);
  const expectedName = flowName(flow);
  const versions = Array.isArray(flow.versions) ? flow.versions.length : 0;
  const blocked = references.length > 0;

  async function remove() {
    if (stage !== 2 || name !== expectedName || blocked || pending) return;
    setPending(true);
    try { const failure = await onDelete(); if (failure) setError(failure); }
    finally { setPending(false); }
  }

  return (
    <Modal key={stage} title={stage === 1 ? "Eliminar flujo · Confirmación 1 de 2" : "Eliminar flujo · Confirmación final"} onClose={onClose}>
      <div className="flow-delete-content">
        <p>Se eliminará <strong>«{expectedName}»</strong> junto con su borrador{versions > 0 && (versions === 1 ? " y su versión guardada" : ` y sus ${versions} versiones guardadas`)}.</p>
        <p className="flow-hint">También se borrarán las APIs, variables y configuraciones exclusivas guardadas dentro de este flujo.</p>
        {blocked ? <div className="flow-notice flow-notice-error" role="alert">
          <div>
            <p>Otros flujos apuntan a este flujo. Quitá esos enlaces antes de eliminarlo.</p>
            <ul className="flow-deletion-references">{references.map((reference, index) => <li key={index}>
              <Link to={flowPath(reference.flowId)} state={reference.version ? { versions: true } : { stepId: reference.stepId }} onClick={onClose}>
                {reference.flowName} · {reference.stepName}{reference.version ? ` · v${reference.version}` : " · Borrador"}
              </Link>
            </li>)}</ul>
          </div>
        </div> : stage === 1 ? <p>¿Querés continuar con la eliminación?</p> : <>
          <p>Esta acción no se puede deshacer. Para confirmar, escribí exactamente <strong>{expectedName}</strong>.</p>
          <label className="flow-field">Nombre del flujo a eliminar
            <input autoFocus autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
          </label>
        </>}
        {error && <p className="flow-error-text" role="alert">{error}</p>}
      </div>
      <div className="flow-modal-actions">
        <button className="studio-button secondary" type="button" autoFocus={stage === 1} onClick={onClose}>Cancelar</button>
        {stage === 1 ? <button className="studio-button" type="button" disabled={blocked} onClick={() => setStage(2)}>Continuar</button>
          : <button className="studio-button flow-delete-confirm" type="button" disabled={pending || blocked || name !== expectedName} onClick={remove}>
            <Trash2 size={16} aria-hidden="true" /> Eliminar definitivamente
          </button>}
      </div>
    </Modal>
  );
}

function FlowTabs({ scope, tab, onChange }) {
  const agent = useAgentWorkspace();
  function navigate(event) {
    const tabs = [...event.currentTarget.querySelectorAll("[role=tab]")];
    const current = tabs.indexOf(event.target);
    const destination = {
      ArrowRight: (current + 1) % tabs.length,
      ArrowLeft: (current + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (destination === undefined) return;
    event.preventDefault();
    tabs[destination].focus();
    onChange(flowTabs[destination][0]);
  }

  return (
    <div className="flow-header-tabs" role="tablist" aria-label="Secciones del flujo" onKeyDown={navigate}>
      {flowTabs.map(([value, label]) => (
        <button key={value} type="button" role="tab" id={`${scope}-${value}`}
          aria-controls={`${scope}-panel`} aria-selected={tab === value} tabIndex={tab === value ? 0 : -1}
          onClick={() => onChange(value)}>{agent && value === "versions" ? "Revisiones" : label}</button>
      ))}
    </div>
  );
}

function reservationExample() {
  const flow = createFlow();
  const [inbound] = flow.steps;
  const firstAnalysis = createStep("api");
  const nextAnalysis = createStep("api");
  const greetByName = createStep();
  const greet = createStep();
  const askNameAndDate = createStep();
  const askSurnameAndDate = createStep();
  const askName = createStep();
  const askSurname = createStep();
  const askDate = createStep();
  const search = createStep("api");
  const confirmation = createStep();
  const code = createStep();
  const verifyCode = createStep("api");
  const clarifyProperty = createStep();
  const notFound = createStep();
  const unavailable = createStep();
  const reviewCode = createStep();
  const binding = (name, value) => ({ ...createBinding(), name, value });
  const route = (variable, value, nextStepId, operator = "equals") => ({
    ...createCondition(), variable, operator, value, nextStepId,
  });
  const listen = (step, name, message = "") => ({
    ...step,
    name,
    message,
    outputs: [binding("mensaje_huesped", "reply")],
    defaultNextStepId: nextAnalysis.id,
  });
  const analysis = (step, name, priorInputs = []) => ({
    ...step,
    name,
    color: "#2563eb",
    promptId: "HANDLER0",
    operation: "analizar_turno_de_reservas",
    inputs: [binding("message", "{{mensaje_huesped}}"), ...priorInputs],
    outputs: [
      binding("intencion", "intent"),
      binding("nombre_contacto", "contactName"),
      binding("nombre_titular", "guestName"),
      binding("fecha_ingreso", "arrivalDate"),
      binding("propiedad", "property"),
      binding("estado_datos", "bookingDataStatus"),
    ],
    conditions: [
      route("estado_datos", "complete", search.id),
      route("estado_datos", "missing_name_and_date", askNameAndDate.id),
      route("estado_datos", "missing_surname_and_date", askSurnameAndDate.id),
      route("estado_datos", "missing_name", askName.id),
      route("estado_datos", "missing_surname", askSurname.id),
      route("estado_datos", "missing_date", askDate.id),
      route("intencion", "existing_reservation", askNameAndDate.id),
      route("nombre_contacto", "", greetByName.id, "exists"),
    ],
    defaultNextStepId: greet.id,
  });

  return {
    ...flow,
    exampleKey: RESERVATION_EXAMPLE_KEY,
    name: "Identificar una reserva por WhatsApp",
    steps: [
      {
        ...listen(inbound, "Recibir primer mensaje del huésped"),
        defaultNextStepId: firstAnalysis.id,
      },
      analysis(firstAnalysis, "Detectar intención y extraer datos"),
      listen(greetByName, "Saludar por nombre y esperar respuesta", "¡Hola, {{nombre_contacto}}! Soy el asistente de Viproomer. ¿En qué puedo ayudarte?"),
      listen(greet, "Saludar y esperar respuesta", "¡Hola! Soy el asistente de Viproomer. ¿En qué puedo ayudarte?"),
      analysis(nextAnalysis, "Analizar la respuesta y los datos pendientes", [
        binding("contactName", "{{nombre_contacto}}"),
        binding("guestName", "{{nombre_titular}}"),
        binding("arrivalDate", "{{fecha_ingreso}}"),
        binding("property", "{{propiedad}}"),
        binding("previousIntent", "{{intencion}}"),
      ]),
      listen(askNameAndDate, "Pedir titular y fecha", "¿A nombre de quién está la reserva y cuál es la fecha de ingreso?"),
      listen(askSurnameAndDate, "Pedir apellido y fecha", "¿Con qué apellido figura la reserva y cuál es la fecha de ingreso?"),
      listen(askName, "Pedir nombre del titular", "¿A nombre de quién está la reserva?"),
      listen(askSurname, "Pedir apellido del titular", "¿Con qué apellido figura la reserva?"),
      listen(askDate, "Pedir fecha de ingreso", "¿Cuál es la fecha de ingreso?"),
      {
        ...search,
        name: "Buscar reservas por ingreso",
        color: "#b42377",
        operation: "buscar_reservas_por_ingreso",
        inputs: [
          binding("arrivalDate", "{{fecha_ingreso}}"),
          binding("guestName", "{{nombre_titular}}"),
          binding("property", "{{propiedad}}"),
        ],
        outputs: [binding("resultado", "status"), binding("candidatas", "candidates")],
        conditions: [
          route("resultado", "unique", confirmation.id),
          route("resultado", "ambiguous", code.id),
          route("resultado", "property_unknown", clarifyProperty.id),
          route("resultado", "not_found", notFound.id),
        ],
        defaultNextStepId: unavailable.id,
      },
      {
        ...code,
        name: "Pedir código del canal",
        message: "Encontré más de una coincidencia. ¿Tenés el código de confirmación de Booking.com, Airbnb o del canal donde reservaste?",
        outputs: [binding("codigo_canal", "reply")],
        defaultNextStepId: verifyCode.id,
      },
      {
        ...verifyCode,
        name: "Verificar código del canal",
        operation: "verificar_codigo_de_canal",
        inputs: [binding("code", "{{codigo_canal}}"), binding("candidates", "{{candidatas}}")],
        outputs: [binding("resultado", "status")],
        conditions: [route("resultado", "unique", confirmation.id)],
        defaultNextStepId: reviewCode.id,
      },
      {
        ...confirmation,
        name: "Confirmar identificación",
        message: "Ya ubiqué tu reserva. Gracias por los datos.",
      },
      listen(clarifyProperty, "Aclarar alojamiento", "No pude identificar el alojamiento que mencionaste. ¿Podés revisar su nombre? Si no lo sabés, decime «no sé» y busco en todas las propiedades."),
      listen(notFound, "Revisar nombre y fecha", "No encontré una coincidencia. ¿Podés revisar el nombre con el que reservaste o la fecha de ingreso?"),
      listen(unavailable, "Avisar falla de consulta", "No pude completar la búsqueda ahora. Escribime de nuevo para reintentar con los datos que ya me pasaste."),
      {
        ...reviewCode,
        name: "Revisar código del canal",
        message: "Ese código no me permitió distinguir la reserva. ¿Podés revisar el código de confirmación que figura en Booking.com, Airbnb o el canal donde reservaste?",
      },
    ],
  };
}

export default function FlowsPage() {
  const { flowId } = useParams();
  const agent = useAgentWorkspace(), flowPath = useFlowPath();
  const [searchParams, setSearchParams] = useSearchParams();
  const [creatingFlow, setCreatingFlow] = useState(null), [creating, setCreating] = useState(false), [createError, setCreateError] = useState("");
  useEffect(() => {
    agent?.setResourceDirty?.("new-flow", Boolean(creatingFlow));
    return () => agent?.setResourceDirty?.("new-flow", false);
  }, [agent?.agentId, agent?.setResourceDirty, Boolean(creatingFlow)]);
  const navigate = useNavigate();
  const heading = useRef(null);
  const previousFlowId = useRef(flowId);
  const deleteTrigger = useRef(null);
  const [deletingFlow, setDeletingFlow] = useState(null);
  const [catalogNotice, setCatalogNotice] = useState("");
  const [assistanceNotice, setAssistanceNotice] = useState("");
  const [preparingAssistance, setPreparingAssistance] = useState(false);
  const [preparingSimple, setPreparingSimple] = useState(false);
  const [backupRefresh, setBackupRefresh] = useState(0);
  const studio = useStudio();
  const { editorProps: { backendAccess, onRequestAccess, setupAssistance, crearResguardo, listarResguardos, cargarResguardo, createMobileTest }, access } = useHttpBackend();
  const { flows, genericApis, workspace, loading, saving, failure, migrationNotice, save, reload } = useFlowStorage();
  const flow = flows.find((item) => item.id === flowId);
  const exampleGroup = getReservationExampleGroup(flows);
  const handler0Demo = flows.find((item) => item.exampleKey === HANDLER0_DEMO_KEY);
  const reservationIdentification = flows.find((item) => item.exampleKey === RESERVATION_IDENTIFICATION_FLOW_KEY);
  const assistanceHub = flows.find((item) => item.exampleKey === GUEST_ASSISTANCE_HUB_KEY);
  const exampleCopies = exampleGroup?.copies ?? [];
  const visibleFlows = flows.filter((item) => !item.archivadoEnResguardo && (agent || !exampleCopies.includes(item)));
  useEffect(() => { setDeletingFlow(null); setCreatingFlow(null); setCreateError(""); setCatalogNotice(""); }, [agent?.agentId]);
  useEffect(() => {
    if (!searchParams.has("crear")) return;
    setCreatingFlow({ name: "" }); setCreateError("");
    const next = new URLSearchParams(searchParams); next.delete("crear"); setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  async function openSimpleConversation() {
    if (agent) return;
    const installed = ensureSimpleConversationWorkspace(workspace);
    if (!installed.changed) {
      if (installed.warnings.length) { setCatalogNotice(installed.warnings.join(' ')); return; }
      navigate(flowPath(INITIAL_CONVERSATION_FLOW_ID)); return;
    }
    if (!backendAccess) { onRequestAccess(); return; }
    setPreparingSimple(true); setCatalogNotice('');
    try {
      const resguardo = await crearResguardo({ nombre: flows.some(item => item.id === FUTURE_RESERVATION_FLOW_ID)
        ? 'Antes de vincular Consultas · 20/11/2026' : flows.some(item => item.id === RESERVATION_SEARCH_FLOW_ID)
        ? 'Antes de vincular reserva futura · 20/11/2026' : flows.some(item => item.id === INITIAL_CONVERSATION_FLOW_ID)
          ? 'Antes de vincular búsqueda de reserva · 20/11/2026' : 'Antes de Inicio conversación · 20/11/2026', workspace, manifiesto: CONVERSATION_BASELINE });
      const verified = await cargarResguardo(resguardo.id);
      if (JSON.stringify(verified.workspace) !== JSON.stringify(workspace)) throw new Error('No se pudo verificar la copia completa del espacio de trabajo.');
      const nextFlows = installed.workspace.flows.map(item => belongsToPreviousConversation(item)
        ? { ...item, status: 'inactive', archivadoEnResguardo: resguardo.id } : item);
      if (!(await save(nextFlows, installed.workspace.genericApis))) throw new Error('El espacio de trabajo cambió. El resguardo está guardado; recargá antes de instalar los flujos.');
      setBackupRefresh(value => value + 1);
      setCatalogNotice(installed.warnings.join(' '));
      navigate(installed.warnings.length ? flowPath() : flowPath(INITIAL_CONVERSATION_FLOW_ID));
    } catch (error) { setCatalogNotice(error.message || 'No se pudo resguardar la versión anterior.'); }
    finally { setPreparingSimple(false); }
  }

  useEffect(() => {
    if (previousFlowId.current !== flowId) {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
      previousFlowId.current = flowId;
    }
  }, [flowId]);

  function updateFlow(nextFlow) {
    const stored = exampleGroup?.primary.id === nextFlow.id
      ? { ...nextFlow, exampleKey: RESERVATION_EXAMPLE_KEY }
      : nextFlow;
    return save(flows.map((item) => item.id === stored.id ? stored : item));
  }

  async function addFlow(example = false, name) {
    if (example && exampleGroup) {
      navigate(flowPath(exampleGroup.primary.id));
      return;
    }
    const created = example ? reservationExample() : createFlow();
    if (name?.trim()) created.name = name.trim();
    if (!example && flows.some((item) => item.name === created.name)) {
      const base = created.name;
      let suffix = 2;
      while (flows.some((item) => item.name === `${base} ${suffix}`)) suffix++;
      created.name = `${base} ${suffix}`;
    }
    if (await save([...flows, created])) { navigate(flowPath(created.id)); return true; }
    return false;
  }

  async function openHandler0Demo() {
    const demo = handler0Demo ? upgradeHandler0Demo(handler0Demo) : createHandler0Demo();
    const nextFlows = handler0Demo ? flows.map((item) => item.id === demo.id ? demo : item) : [...flows, demo];
    if (await save(nextFlows)) navigate(flowPath(demo.id));
  }

  async function openReservationIdentification() {
    const installed = ensureReservationIdentificationFlow(flows);
    if ((!installed.created && !installed.updated) || await save(installed.flows)) navigate(flowPath(installed.flow.id));
  }

  async function openGuestAssistance() {
    const result = ensureGuestAssistanceWorkspace({ flows, genericApis });
    setAssistanceNotice(result.warnings.join(" "));
    if (result.hubFlowId && (!result.changed || await save(result.workspace.flows, result.workspace.genericApis))) navigate(flowPath(result.hubFlowId));
  }

  async function prepareAssistance() {
    if (agent) return;
    if (!backendAccess) { onRequestAccess(); return; }
    setPreparingAssistance(true);
    setAssistanceNotice("");
    try {
      await setupAssistance();
      studio?.reload?.();
      studio?.notify?.("Los prompts de asistencia y la credencial están disponibles en Firebase.");
      setAssistanceNotice("Los prompts de asistencia están preparados. Los contenidos personalizados se conservaron.");
    } catch (error) {
      setAssistanceNotice(error.message || "No se pudieron preparar los prompts de asistencia.");
    } finally { setPreparingAssistance(false); }
  }

  function closeDeletion() {
    setDeletingFlow(null);
    requestAnimationFrame(() => deleteTrigger.current?.focus());
  }

  async function removeFlow() {
    if (!deletingFlow || flows.find((item) => item.id === deletingFlow.id) !== deletingFlow) {
      return "El flujo cambió. Cancelá y volvé a iniciar la eliminación.";
    }
    try {
      const remaining = deleteFlowFromCatalog(flows, deletingFlow.id);
      if (!(await save(remaining))) return "No se pudo guardar la eliminación. Revisá el aviso del espacio de trabajo.";
      setCatalogNotice(`Se eliminó «${flowName(deletingFlow)}».`);
      setDeletingFlow(null);
      requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
      return "";
    } catch (failure) {
      return failure.message || "No se pudo eliminar el flujo.";
    }
  }

  return (
    <div className="flow-page">
      <div className="studio-page-heading flow-page-heading">
        <div>
          {flowId && <Link to={flowPath()} className="flow-back"><ArrowLeft size={16} aria-hidden="true" /> Todos los flujos</Link>}
          <h1 ref={heading} tabIndex={-1}>{flow ? flowName(flow) : "Flujos"}</h1>
          {!flowId && <p>Seleccioná un flujo guardado para abrir su editor.</p>}
        </div>
        {!agent && !flowId && <div className="flow-catalog-actions">
          <button className="studio-button" type="button" disabled={loading || Boolean(failure)} onClick={() => { setCreatingFlow({ name: "" }); setCreateError(""); }}>
            <Plus size={16} aria-hidden="true" /> Nuevo flujo
          </button>
        </div>}
      </div>

      {failure && (
        <div className="flow-notice flow-notice-error" role="alert">
          <span>{failure}</span>
          <button className="studio-button secondary" type="button" onClick={reload}>Recargar flujos</button>
        </div>
      )}

      {migrationNotice && <p className="flow-notice" role="status">{migrationNotice}</p>}
      {!agent && (assistanceHub || flow?.guestAssistanceVersion) && <div className="flow-notice">
        <span>Los prompts de intención, extracción y conversación se editan desde la biblioteca.</span>
        <button className="studio-button secondary" type="button" disabled={preparingAssistance} onClick={prepareAssistance}>
          {preparingAssistance ? "Preparando prompts…" : "Preparar prompts en Firebase"}
        </button>
      </div>}
      {assistanceNotice && <p className="flow-notice" role="status">{assistanceNotice}</p>}
      {!flowId && catalogNotice && <p className="flow-notice" role="status">{catalogNotice}</p>}

      {!agent && !flowId && <ResguardosPanel key={backupRefresh} workspace={workspace} manifiesto={CONVERSATION_BASELINE}
        backendAccess={backendAccess} onRequestAccess={onRequestAccess} crearResguardo={crearResguardo}
        listarResguardos={listarResguardos} cargarResguardo={cargarResguardo} createMobileTest={createMobileTest} />}

      {loading ? <p className="studio-loading">Cargando flujos del agente…</p> : !flowId ? <FlowCatalog flows={visibleFlows} onCreateExample={() => addFlow(true)} onDelete={(selected, trigger) => {
        deleteTrigger.current = trigger;
        setCatalogNotice("");
        setDeletingFlow(selected);
      }} /> : flow ? (
        <FlowEditor key={`${agent?.agentId || "legacy"}:${flow.id}`} flow={flow} flows={flows} genericApis={genericApis} updateFlow={updateFlow} exampleGroup={exampleGroup} saving={saving}
          onSaveApi={(api, previous, nextFlow) => saveApiDefinition({ api, previous, flow, flows, genericApis, save, nextFlow })}
          onRemoveApi={(api) => {
            if (api.scope === "generic") {
              if (flows.some((item) => httpApiUsedBy(item, api.id, "generic"))) return false;
              return save(flows, genericApis.filter((item) => item.id !== api.id));
            }
            if (httpApiUsedBy(flow, api.id, "exclusive")) return false;
            return updateFlow({ ...flow, apis: flow.apis.filter((item) => item.id !== api.id) });
          }} />
      ) : (
        <section className="studio-panel" aria-label="Flujo no disponible">
          <EmptyState icon="flow" title="Flujo no disponible">
            {agent ? "El flujo de este enlace no pertenece al agente actual." : "El flujo de este enlace no está guardado en este navegador."}
          </EmptyState>
        </section>
      )}
      {!flowId && deletingFlow && <DeleteFlowDialog key={deletingFlow.id} flow={deletingFlow} flows={flows}
        onClose={closeDeletion} onDelete={removeFlow} />}
      {creatingFlow && <Modal title="Nuevo flujo" onClose={() => { if (!creating) setCreatingFlow(null); }}>
        <form onSubmit={async event => {
          event.preventDefault(); if (creating || !creatingFlow.name.trim()) return;
          setCreating(true); setCreateError("");
          try { if (await addFlow(false, creatingFlow.name)) setCreatingFlow(null); else setCreateError("No se pudo guardar el flujo. Recargá el agente antes de continuar."); }
          finally { setCreating(false); }
        }}>
          <label className="flow-field">Nombre del flujo<input autoFocus required maxLength={200} value={creatingFlow.name} onChange={event => setCreatingFlow({ name: event.target.value })} /></label>
          {createError && <p className="flow-error-text" role="alert">{createError}</p>}
          <div className="flow-modal-actions"><button type="button" className="studio-button secondary" disabled={creating} onClick={() => setCreatingFlow(null)}>Cancelar</button><button className="studio-button" type="submit" disabled={creating || loading || !creatingFlow.name.trim()}>{creating ? "Guardando…" : "Crear flujo"}</button></div>
        </form>
      </Modal>}
      {access}
    </div>
  );
}

function MobileTestLinkDialog({ flow, flows, genericApis, onClose }) {
  const { editorProps: { backendAccess, onRequestAccess, createMobileTest }, access } = useHttpBackend();
  const [url, setUrl] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const linkField = useRef(null);
  const errors = validateFlow(flow, flows, genericApis);

  async function create() {
    if (!backendAccess) { onRequestAccess(); return; }
    if (errors.length || creating) return;
    setCreating(true); setError("");
    try {
      if (typeof createMobileTest !== "function") throw new Error("Volvé a cargar Studio para preparar la prueba móvil.");
      const snapshot = await createMobileTest(mobileTestPayload({ flowId: flow.id, flows: flows.some((entry) => entry.id === flow.id) ? flows : [...flows, flow], genericApis }));
      if (!snapshot?.id) throw new Error("No se pudo crear el enlace de prueba.");
      setUrl(new URL(`/simular/${encodeURIComponent(snapshot.id)}`, window.location.origin).href);
    } catch (failure) { setError(failure.message || "No se pudo crear la prueba. Intentá de nuevo."); }
    finally { setCreating(false); }
  }

  async function copy() {
    try { await navigator.clipboard.writeText(url); setCopied(true); }
    catch { linkField.current?.focus(); linkField.current?.select(); setError("Seleccioné el enlace para que puedas copiarlo."); }
  }

  return <Modal title="Probar desde el celular" onClose={() => { if (!creating) onClose(); }}>
    <p className="flow-hint">Creá un enlace privado de <strong>{flow.name}</strong> y abrilo en el navegador del celular con tu cuenta de operador.</p>
    <p className="flow-hint">La prueba guarda una copia de estos flujos. Usa IA y búsquedas reales; las reservas y solicitudes son simuladas.</p>
    {errors.length > 0 && <div className="flow-notice flow-notice-error" role="alert"><p>Corregí estos datos antes de crear el enlace:</p><ul>{errors.map((entry, index) => <li key={index}>{entry}</li>)}</ul></div>}
    {url && <label className="flow-field">Enlace de prueba<input ref={linkField} readOnly value={url} onFocus={(event) => event.target.select()} /></label>}
    {url && <p className="flow-hint">Los cambios posteriores en los pasos del flujo no modifican esta copia. Generá otro enlace para probar una versión nueva.</p>}
    {error && <p className="flow-error-text" role="alert">{error}</p>}
    <div className="flow-modal-actions">
      {url ? <>
        <a className="studio-button secondary" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} /> Abrir prueba</a>
        <button className="studio-button" type="button" onClick={copy}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? "Enlace copiado" : "Copiar enlace"}</button>
      </> : <button className="studio-button" type="button" onClick={create} disabled={creating || errors.length > 0}>
        <Smartphone size={16} />{creating ? "Creando prueba…" : backendAccess ? "Crear enlace privado" : "Ingresar para crear enlace"}
      </button>}
    </div>
    {access}
  </Modal>;
}

function FlowEditor({ flow, flows, genericApis, updateFlow, exampleGroup, onSaveApi, onRemoveApi, saving }) {
  const agent = useAgentWorkspace(), flowPath = useFlowPath();
  const tabScope = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const [tab, setTab] = useState(location.state?.versions ? "versions" : "steps");
  const [apiLaunch, setApiLaunch] = useState(null);
  const apiGuard = useRef(null);
  const [selectedStepId, setSelectedStepId] = useState(location.state?.stepId);
  const [newType, setNewType] = useState("whatsapp");
  const [validating, setValidating] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [mobileTestOpen, setMobileTestOpen] = useState(false);
  const [deletingStep, setDeletingStep] = useState(false);

  const step = flow.steps.find((item) => item.id === selectedStepId) ||
    flow.steps.find((item) => item.id === flow.startStepId) || flow.steps[0];
  const stepIndex = flow.steps.indexOf(step);
  const errors = validating ? validateFlow(flow, flows, genericApis) : [];

  function select(targetFlowId, stepId) {
    if (flow.id !== targetFlowId) {
      navigate(flowPath(targetFlowId), { state: { stepId } });
      return;
    }
    setSelectedStepId(stepId);
    setApiLaunch(null);
    setTab("steps");
    setValidating(false);
  }

  function changeTab(nextTab) {
    if (nextTab === tab) return;
    const proceed = () => {
      setApiLaunch(null);
      setTab(nextTab);
    };
    if (tab === "apis" && apiGuard.current) apiGuard.current(proceed);
    else proceed();
  }

  function openApi(apiId, create = false, legacy = false, panel) {
    setApiLaunch({ key: globalThis.crypto.randomUUID(), apiId, stepId: step.id, create, legacy, panel });
    setTab("apis");
  }

  async function addStep() {
    const created = createStep(newType);
    if (await updateFlow({ ...flow, steps: [...flow.steps, created], startStepId: flow.startStepId || created.id })) {
      select(flow.id, created.id);
    }
  }

  async function moveStep(offset) {
    const nextIndex = stepIndex + offset;
    if (nextIndex < 0 || nextIndex >= flow.steps.length) return;
    const steps = [...flow.steps];
    [steps[stepIndex], steps[nextIndex]] = [steps[nextIndex], steps[stepIndex]];
    await updateFlow({ ...flow, steps });
  }

  async function updateStep(nextStep) {
    return updateFlow({ ...flow, steps: flow.steps.map((item) => item.id === nextStep.id ? nextStep : item) });
  }

  async function removeStep() {
    const next = removeFlowStep(flow, step.id);
    if (await updateFlow(next)) {
      setDeletingStep(false);
      select(next.id, next.steps[Math.min(stepIndex, next.steps.length - 1)]?.id);
    }
  }

  return (
    <>
          <section className="studio-panel flow-header" aria-label="Configuración del flujo">
            <div className="flow-toolbar">
              <div className="flow-toolbar-fields">
                <label className="flow-field">
                  Nombre del flujo
                  <input value={flow.name ?? ""} onChange={(event) => updateFlow({ ...flow, name: event.target.value })} />
                </label>
                <label className="flow-field flow-status-field">
                  Estado en Studio
                  <select value={flow.status === "inactive" ? "inactive" : "development"} aria-describedby={`${tabScope}-local`} onChange={(event) => updateFlow({ ...flow, status: event.target.value, ...(agent ? { active: event.target.value !== "inactive" } : {}) })}>
                    <option value="development">{agent ? "Borrador" : flowProductionVersion(flow) ? "Producción en Studio" : "Desarrollo"}</option>
                    <option value="inactive">Inactivo</option>
                  </select>
                </label>
              </div>
              <div className="flow-toolbar-actions">
                <small id={`${tabScope}-local`}><Check size={14} aria-hidden="true" /> Borrador v{getDraftVersion(flow)} · {saving ? "Guardando…" : agent ? "Borrador del agente" : "Guardado en este navegador"}</small>
                <button className="studio-button secondary" type="button" aria-expanded={validating} onClick={() => setValidating(!validating)}>Validar</button>
                {!agent && <><button className="studio-button secondary" type="button" onClick={() => setMobileTestOpen(true)}><Smartphone size={16} aria-hidden="true" /> Probar en celular</button>
                <button className="studio-button" type="button" onClick={() => setPreviewing(true)}>Simular</button></>}
              </div>
            </div>
            <FlowTabs scope={tabScope} tab={tab} onChange={changeTab} />
          </section>

          {validating && (
            <div className={`flow-notice${errors.length ? " flow-notice-error" : ""}`} role="status">
              {errors.length ? <ul>{errors.map((error, index) => <li key={index}>{error}</li>)}</ul> : "El flujo está listo para simular."}
            </div>
          )}

          <div role="tabpanel" id={`${tabScope}-panel`} aria-labelledby={`${tabScope}-${tab}`}>
          {tab === "steps" ? <div className="flow-layout">
            <FlowStepMap flow={flow} flows={flows} step={step} onSelect={select}
              newType={newType} onChangeNewType={setNewType} onAddStep={addStep} />

            {step && (
              <section className="studio-panel flow-step-panel" aria-label="Editor del paso seleccionado">
                <div className="flow-step-panel-heading">
                  <div>
                    <p>Paso {stepIndex + 1} · {FLOW_STEP_LABELS[step.type]}</p>
                    <h2>{step.name || "Paso sin nombre"}</h2>
                  </div>
                  <div className="flow-step-actions">
                    <button className="studio-button secondary" type="button" disabled={step.id === flow.startStepId} onClick={() => updateFlow({ ...flow, startStepId: step.id })}>Marcar inicio</button>
                    <button className="studio-button secondary flow-icon-button" type="button" aria-label="Mover paso arriba" disabled={stepIndex <= 0} onClick={() => moveStep(-1)}><ArrowUp size={16} aria-hidden="true" /></button>
                    <button className="studio-button secondary flow-icon-button" type="button" aria-label="Mover paso abajo" disabled={stepIndex >= flow.steps.length - 1} onClick={() => moveStep(1)}><ArrowDown size={16} aria-hidden="true" /></button>
                    <button className="studio-button secondary flow-icon-button" type="button" aria-label="Eliminar paso" disabled={flow.steps.length < 2} onClick={() => setDeletingStep(true)}><Trash2 size={16} aria-hidden="true" /></button>
                  </div>
                </div>
                <FlowStepEditor key={step.id} flow={flow} flows={flows} genericApis={genericApis} step={step}
                  predecessors={getPredecessors(flow, step.id, flows)} onChange={updateStep} onSelectPredecessor={select}
                  onOpenApi={openApi} onOrganizeOutputs={() => updateFlow(organizeHttpStepOutputs(flow, step.id, genericApis))} />
              </section>
            )}
          </div> : tab === "versions" ? (
            <FlowVersions flow={flow} flows={flows} genericApis={genericApis} onChange={updateFlow} exampleGroup={exampleGroup} onEdit={() => setTab("steps")} agentScoped={Boolean(agent)} />
          ) : tab === "apis" ? (
            <ApiLibrary key={apiLaunch?.key ?? flow.id} flow={flow} flows={flows} genericApis={genericApis} launch={apiLaunch}
              onSaveApi={onSaveApi} onRemoveApi={onRemoveApi} onChangeFlow={updateFlow}
              registerGuard={(guard) => { apiGuard.current = guard; }}
              onReturnToStep={(stepId) => select(flow.id, stepId)} />
          ) : <FlowResources key={`${flow.id}:${tab}`} tab={tab} flow={flow} flows={flows} genericApis={genericApis} onChange={updateFlow} />}
          </div>
      {previewing && <FlowPreview flow={flow} flows={flows} genericApis={genericApis} onClose={() => setPreviewing(false)} />}
      {mobileTestOpen && <MobileTestLinkDialog flow={flow} flows={flows} genericApis={genericApis} onClose={() => setMobileTestOpen(false)} />}
      {deletingStep && step && (
        <Modal title="Eliminar paso" onClose={() => setDeletingStep(false)}>
          <p>Se eliminará «{step.name || "Paso sin nombre"}» y los enlaces del flujo que llegan a ese paso.</p>
          <div className="flow-modal-actions">
            <button className="studio-button secondary" type="button" onClick={() => setDeletingStep(false)}>Cancelar</button>
            <button className="studio-button" type="button" onClick={removeStep}>Eliminar paso</button>
          </div>
        </Modal>
      )}
    </>
  );
}
