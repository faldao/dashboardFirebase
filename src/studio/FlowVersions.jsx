import { useState } from "react";
import { Link } from "react-router-dom";
import { Clock3, GitBranch } from "lucide-react";
import { FLOW_STEP_LABELS, validateFlow } from "../../lib/studio/flow-model.mjs";
import {
  activateFlowVersion,
  canSaveFlowVersion,
  flowProductionVersion,
  getDraftVersion,
  getFlowVersion,
  publishFlowVersion,
  restoreFlowVersionAsDraft,
} from "../../lib/studio/flow-versions.mjs";
import FlowPreview from "./FlowPreview";
import { Modal } from "./StudioShell";
import { agentPath, useAgentWorkspace } from "./AgentWorkspace";

const dateTime = new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short" });

function FlowVersionRow({ record, production, onActivate, onRestore, onPreview, agentScoped }) {
  const { number, snapshot, savedAt } = record;
  const date = new Date(savedAt);
  const active = number === production;

  return (
    <li className="flow-version-row">
      <div className="flow-version-row-main">
        <div>
          <div className="flow-version-title">
            <strong>{agentScoped ? "Revisión" : "Versión"} {number}</strong>
            {active && <span className="flow-status flow-status-production">Elegida para producción</span>}
          </div>
          <p className="flow-version-meta">
            <Clock3 size={14} aria-hidden="true" />
            {Number.isFinite(+date) && <time dateTime={date.toISOString()}>{dateTime.format(date)} · </time>}
            {snapshot.steps.length} {snapshot.steps.length === 1 ? "paso" : "pasos"}
          </p>
        </div>
        <div className="flow-version-actions">
          {!agentScoped && <button className="studio-button secondary" type="button" onClick={() => onPreview(snapshot)}>Simular v{number}</button>}
          <button className="studio-button secondary" type="button" onClick={() => onRestore(number)}>Editar a partir de v{number}</button>
          {!agentScoped && !active && (
            <button className="studio-button secondary" type="button" onClick={() => onActivate(number)}>Elegir v{number} para producción</button>
          )}
        </div>
      </div>
      <details className="flow-version-steps">
        <summary>Ver pasos de la v{number}</summary>
        <ol>
          {snapshot.steps.map((step) => (
            <li key={step.id}>{step.name || "Paso sin nombre"} <small>· {FLOW_STEP_LABELS[step.type]}</small></li>
          ))}
        </ol>
      </details>
    </li>
  );
}

export default function FlowVersions({ flow, flows, genericApis, onChange, exampleGroup, onEdit, agentScoped = false }) {
  const agent = useAgentWorkspace();
  const flowPath = id => agent ? agentPath(agent.agentId, "flujos", id) : `/flujos/${encodeURIComponent(id)}`;
  const [action, setAction] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [preview, setPreview] = useState(null);
  const [pending, setPending] = useState(false);
  const versions = (flow.versions || []).slice().reverse();
  const draft = getDraftVersion(flow);
  const production = agentScoped ? null : flowProductionVersion(flow);
  const canSave = canSaveFlowVersion(flow);
  const canRestore = action?.kind === "restore";
  const activation = action?.kind === "activate";
  const previousCopies = exampleGroup?.primary.id === flow.id ? exampleGroup.copies : [];
  const destinations = flows.map((item) => item.id === flow.id ? (preview ?? flow) :
    agentScoped ? item : getFlowVersion(item, flowProductionVersion(item)) ?? item);

  async function commit(next, message) {
    if (pending) return;
    setPending(true);
    try {
      if (await onChange(agentScoped ? { ...next, productionVersion: null } : next)) { setFeedback({ message }); setAction(null); }
      else setFeedback({ errors: ["No se pudo guardar la revisión. Recargá el espacio de trabajo antes de continuar."] });
    } finally { setPending(false); }
  }

  async function saveVersion() {
    await commit(publishFlowVersion(flow, { activate: false }), `Guardaste la ${agentScoped ? "revisión" : "versión"} ${draft}. Ya podés seguir en el borrador v${draft + 1}.`);
  }

  async function confirm() {
    if (canRestore) {
      const safeFlow = canSave ? publishFlowVersion(flow, { activate: false }) : flow;
      const next = restoreFlowVersionAsDraft(safeFlow, action.number);
      await commit(next, `El borrador v${getDraftVersion(next)} queda listo para editar a partir de la ${agentScoped ? "revisión" : "versión"} ${action.number}.`);
      return;
    }

    const snapshot = activation ? getFlowVersion(flow, action.number) : flow;
    const errors = validateFlow(snapshot, destinations, genericApis);
    if (errors.length) {
      setFeedback({ errors });
      setAction(null);
      return;
    }

    const next = activation ? activateFlowVersion(flow, action.number) : publishFlowVersion(flow);
    await commit({ ...next, status: "development" }, `La versión ${action.number} quedó elegida para producción en Studio.`);
  }

  return (
    <section className="studio-panel flow-versions" aria-label="Historial de versiones">
      <div className="flow-version-row-main flow-versions-heading">
        <div>
          <h2>{agentScoped ? "Revisiones del flujo" : "Versiones"}</h2>
          <p className="flow-hint">{agentScoped ? "Estas copias ayudan a editar el borrador. La versión que usa el agente se elige con Implementar, para todo su espacio de trabajo." : "El historial se guarda en este navegador. WhatsApp usa la configuración de su backend."}</p>
        </div>
        <span className="flow-status flow-status-development"><GitBranch size={13} aria-hidden="true" /> Borrador v{draft}</span>
      </div>

      <div className="flow-version-row flow-version-row-main">
        <div>
          <strong>Borrador v{draft}</strong>
          <p className="flow-hint">{canSave ? "Guardá una copia del diseño actual como versión." : "El borrador coincide con la última versión guardada."}</p>
        </div>
        <div className="flow-version-actions">
          <button className="studio-button secondary" type="button" onClick={onEdit}>Volver al editor</button>
          <button className="studio-button secondary" type="button" disabled={pending || !canSave} onClick={saveVersion}>{agentScoped ? "Guardar revisión" : "Guardar versión"}</button>
          {!agentScoped && <button className="studio-button" type="button" disabled={pending || !canSave} onClick={() => setAction({ kind: "publish", number: draft })}>Guardar y elegir para producción</button>}
        </div>
      </div>

      {feedback && (
        <div className={`flow-notice${feedback.errors ? " flow-notice-error" : ""}`} role={feedback.errors ? "alert" : "status"}>
          {feedback.errors ? <div>
            <strong>Corregí estos puntos para elegir la versión para producción.</strong>
            <ul>{feedback.errors.map((error, index) => <li key={index}>{error}</li>)}</ul>
          </div> : feedback.message}
        </div>
      )}

      {versions.length > 0 ? (
        <ul className="flow-version-list">
          {versions.map((record) => (
            <FlowVersionRow key={record.number} record={record} production={production} onPreview={setPreview} agentScoped={agentScoped}
              onActivate={(number) => setAction({ kind: "activate", number })}
              onRestore={(number) => setAction({ kind: "restore", number })} />
          ))}
        </ul>
      ) : <p className="flow-hint">Todavía no hay versiones guardadas.</p>}

      {previousCopies.length > 0 && (
        <details className="flow-previous-copies">
          <summary>Copias anteriores del ejemplo ({previousCopies.length})</summary>
          <ul>
            {previousCopies.map((copy, index) => <li key={copy.id}>
              <Link to={flowPath(copy.id)}>Abrir copia {index + 1} · {copy.steps.length} pasos</Link>
              {copy.versions?.length > 0 && <Link to={flowPath(copy.id)} state={{ versions: true }}>Ver versiones</Link>}
            </li>)}
          </ul>
        </details>
      )}
      {exampleGroup?.copies.some((copy) => copy.id === flow.id) && (
        <Link to={flowPath(exampleGroup.primary.id)} state={{ versions: true }}>Volver a las versiones del flujo principal</Link>
      )}

      {action && (
        <Modal title={canRestore ? `Editar a partir de la v${action.number}` : `Elegir la v${action.number} para producción en Studio`} onClose={() => setAction(null)}>
          <p>{canRestore
            ? canSave ? `El borrador actual se guardará como versión ${draft}. Se copiará la versión ${action.number} a un nuevo borrador.` : `Se copiará la versión ${action.number} al borrador v${draft}.`
            : "La selección se guarda en este navegador. Para que WhatsApp la ejecute, el backend tiene que cargar las versiones de Studio."}</p>
          <div className="flow-modal-actions">
            <button className="studio-button secondary" type="button" onClick={() => setAction(null)}>Cancelar</button>
            <button className="studio-button" type="button" disabled={pending} onClick={confirm}>{pending ? "Guardando…" : canRestore ? "Preparar borrador" : "Confirmar selección"}</button>
          </div>
        </Modal>
      )}
      {preview && <FlowPreview flow={preview} flows={destinations} genericApis={genericApis} onClose={() => setPreview(null)} />}
    </section>
  );
}
