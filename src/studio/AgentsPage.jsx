import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, Bot, GitBranch, Import, Info, Layers, Plus, RefreshCw, Smartphone } from "lucide-react";
import { readLegacyWorkspace } from "../../lib/studio/agent-resources.mjs";
import { agentPath, requestAgentApi, useAgentWorkspace, useAgentOperatorSession } from "./AgentWorkspace";
import { useHttpBackend } from "./HttpBackend";
import { Modal } from "./StudioShell";
import "./studio.css";
import "./agents.css";

const MIGRATION_KEY = "viproomer.studio.agents.legacy-import.v1";
const bootstrapRequests = new Map();
// Existing, user-confirmed number. It is draft metadata, never a connection flag.
const OSVALDO_DRAFT_CHANNEL = { phoneNumberId: "1509160268950738", displayPhoneNumber: "+5492944537422" };
const version = value => Number.isInteger(Number(value)) && Number(value) > 0 ? `v${Number(value)}` : "Sin versión";
export function AgentVersionLabels({ agent }) {
  return <div className="agent-version-labels"><span className="agent-version development"><GitBranch size={13} /> Desarrollo {version(agent.draftVersion)}</span>
    <span className={`agent-version ${agent.production ? "operative" : "unpublished"}`}><Layers size={13} />{agent.production ? `Operativa ${version(agent.production.version)}` : "Sin implementar"}</span></div>;
}
function legacyWorkspace() {
  try {
    const workspace = readLegacyWorkspace();
    if (!workspace.flows.length && !workspace.genericApis.length) return null;
    return { ...workspace, prompts: [] };
  } catch { return null; }
}
function migrationAlreadyRecorded(agents) { try { const receipt = JSON.parse(localStorage.getItem(MIGRATION_KEY) || "null"); return Boolean(receipt && agents.some(agent => agent.id === receipt.agentId)); } catch { return false; } }
function prepareInitialOsvaldo(uid) {
  if (!bootstrapRequests.has(uid)) {
    const workspace = legacyWorkspace();
    const pending = requestAgentApi("create", { name: "Osvaldo", description: "Espacio de trabajo actual.", whatsapp: OSVALDO_DRAFT_CHANNEL,
      importLegacyPrompts: true, ...(workspace ? { workspace } : {}) }).then(data => {
      if (!data.agent?.id) throw new Error("El servidor no confirmó la preparación de Osvaldo.");
      try { localStorage.setItem(MIGRATION_KEY, JSON.stringify({ agentId: data.agent.id, importedAt: new Date().toISOString() })); } catch { /* The server also deduplicates the import by owner. */ }
      return data.agent;
    }).catch(failure => { bootstrapRequests.delete(uid); throw failure; });
    bootstrapRequests.set(uid, pending);
  }
  return bootstrapRequests.get(uid);
}

function CreateAgentDialog({ migration, onClose, onCreated }) {
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault(); const form = new FormData(event.currentTarget); setPending(true); setError("");
    try {
      const workspace = migration ? legacyWorkspace() : { flows: [], genericApis: [], prompts: [] };
      if (migration && !workspace) throw new Error("No encontramos un espacio local válido para importar.");
      const data = await requestAgentApi("create", { name: migration ? "Osvaldo" : String(form.get("name")).trim(), description: String(form.get("description") || "").trim(),
        whatsapp: { phoneNumberId: String(form.get("phoneNumberId") || "").trim(), displayPhoneNumber: String(form.get("displayPhoneNumber") || "").trim() },
        workspace, ...(migration ? { importLegacyPrompts: true } : {}) });
      if (!data.agent?.id) throw new Error("El servidor no confirmó la creación del agente.");
      if (migration) { try { localStorage.setItem(MIGRATION_KEY, JSON.stringify({ agentId: data.agent.id, importedAt: new Date().toISOString() })); } catch { /* The server owns migration idempotency. */ } }
      onCreated(data.agent);
    } catch (failure) { setError(failure.message); } finally { setPending(false); }
  }
  return <Modal title={migration ? "Importar espacio actual a Osvaldo" : "Crear agente"} onClose={() => !pending && onClose()} className="agent-form-modal">
    <p className="agent-form-intro">{migration ? "Se copiarán los flujos y las APIs guardados en este navegador. El servidor incorporará los prompts actuales a Osvaldo y conservará los originales."
      : "Dale un nombre al agente. Podés configurar su número de WhatsApp ahora o más adelante."}</p>
    <form onSubmit={submit}>
      <label className="agent-field">Nombre<input name="name" autoFocus required maxLength={100} defaultValue={migration ? "Osvaldo" : ""} readOnly={migration} placeholder="Por ejemplo, Reservas" /></label>
      <label className="agent-field">Descripción <span>Opcional</span><textarea name="description" rows={3} maxLength={1000} placeholder="Qué atiende este agente" /></label>
      <div className="agent-form-grid"><label className="agent-field">ID del número de WhatsApp <span>Opcional</span><input name="phoneNumberId" inputMode="numeric" pattern="[0-9]{5,30}" maxLength={30} placeholder="Phone Number ID de Meta" /></label>
        <label className="agent-field">Número visible <span>Opcional</span><input name="displayPhoneNumber" type="tel" maxLength={40} placeholder="+54 9 …" /></label></div>
      <p className="agent-form-note">Guardar un número no confirma que esté conectado a Meta. El canal operativo se asigna al implementar una versión.</p>
      {error && <p className="agent-error" role="alert">{error}</p>}
      <div className="agent-dialog-actions"><button type="button" className="studio-button secondary" disabled={pending} onClick={onClose}>Cancelar</button>
        <button type="submit" className="studio-button" disabled={pending}>{pending ? "Guardando…" : migration ? "Importar a Osvaldo" : "Crear agente"}</button></div>
    </form>
  </Modal>;
}

export default function AgentsPage() {
  const { editorProps: { backendAccess, backendReady, onRequestAccess }, access } = useHttpBackend();
  const operator = useAgentOperatorSession();
  const navigate = useNavigate();
  const [agents, setAgents] = useState([]), [loading, setLoading] = useState(false), [error, setError] = useState("");
  const [listOwner, setListOwner] = useState(null);
  const [refresh, setRefresh] = useState(0), [dialog, setDialog] = useState(null), [preparing, setPreparing] = useState(false);
  const [legacy] = useState(legacyWorkspace);
  useEffect(() => {
    if (!backendReady || !backendAccess || !operator.ready || !operator.allowed) { setAgents([]); setLoading(false); setPreparing(false); return; }
    const controller = new AbortController(); setLoading(true); setPreparing(false); setError("");
    requestAgentApi("list", {}, { signal: controller.signal }).then(async data => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.agents)) throw new Error("No pudimos leer la lista de agentes.");
      if (!data.agents.length) {
        setPreparing(true);
        const agent = await prepareInitialOsvaldo(operator.uid);
        if (!controller.signal.aborted) { setAgents([agent]); setListOwner(operator.uid); }
      } else { setAgents(data.agents); setListOwner(operator.uid); }
    }).catch(failure => { if (!controller.signal.aborted) setError(failure.message); }).finally(() => { if (!controller.signal.aborted) { setLoading(false); setPreparing(false); } });
    return () => { controller.abort(); };
  }, [backendReady, backendAccess, operator.ready, operator.allowed, operator.uid, refresh]);
  const visibleAgents = listOwner === operator.uid ? agents : [];
  const listing = loading || Boolean(operator.allowed && operator.uid && listOwner !== operator.uid && !error);
  const migrationAvailable = legacy && !migrationAlreadyRecorded(visibleAgents) && !visibleAgents.some(agent => agent.name?.trim().toLocaleLowerCase("es") === "osvaldo");
  return <div className="studio-app agents-home">
    <header className="agents-home-header"><Link to="/agentes" className="agents-brand"><span>v<span>·</span></span><div>viproomer<small>AGENT STUDIO</small></div></Link>
      <Link to="/desarrollo" className="studio-button secondary"><GitBranch size={16} /> Desarrollo</Link><span className="agents-home-caption">Tu equipo de agentes</span></header>
    <main className="agents-home-content">
      <div className="agents-home-heading"><div><p className="agents-eyebrow">AGENTES</p><h1>Un espacio para cada agente.</h1><p>Definí sus flujos, probá los cambios y elegí qué versión queda operativa.</p></div>
        <button type="button" className="studio-button" disabled={!backendAccess || !backendReady || listing} onClick={() => setDialog("create")}><Plus size={17} /> Crear agente</button></div>
      {!backendReady ? <div className="agents-state" role="status">Comprobando tu sesión…</div> : !backendAccess ? <section className="agents-access studio-panel"><span className="agents-access-icon"><Bot size={28} /></span>
        <h2>Ingresá a tu espacio de agentes</h2><p>Usá tu cuenta de operador para ver y administrar los agentes guardados.</p><button className="studio-button" onClick={onRequestAccess}>Ingresar</button></section> : <>
        {error && <div className="agent-error agent-error-panel" role="alert"><p>{error}</p><button type="button" className="studio-button secondary" onClick={() => setRefresh(value => value + 1)}><RefreshCw size={15} /> Reintentar</button></div>}
        {listing ? preparing ? <div className="agents-state" role="status">Preparando Osvaldo…</div> : <div className="agents-loading" role="status" aria-label="Cargando agentes"><div /><div /><div /></div> : !error && <>
          <div className="agents-list-heading"><h2>Tus agentes <span>{visibleAgents.length}</span></h2><p>Los cambios se guardan en la versión de desarrollo de cada agente.</p></div>
          {visibleAgents.length ? <div className="agents-grid">{visibleAgents.map(agent => <Link className="agent-card" to={agentPath(agent.id)} key={agent.id}>
            <div className="agent-card-heading"><span className="agent-mark"><Bot size={24} /></span><ArrowRight className="agent-card-arrow" size={19} /></div>
            <h2>{agent.name || "Agente sin nombre"}</h2><p className="agent-card-description">{agent.description || "Su espacio de trabajo está listo para configurar."}</p>
            <div className="agent-card-phone"><Smartphone size={15} /><div>{agent.whatsapp?.displayPhoneNumber || agent.whatsapp?.phoneNumberId || "Sin número asignado"}<small>WhatsApp del borrador</small></div></div>
            <AgentVersionLabels agent={agent} /><div className="agent-card-footer">Abrir agente <ArrowRight size={14} /></div>
          </Link>)}</div> : <section className="agents-empty studio-panel"><Bot size={35} /><h2>Tu primer agente empieza acá</h2><p>Creá un agente para organizar sus flujos, prompts y canales.</p><button className="studio-button" onClick={() => setDialog("create")}><Plus size={16} /> Crear agente</button></section>}
          {migrationAvailable && <section className="agents-import"><span><Import size={21} /></span><div><h3>Traé tu espacio actual a Osvaldo</h3><p>{legacy.flows.length} flujos y {legacy.genericApis.length} APIs de este navegador. Se conserva la copia local y los prompts originales.</p></div>
            <button type="button" className="studio-button secondary" onClick={() => setDialog("migration")}>Revisar importación <ArrowRight size={15} /></button></section>}
        </>}
      </>}
    </main>
    <footer className="agents-home-footer">Viproomer Agent Studio <span>Desarrollo y operación, en su lugar.</span></footer>
    {access}{dialog && <CreateAgentDialog migration={dialog === "migration"} onClose={() => setDialog(null)} onCreated={agent => navigate(agentPath(agent.id))} />}
  </div>;
}

export function AgentWhatsAppPage() {
  const context = useAgentWorkspace(), { agent, saving, saveAgentDetails, notify, setResourceDirty } = context;
  const [phoneNumberId, setPhone] = useState(agent.whatsapp?.phoneNumberId || ""), [displayPhoneNumber, setDisplay] = useState(agent.whatsapp?.displayPhoneNumber || ""), [error, setError] = useState("");
  const dirty = phoneNumberId !== (agent.whatsapp?.phoneNumberId || "") || displayPhoneNumber !== (agent.whatsapp?.displayPhoneNumber || "");
  useEffect(() => { setPhone(agent.whatsapp?.phoneNumberId || ""); setDisplay(agent.whatsapp?.displayPhoneNumber || ""); }, [agent.id, agent.whatsapp?.phoneNumberId, agent.whatsapp?.displayPhoneNumber]);
  useEffect(() => { setResourceDirty("whatsapp-channel", dirty); return () => setResourceDirty("whatsapp-channel", false); }, [dirty, setResourceDirty]);
  async function save(event) { event.preventDefault(); setError(""); try { await saveAgentDetails({ whatsapp: { phoneNumberId: phoneNumberId.trim(), displayPhoneNumber: displayPhoneNumber.trim() } }); notify("Número del borrador guardado."); } catch (failure) { setError(failure.message); } }
  return <div className="agent-channel-page"><div className="studio-page-heading"><div><h1>WhatsApp</h1><p>El canal de {agent.name}, con su configuración de desarrollo y su versión operativa.</p></div></div>
    <div className="agent-channel-grid"><section className="studio-panel agent-channel-form"><span className="agents-eyebrow">DESARROLLO</span><h2>Número del agente</h2><p>Esta configuración se asigna al canal operativo cuando implementás una versión.</p>
      <form onSubmit={save}><label className="agent-field">Phone Number ID<input inputMode="numeric" pattern="[0-9]{5,30}" maxLength={30} value={phoneNumberId} onChange={event => setPhone(event.target.value)} placeholder="ID del número en Meta" /></label>
        <label className="agent-field">Número visible<input type="tel" maxLength={40} value={displayPhoneNumber} onChange={event => setDisplay(event.target.value)} placeholder="+54 9 …" /></label>
        {error && <p className="agent-error" role="alert">{error}</p>}<button type="submit" className="studio-button" disabled={saving || !dirty}>{saving ? "Guardando…" : "Guardar número"}</button></form></section>
      <section className="studio-panel agent-channel-status"><span className="agents-eyebrow">OPERACIÓN</span><h2>{agent.production ? `Versión ${version(agent.production.version)}` : "Sin versión operativa"}</h2>
        {agent.production?.phoneNumberId ? <p className="agent-operational-phone"><Smartphone size={19} /> ID {agent.production.phoneNumberId}</p> : <p>Todavía no hay un número asignado a una versión operativa de este agente.</p>}
        <div className="agent-meta-status"><Info size={17} /><div><strong>La conexión con Meta se verifica por separado</strong><p>El número guardado y la asignación de una versión no confirman que WhatsApp esté conectado ni habilitado para enviar mensajes.</p></div></div>
      </section></div>
  </div>;
}
