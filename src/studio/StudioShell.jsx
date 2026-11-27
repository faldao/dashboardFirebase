import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { GitBranch, History, Play, Plus, Rocket } from "lucide-react";
import { subscribePrompts } from "./store";
import { agentPath, useAgentWorkspace } from "./AgentWorkspace";
import { useHttpBackend } from "./HttpBackend";
import Icon from "./Icons";
import "./studio.css";
import "./agents.css";
import { firebaseEnvironment, firebaseEnvironmentIssue } from '../firebase';

const StudioContext = createContext(null);
export const useStudio = () => useContext(StudioContext);
export function StudioProvider({ children }) {
  const agentWorkspace = useAgentWorkspace();
  const [prompts, setPrompts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [limited, setLimited] = useState(false);
  const [refresh, setRefresh] = useState(0),
    [toast, setToast] = useState("");
  useEffect(() => {
    if (agentWorkspace) return;
    setLoading(true);
    setError("");
    setLimited(false);
    return subscribePrompts(
      (records, partial) => {
        setPrompts(records);
        setLimited(partial);
        setLoading(false);
        setError("");
      },
      (failure) => {
        setLoading(false);
        setError(
          failure.code === "permission-denied"
            ? "La sesión no tiene permiso para leer esta colección en Firebase."
            : failure.message,
        );
      },
    );
  }, [refresh, Boolean(agentWorkspace)]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <StudioContext.Provider
      value={agentWorkspace ? {
        prompts: agentWorkspace.prompts, loading: agentWorkspace.loading, error: agentWorkspace.error, limited: false,
        reload: agentWorkspace.reload, notify: agentWorkspace.notify,
      } : {
        prompts,
        loading,
        error,
        limited,
        reload: () => setRefresh((value) => value + 1),
        notify: setToast,
      }}
    >
      {children}
      {!agentWorkspace && toast && (
        <div className="studio-toast" role="status">
          <Icon name="check" />
          <span>{toast}</span>
          <button aria-label="Cerrar aviso" onClick={() => setToast("")}>
            ×
          </button>
        </div>
      )}
    </StudioContext.Provider>
  );
}

export function PromptReadNotice() {
  const { error, limited, reload } = useStudio();
  if (!error && !limited) return null;
  return (
    <div className="studio-alert" role="alert">
      <div>
        <strong>
          {error
            ? "No pudimos cargar todos los datos"
            : "Listado parcial de prompts"}
        </strong>
        <p>
          {error ||
            "Firebase permite leer documentos individuales, pero restringe el listado. Podés abrir otros prompts por su ID."}
        </p>
      </div>
      <button className="studio-button secondary" onClick={reload}>
        <Icon name="refresh" size={15} />
        Reintentar
      </button>
    </div>
  );
}

export function EmptyState({ icon = "prompt", title, children, action }) {
  return (
    <div className="studio-empty">
      <span className="studio-empty-icon">
        <Icon name={icon} size={27} />
      </span>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}

export function Modal({ title, children, onClose, className = "" }) {
  const overlay = useRef(null);
  useEffect(() => {
    const listener = (event) => {
      if (event.key === "Escape" && [...document.querySelectorAll(".studio-modal-overlay")].at(-1) === overlay.current) onClose();
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [onClose]);
  return (
    <div
      ref={overlay}
      className="studio-modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className={`studio-modal ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="studio-modal-heading">
          <h2>{title}</h2>
          <button
            className="studio-icon-button"
            onClick={onClose}
            aria-label="Cerrar ventana"
          >
            ×
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

export function downloadJson(value, filename) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
export const dateLabel = (value) =>
  value
    ? new Date(value).toLocaleDateString("es-AR", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "Sin fecha registrada";

const snapshotDate = value => {
  const raw = value?.seconds != null ? value.seconds * 1000 : value?._seconds != null ? value._seconds * 1000 : value;
  const date = new Date(raw); return Number.isNaN(date.getTime()) ? "Sin fecha registrada" : date.toLocaleString("es-AR", { dateStyle: "medium", timeStyle: "short" });
};

function AgentHistoryDialog({ onClose }) {
  const { apiAction } = useAgentWorkspace();
  const [snapshots, setSnapshots] = useState([]), [loading, setLoading] = useState(true), [error, setError] = useState(""), [selected, setSelected] = useState(null), [opening, setOpening] = useState(null);
  useEffect(() => {
    let cancelled = false;
    apiAction("history").then(data => { if (!cancelled) setSnapshots(data.snapshots || []); }).catch(failure => { if (!cancelled) setError(failure.message); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [apiAction]);
  async function open(snapshot) {
    setOpening(snapshot.id); setError("");
    try { const data = await apiAction("load_snapshot", { snapshotId: snapshot.id }); setSelected(data.snapshot); }
    catch (failure) { setError(failure.message); } finally { setOpening(null); }
  }
  return <Modal title="Historial de versiones" onClose={onClose} className="agent-history-modal">
    <p className="agent-form-intro">Las versiones guardadas conservan los recursos de ese momento.</p>
    {loading && <p role="status">Cargando versiones…</p>}{error && <p className="agent-error" role="alert">{error}</p>}
    {!loading && !snapshots.length && !error && <div className="agent-history-empty"><History size={27} /><p>Las versiones aparecerán acá al guardar una nueva versión o implementar el agente.</p></div>}
    <div className="agent-history-list">{snapshots.map(snapshot => <div className="agent-history-row" key={snapshot.id}>
      <span className="agent-history-icon"><GitBranch size={17} /></span><div><strong>Versión {snapshot.version ?? snapshot.draftVersion ?? "—"}</strong><p>{snapshotDate(snapshot.publishedAt || snapshot.createdAt)}{snapshot.kind ? ` · ${snapshot.kind === "production" || snapshot.kind === "implement" ? "Implementada" : "Guardada"}` : ""}</p></div>
      <button type="button" className="studio-button secondary" disabled={opening !== null} onClick={() => open(snapshot)}>{opening === snapshot.id ? "Abriendo…" : "Ver recursos"}</button></div>)}</div>
    {selected && <section className="agent-history-detail"><h3>Recursos de la versión {selected.version ?? "guardada"}</h3><p>Consulta de solo lectura.</p>
      {[["Flujos", selected.workspace?.flows], ["Prompts", selected.workspace?.prompts], ["APIs", selected.workspace?.genericApis]].map(([label, items]) => <div key={label}><strong>{label} · {items?.length || 0}</strong><ul>{(items || []).map(item => <li key={item.id}>{item.name || item.nombre || item.id}</li>)}</ul></div>)}</section>}
  </Modal>;
}

function AgentVersionDialog({ action, onClose }) {
  const { agentId, agent, apiAction, notify } = useAgentWorkspace();
  const [revision] = useState(agent.draftRevision), [pending, setPending] = useState(false), [error, setError] = useState("");
  const implementing = action === "implement";
  async function submit() {
    setPending(true); setError("");
    try { await apiAction(action, { expectedRevision: revision }); notify(implementing ? "La versión guardada quedó operativa." : "Nueva versión de desarrollo creada."); onClose(); }
    catch (failure) { setError(failure.message); } finally { setPending(false); }
  }
  return <Modal title={implementing ? "Implementar versión" : "Nueva versión de desarrollo"} onClose={() => !pending && onClose()}>
    <p className="agent-form-intro">{implementing ? `Se implementará la versión ${agent.draftVersion} de ${agent.name} con sus recursos guardados.` : `La próxima versión de desarrollo de ${agent.name} partirá de los recursos guardados.`}</p>
    <div className="agent-version-summary">{[["Flujos", agent.workspace.flows.length], ["Prompts", agent.workspace.prompts.length], ["APIs", agent.workspace.genericApis.length]].map(([label, count]) => <div key={label}><strong>{count}</strong><span>{label}</span></div>)}</div>
    {implementing && <p className="agent-form-note">{agent.whatsapp?.phoneNumberId ? `Se asignará el canal ${agent.whatsapp.displayPhoneNumber || agent.whatsapp.phoneNumberId}. Su conexión con Meta se verifica por separado.` : <>Configurá un número de WhatsApp antes de implementar. <Link to={agentPath(agentId, "whatsapp")} onClick={onClose}>Ir a WhatsApp</Link></>}</p>}
    {error && <p role="alert" className="agent-error">{error}</p>}<div className="agent-dialog-actions"><button type="button" className="studio-button secondary" disabled={pending} onClick={onClose}>Cancelar</button>
      <button type="button" className="studio-button" disabled={pending || implementing && !agent.whatsapp?.phoneNumberId} onClick={submit}>{pending ? "Guardando…" : implementing ? "Implementar versión" : "Crear nueva versión"}</button></div>
  </Modal>;
}

function Shell() {
  const context = useAgentWorkspace(), { prompts } = useStudio();
  const location = useLocation(), navigate = useNavigate();
  const { editorProps: { onRequestAccess }, access } = useHttpBackend();
  const [menu, setMenu] = useState(false), [dialog, setDialog] = useState(null);
  useEffect(() => { setMenu(false); setDialog(null); }, [context?.agentId]);
  if (!context) return <Outlet />;
  const { agentId, agent, loading, error, saveError, saving, hasUnsavedChanges, backendReady, backendAccess, reload, toast, dismissToast } = context;
  const section = location.pathname.split("/")[3] || "flujos";
  const title = ({ flujos: "Flujos", prompts: "Prompts", apis: "APIs", conversaciones: "Conversaciones", whatsapp: "WhatsApp", probar: "Probar agente" })[section] || "Flujos";
  const disabled = !agent || loading || saving || Boolean(error || saveError) || hasUnsavedChanges;
  const nav = [{ section: "flujos", label: "Flujos", icon: "flow" }, { section: "prompts", label: "Prompts", icon: "prompt", count: prompts.filter(item => !item._studio?.deleted).length },
    { section: "apis", label: "APIs", icon: "settings" }, { section: "conversaciones", label: "Conversaciones", icon: "chat" }, { section: "whatsapp", label: "WhatsApp", icon: "chat" }];
  return <div className="studio-app agent-workspace-app">
    <aside className={`studio-sidebar ${menu ? "is-open" : ""}`}><Link to="/agentes" className="studio-brand"><span className="studio-brand-symbol">v<span>·</span></span><span>viproomer<small>AGENT STUDIO</small></span></Link>
      <Link to="/agentes" className="studio-workspace agent-workspace-switch"><span className="studio-workspace-mark">{(agent?.name || "A").slice(0, 1).toLocaleUpperCase("es")}</span><div>{agent?.name || "Cargando agente…"}<small>Cambiar de agente</small></div><span className="studio-workspace-chevron">⌄</span></Link>
      <p className="studio-nav-label">ESTE AGENTE</p><nav aria-label="Navegación del agente">{nav.map(item => <NavLink key={item.section} to={agentPath(agentId, item.section)} onClick={() => setMenu(false)} className={({ isActive }) => `studio-nav-link ${isActive ? "active" : ""}`}><Icon name={item.icon} /><span>{item.label}</span>{item.count != null && <small>{loading ? "—" : item.count}</small>}</NavLink>)}</nav>
      <p className="studio-nav-label">PROYECTO</p><NavLink to="/desarrollo" className="studio-nav-link"><GitBranch size={18} /><span>Desarrollo</span></NavLink>
      <div className="studio-sidebar-bottom"><span className="studio-avatar">DEV</span><div>Espacio del agente<small>Recursos y versiones propios</small></div></div>
    </aside>
    <div className="studio-main"><header className="studio-topbar agent-topbar"><div className="studio-breadcrumb"><button className="studio-menu-button" aria-label="Abrir navegación" onClick={() => setMenu(!menu)}>☰</button><Link to="/agentes">Agentes</Link><span>/</span><span className="agent-breadcrumb-name">{agent?.name || "…"}</span><span>/</span><strong>{title}</strong></div>
      <div className="studio-topbar-actions agent-topbar-actions" aria-label="Acciones del agente">
        <button type="button" className="studio-button secondary" disabled={disabled || !agent?.workspace.flows.length} onClick={() => navigate(agentPath(agentId, "probar"))}><Play size={15} /> Probar</button>
        <button type="button" className="studio-button secondary" disabled={disabled} onClick={() => setDialog("new_version")}><GitBranch size={15} /> Nueva versión</button>
        <button type="button" className="studio-button" disabled={disabled || !agent?.workspace.flows.length} onClick={() => setDialog("implement")}><Rocket size={15} /> Implementar</button>
      </div></header>
      <div className="agent-workspace-bar"><div className="agent-workspace-versions"><span><i className="agent-draft-dot" />Desarrollo <strong>v{agent?.draftVersion || "—"}</strong></span><span className={agent?.production ? "is-operative" : ""}>Operativa <strong>{agent?.production ? `v${agent.production.version}` : "Sin implementar"}</strong></span>
        <button className="agent-history-trigger" disabled={!agent || loading} type="button" onClick={() => setDialog("history")}><History size={14} /> Historial</button>
        {(saving || hasUnsavedChanges) && <small role="status">{saving ? "Guardando cambios…" : "Guardá los cambios para probar o implementar."}</small>}</div>
        <button type="button" className="studio-button secondary" disabled={disabled} onClick={() => navigate(`${agentPath(agentId)}?crear=1`)}><Plus size={16} /> Nuevo flujo</button></div>
      <main className="studio-content">{!backendReady || loading ? <div className="agents-state" role="status">Cargando el espacio del agente…</div> : !backendAccess ? <section className="studio-panel agents-access"><h2>Ingresá con tu cuenta de operador</h2><p>El espacio de cada agente requiere una sesión habilitada.</p><button className="studio-button" onClick={onRequestAccess}>Ingresar</button></section>
        : error ? <div className="agent-error agent-error-panel" role="alert"><p>{error}</p><button className="studio-button secondary" onClick={() => reload().catch(() => {})}>Reintentar</button></div>
          : agent ? <>{saveError && <div className="agent-error agent-error-panel" role="alert"><p>{saveError}</p><button className="studio-button secondary" disabled={saving} onClick={() => reload().catch(() => {})}>Recargar agente</button></div>}<Outlet /></> : null}</main>
      <footer className="studio-main-footer"><span>Viproomer Agent Studio</span><span>{agent?.name || ""}</span></footer>
    </div>
    {toast && <div className="studio-toast" role="status"><Icon name="check" /><span>{toast}</span><button aria-label="Cerrar aviso" onClick={dismissToast}>×</button></div>}
    {access}{dialog === "history" && <AgentHistoryDialog onClose={() => setDialog(null)} />}{["new_version", "implement"].includes(dialog) && agent && <AgentVersionDialog action={dialog} onClose={() => setDialog(null)} />}
  </div>;
}

export default function StudioShell() {
  return (
    <StudioProvider>
      <Shell />
    </StudioProvider>
  );
}

export function DevelopmentShell() {
  const [menu,setMenu]=useState(false);
  return <div className="studio-app development-studio-shell"><aside className={`studio-sidebar ${menu?'is-open':''}`}>
    <Link to="/agentes" className="studio-brand"><span className="studio-brand-symbol">v<span>·</span></span><span>viproomer<small>AGENT STUDIO</small></span></Link>
    <p className="studio-nav-label">PROYECTO</p><nav aria-label="Navegación principal"><NavLink to="/agentes" className="studio-nav-link"><Icon name="chat" /><span>Agentes</span></NavLink><NavLink to="/desarrollo" className="studio-nav-link active" onClick={()=>setMenu(false)}><GitBranch size={18} /><span>Desarrollo</span></NavLink></nav>
    <div className="studio-sidebar-bottom"><span className="studio-avatar">DEV</span><div>Agent Studio<small>Administración del proyecto</small></div></div></aside>
    <div className="studio-main"><header className="studio-topbar"><div className="studio-breadcrumb"><button className="studio-menu-button" aria-label="Abrir navegación" onClick={()=>setMenu(!menu)}>☰</button><Link to="/agentes">Agent Studio</Link><span>/</span><strong>Desarrollo</strong></div></header><main className="studio-content">{firebaseEnvironmentIssue&&<div className="studio-alert" role="alert"><p>{firebaseEnvironmentIssue}</p></div>}{firebaseEnvironment.mode==='emulator'&&<div className="studio-alert" role="status"><p>Entorno de prueba con Firebase emulado. En un preview alojado en Vercel, configurá el proyecto Firebase de desarrollo para ingresar.</p></div>}<Outlet /></main></div>
  </div>;
}
