import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, Bot, Check, Code2, ExternalLink, FileCode2, GitBranch, GitCommitHorizontal, GitCompareArrows, Globe2, LoaderCircle, MessageSquare, Monitor, Play, Plus, RefreshCw, Rocket, Save, Search, Send, Square, Terminal } from "lucide-react";
import { useAgentOperatorSession } from "./AgentWorkspace";
import { useHttpBackend } from "./HttpBackend";
import { developmentClient, developmentAgentActive, developmentTaskBusy, developmentChatBlocked, developmentConfigured, developmentCapability, developmentConfigurationReasons, developmentStatusLabel, developmentPreviewState, developmentDiffFiles, safeDevelopmentUrl, acceptDevelopmentTask, developmentRevisionLabel, developmentCanDeploy } from "./development-client";
import "./studio.css";
import "./development.css";

const CodeEditor = lazy(() => import("./DevelopmentCodeEditor"));
const tabs = [["changes", "Cambios", GitCompareArrows], ["checks", "Pruebas", Terminal], ["code", "Código", Code2], ["versions", "Versiones", GitBranch]];
const shortSha = value => typeof value === "string" && value ? value.slice(0, 8) : "Sin commit";
const dateLabel = value => { const date = new Date(value?.seconds ? value.seconds * 1000 : value || ""); return Number.isNaN(date.getTime()) ? "Sin fecha" : date.toLocaleString("es-AR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };
export function developmentRepositoryLabel(value) {
  const raw = typeof value === "string" ? value : value?.fullName || value?.full_name || value?.name || value?.url || "";
  try { const url = new URL(raw); return `${url.hostname}${url.pathname}`.replace(/\.git$/u, ""); } catch { return raw || "Repositorio no informado"; }
}
function flattenFiles(files, prefix = "") {
  return (Array.isArray(files) ? files : []).flatMap(file => {
    const value = typeof file === "string" ? { path: file } : file;
    const path = value?.path || (value?.name ? `${prefix}${prefix ? "/" : ""}${value.name}` : "");
    if (value?.children) return flattenFiles(value.children, path);
    return path && value?.type !== "directory" ? [{ ...value, path }] : [];
  });
}

export function DevelopmentTaskHeader({ task, busy, pending, configuration, onAction }) {
  const agentActive = developmentTaskBusy(task);
  return <header className="development-task-heading"><div className="development-task-heading-title"><span className="development-eyebrow">TAREA DE DESARROLLO</span><h1>{task.title || "Tarea sin título"}</h1>
    <div className="development-task-meta"><span><Code2 size={13} />{developmentRepositoryLabel(task.repository)}</span><span><GitBranch size={13} />{task.branch || "Rama pendiente"}</span><span title={task.baseSha || ""}>Base <code>{shortSha(task.baseSha)}</code></span><span className={`development-state state-${task.state || "unknown"}`}>{developmentStatusLabel(task.state)}</span></div></div>
    <div className="development-task-actions">{agentActive && <button type="button" className="development-button stop" disabled={pending.some(item => item.action === "cancel")} onClick={() => onAction("cancel")}><Square size={13} />{pending.some(item => item.action === "cancel") ? "Solicitando detención…" : "Detener"}</button>}
      <button type="button" className="development-button" disabled={busy || !developmentCapability(configuration, "preview")} onClick={() => onAction("preview")}><Play size={14} />{task.preview?.url ? "Actualizar preview" : "Iniciar preview"}</button>
      <button type="button" className="development-button" disabled={busy || !developmentCapability(configuration, "checks")} onClick={() => onAction("checks")}><Check size={15} />Verificar</button></div>
  </header>;
}

export function DevelopmentPreviewPane({ preview, refreshKey = 0, busy, enabled, onStart, parentOrigin }) {
  const state = developmentPreviewState(preview, parentOrigin);
  return <section className="development-preview-panel" aria-label="Preview de la tarea"><div className="development-panel-heading"><span><Monitor size={15} />Preview</span><div>{preview?.status && <small>{developmentStatusLabel(preview.status)}</small>}{state.url && state.ready && <a href={state.url} target="_blank" rel="noopener noreferrer" aria-label="Abrir preview en una pestaña nueva"><ExternalLink size={14} /></a>}</div></div>
    {state.embed ? <iframe key={`${state.url}:${preview.revision || preview.updatedAt || ""}:${refreshKey}`} title="Preview de la tarea de desarrollo" src={state.url} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" />
      : <div className="development-preview-empty"><span className="development-preview-icon"><Globe2 size={30} /></span><h3>{state.ready && state.url ? "Abrí el preview en otra pestaña" : preview?.status && !["stopped", "failed", "error"].includes(preview.status) ? "El preview todavía no está listo" : "Mirá los cambios mientras trabajás"}</h3>
        <p>{state.reason || (state.ready && state.url ? "Este entorno no permite mostrar el preview dentro de Studio." : "Iniciá el servidor del sandbox para ver una vista real de esta tarea.")}</p>
        {state.ready && state.url ? <a className="development-button primary" href={state.url} target="_blank" rel="noopener noreferrer">Abrir preview <ArrowUpRight size={15} /></a>
          : <button type="button" className="development-button primary" disabled={busy || !enabled} onClick={onStart}><Play size={14} />{preview?.status === "starting" ? "Actualizando estado…" : "Iniciar preview"}</button>}
      </div>}
  </section>;
}

export function DevelopmentDiffPanel({ diff, loading, error }) {
  const files = developmentDiffFiles(diff);
  if (loading) return <p className="development-panel-state" role="status">Leyendo cambios del sandbox…</p>;
  if (error) return <p className="development-inline-error" role="alert">{error}</p>;
  if (diff == null) return <p className="development-panel-state">Los cambios aparecerán cuando el entorno esté disponible.</p>;
  if (!files.length) return <p className="development-panel-state">No hay cambios registrados en esta revisión.</p>;
  return <div className="development-diffs">{files.map((file, index) => <details className="development-diff-file" key={`${file.path}:${index}`} open={files.length === 1}><summary><span className={`development-file-status ${file.status}`}>{({ added: "A", modified: "M", deleted: "D", renamed: "R" })[file.status] || file.status}</span><strong>{file.path}</strong><span className="development-diff-counts">{file.additions != null && <i>+{file.additions}</i>}{file.deletions != null && <b>−{file.deletions}</b>}</span></summary>
    {file.oldPath && file.oldPath !== file.path && <p className="development-rename">Antes: {file.oldPath}</p>}
    {typeof file.patch === "string" && file.patch ? <pre className="development-diff-code"><code>{file.patch.split("\n").map((line, number) => <span key={number} className={line.startsWith("+") && !line.startsWith("+++") ? "added" : line.startsWith("-") && !line.startsWith("---") ? "deleted" : ""}>{line}{"\n"}</span>)}</code></pre> : <p className="development-panel-state">{file.reason || "El servidor no devolvió un diff de texto para este archivo."}</p>}</details>)}</div>;
}

export function DevelopmentChecksPanel({ checks, verifiedRevision, revision, busy, enabled, onRun }) {
  return <div className="development-checks"><div className="development-secondary-heading"><div><h3>Verificaciones reales</h3><p title={typeof revision === "string" ? revision : undefined}>{verifiedRevision === revision && verifiedRevision != null ? `Revisión ${developmentRevisionLabel(revision)} verificada.` : "Los resultados corresponden a la revisión indicada en cada ejecución."}</p></div><button className="development-button" type="button" disabled={busy || !enabled} onClick={onRun}><Play size={13} />Ejecutar verificaciones</button></div>
    {checks?.length ? checks.map((check, index) => <details className="development-check" key={check.id || `${check.name}:${index}`}><summary><span className={`development-state state-${check.state || "unknown"}`}>{developmentStatusLabel(check.state)}</span><strong>{check.name || check.command || "Verificación"}</strong><span title={typeof check.revision === "string" ? check.revision : undefined}>{check.exitCode != null ? `Salida ${check.exitCode}` : "Sin código de salida"}{check.revision != null ? ` · rev. ${developmentRevisionLabel(check.revision)}` : ""}{check.stale ? " · revisión anterior" : ""}</span></summary>{check.command && <code className="development-check-command">{check.command}</code>}<pre>{check.log || "Todavía no hay un log disponible."}</pre></details>)
      : <p className="development-panel-state">Esta tarea todavía no tiene verificaciones ejecutadas.</p>}
  </div>;
}

export function DevelopmentWorkspaceView({ model: m, actions: a, access }) {
  const chatEnd = useRef(null);
  useEffect(() => { chatEnd.current?.scrollIntoView({ block: "nearest" }); }, [m.task?.messages?.length, m.task?.id]);
  const configReady = developmentConfigured(m.configuration), files = flattenFiles(m.files).filter(file => file.path.toLocaleLowerCase("es").includes(m.fileSearch.toLocaleLowerCase("es")));
  const chatBlocked = developmentChatBlocked(m.task, { pending: m.pending.length > 0, fileDirty: m.fileDirty });
  return <div className="studio-app development-app"><header className="development-global-header"><Link className="development-brand" to="/agentes"><span>v<span>·</span></span><div>viproomer<small>DESARROLLO</small></div></Link><span className="development-global-description">Del pedido al cambio verificado.</span><Link to="/agentes" className="development-back"><ArrowLeft size={14} />Agentes</Link></header>
    <div className="development-shell"><aside className="development-task-sidebar"><div className="development-sidebar-heading"><h2>Tareas <span>{m.tasks.length}</span></h2><button className="development-icon-button" disabled={!m.allowed || m.pending.length > 0} title="Nueva tarea" aria-label="Nueva tarea" onClick={a.newTask}><Plus size={17} /></button></div>
      <button className="development-button primary development-new-task" disabled={!m.allowed || m.pending.length > 0} onClick={a.newTask}><Plus size={15} />Nueva tarea</button>
      <label className="development-search"><Search size={14} /><input value={m.search} onChange={event => a.setSearch(event.target.value)} aria-label="Buscar tareas" placeholder="Buscar una tarea…" /></label>
      <div className="development-task-list" aria-label="Tareas de desarrollo">{m.listLoading ? <p className="development-panel-state" role="status">Cargando tareas…</p> : m.tasks.filter(task => `${task.title} ${developmentRepositoryLabel(task.repository)}`.toLocaleLowerCase("es").includes(m.search.toLocaleLowerCase("es"))).map(task => <button className={`development-task-card ${m.taskId === task.id && !m.creating ? "selected" : ""}`} key={task.id} onClick={() => a.selectTask(task.id)} aria-current={m.taskId === task.id && !m.creating ? "page" : undefined}><div><span className={`development-task-dot state-${task.state || "unknown"}`} /><time>{dateLabel(task.lastActivityAt || task.updatedAt)}</time></div><strong>{task.title || "Tarea sin título"}</strong><small>{developmentStatusLabel(task.state)}</small></button>)}
        {!m.listLoading && !m.tasks.length && m.allowed && <p className="development-list-empty">Las tareas guardadas aparecerán acá.</p>}</div>
      <div className="development-sidebar-footer"><span className={`development-config-dot ${configReady ? "configured" : ""}`} /><div>{m.diagnosticsLoading ? "Comprobando entorno…" : configReady ? "Entorno configurado" : "Sin configurar"}<small>{m.configuration?.model || "Estado informado por el servidor"}</small></div><button className="development-icon-button" title="Actualizar estado" aria-label="Actualizar estado de Desarrollo" disabled={m.listLoading} onClick={a.reload}><RefreshCw size={14} /></button></div>
    </aside>
    <main className="development-main">{m.error && <div className="development-page-alert" role="alert"><div><strong>No se pudo completar la solicitud</strong><p>{m.error}</p></div><button className="development-button" onClick={a.reload}><RefreshCw size={14} />Actualizar estado</button></div>}
      {m.uncertain && <div className="development-page-alert caution" role="status"><p>La operación todavía no está confirmada. Podés consultar su estado o volver a pedir el mismo identificador.</p><button className="development-button" disabled={m.pending.length > 0} onClick={a.retryUncertain}>Reintentar misma operación</button></div>}
      {!m.authReady ? <p className="development-panel-state" role="status">Comprobando tu sesión…</p> : !m.allowed ? <section className="development-access"><Bot size={33} /><h1>Desarrollo, en tu espacio de trabajo.</h1><p>Ingresá con tu cuenta de operador para abrir tareas y trabajar sobre un entorno aislado.</p><button className="development-button primary" onClick={a.login}>Ingresar</button></section> : <>
      {!m.diagnosticsLoading && !configReady && <section className="development-configuration" aria-label="Estado de configuración"><div><span className="development-eyebrow">ENTORNO</span><h2>Desarrollo todavía no está configurado</h2><p>El servidor informa estos requisitos pendientes:</p><ul>{developmentConfigurationReasons(m.configuration).map((reason, index) => <li key={index}>{reason}</li>)}</ul>{!developmentConfigurationReasons(m.configuration).length && <p>{m.configuration ? "No se informaron detalles adicionales. Actualizá el diagnóstico para consultar el estado." : "No pudimos obtener el diagnóstico del servidor."}</p>}</div><button className="development-button" onClick={a.reload}><RefreshCw size={14} />Comprobar</button></section>}
      {m.creating || !m.taskId ? <section className="development-create"><span className="development-create-mark"><Code2 size={28} /></span><span className="development-eyebrow">NUEVA TAREA</span><h1>¿Qué querés construir?</h1><p>Las instrucciones, los archivos y las verificaciones quedan dentro de la misma tarea.</p>
        <form onSubmit={a.createTask}><label>Título<input required maxLength={150} value={m.newTitle} onChange={event => a.setNewTitle(event.target.value)} placeholder="Por ejemplo, mejorar la búsqueda de reservas" /></label><label>Instrucción inicial<textarea required rows={5} value={m.newInstruction} onChange={event => a.setNewInstruction(event.target.value)} placeholder="Describí el resultado que esperás y qué debe conservarse." maxLength={16000} /></label>
          <div className="development-create-repository"><Code2 size={14} /><span>{developmentRepositoryLabel(m.configuration?.repository)}</span><span><GitBranch size={13} />{m.configuration?.baseBranch || m.configuration?.defaultBranch || "Rama definida por el servidor"}</span></div>
          <button type="submit" className="development-button primary" disabled={m.pending.length > 0 || !developmentCapability(m.configuration, "create") || !m.newTitle.trim() || !m.newInstruction.trim()}>{m.pending.some(item => item.action === "create") ? <LoaderCircle className="is-spinning" size={15} /> : <ArrowUpRight size={15} />}Crear tarea</button></form></section>
        : m.taskLoading ? <p className="development-panel-state" role="status">Cargando tarea…</p> : !m.task ? <p className="development-panel-state">No se pudo abrir la tarea. Actualizá el estado para volver a consultarla.</p> : <>
        <DevelopmentTaskHeader task={m.task} busy={m.busy} pending={m.pending} configuration={m.configuration} onAction={a.runAction} />
        {m.task.error?.message && <div className="development-page-alert" role="alert"><div><strong>La tarea necesita atención</strong><p>{m.task.error.message}</p></div></div>}
        {m.task.recoveryWarning && <div className="development-page-alert" role="alert"><p>{m.task.recoveryWarning}</p></div>}
        {m.publishTarget && <section className="development-publish-confirm"><div><span className="development-eyebrow">PUBLICACIÓN EN PRODUCCIÓN</span><h2>Publicar el commit {shortSha(m.publishTarget.sha)}</h2><p>Esta acción publica la versión seleccionada. Escribí PUBLICAR para confirmarla.</p><code>{m.publishTarget.sha}</code></div><form onSubmit={a.confirmPublish}><input aria-label="Confirmación de publicación" value={m.publishText} onChange={event => a.setPublishText(event.target.value)} placeholder="PUBLICAR" autoComplete="off" />{m.publishTarget.revision !== m.task.revision && <p role="alert">La revisión cambió. Volvé a revisar el commit antes de publicar.</p>}<div><button type="button" className="development-button" onClick={a.closePublish}>Cancelar</button><button className="development-button publish" disabled={m.busy || m.publishText !== "PUBLICAR" || m.publishTarget.revision !== m.task.revision || m.publishTarget.sha !== m.task.currentSha}>Confirmar publicación</button></div></form></section>}
        <div className="development-primary-grid"><section className="development-chat-panel" aria-label="Chat de la tarea"><div className="development-panel-heading"><span><MessageSquare size={15} />Conversación</span><small>{m.liveMode === "stream" ? "En vivo" : m.liveMode === "poll" ? "Actualización por consulta" : "Conectando actualizaciones…"}</small></div>
          <div className="development-chat-messages">{(m.task.messages || []).map((message, index) => ["tool", "system"].includes(message.role) ? <details className="development-tool-message" key={message.id || index}><summary><Terminal size={12} />{message.title || (message.role === "tool" ? "Actividad del entorno" : "Información de la tarea")}</summary><pre>{message.text}</pre></details> : <article className={`development-chat-message role-${message.role || "assistant"}`} key={message.id || index}><div><span>{message.role === "user" ? "Vos" : "Agente"}</span>{message.createdAt && <time>{dateLabel(message.createdAt)}</time>}</div><p>{message.text}</p></article>)}
            {!m.task.messages?.length && <div className="development-chat-empty"><Bot size={26} /><p>Enviá una instrucción para empezar a trabajar en esta tarea.</p></div>}{developmentAgentActive(m.task) && <p className="development-agent-working" role="status"><LoaderCircle className="is-spinning" size={13} />{developmentStatusLabel(m.task.agent?.status || m.task.state)}</p>}<div ref={chatEnd} /></div>
          {m.task.pendingInput && <div className="development-pending-input">{typeof m.task.pendingInput === "string" ? m.task.pendingInput : m.task.pendingInput.message || m.task.pendingInput.question || "El agente necesita tu respuesta para continuar."}{m.task.pendingInput.actions?.map((action, index) => { const detail = action.message || action.description || action.question; return typeof detail === "string" && detail ? <p key={action.id || index}>{detail}</p> : null; })}</div>}
          <form className="development-composer" onSubmit={a.sendInstruction}><label className="development-sr-only" htmlFor="development-instruction">Instrucción para el agente</label><textarea id="development-instruction" rows={3} maxLength={16000} value={m.instruction} onChange={event => a.setInstruction(event.target.value)} placeholder={m.task.pendingInput ? "Respondé para continuar…" : "Contale al agente qué querés cambiar…"} disabled={chatBlocked || !developmentCapability(m.configuration, "instruct")} /><div><span>{m.fileDirty ? "Guardá o descartá el archivo antes de continuar." : "El agente trabaja en el sandbox de esta tarea."}</span><button type="submit" className="development-button primary" disabled={chatBlocked || !m.instruction.trim() || !developmentCapability(m.configuration, "instruct")}><Send size={14} />{m.task.pendingInput ? "Continuar" : "Enviar instrucción"}</button></div></form>
        </section>
        <DevelopmentPreviewPane preview={m.task.preview} refreshKey={m.previewRefresh} busy={m.busy} enabled={developmentCapability(m.configuration, "preview")} onStart={() => a.runAction("preview")} />
        </div>
        <section className="development-secondary"><div className="development-secondary-tabs" role="tablist" aria-label="Detalles de la tarea">{tabs.map(([id, label, TabIcon]) => <button key={id} id={`development-tab-${id}`} type="button" role="tab" aria-selected={m.tab === id} aria-controls={`development-panel-${id}`} onClick={() => a.setTab(id)} className={m.tab === id ? "active" : ""}><TabIcon size={14} />{label}{id === "changes" && m.diff != null && <span>{developmentDiffFiles(m.diff).length}</span>}</button>)}<button className="development-refresh-details" type="button" aria-label="Actualizar detalles" onClick={a.refreshResources}><RefreshCw size={13} /></button></div>
          <div id={`development-panel-${m.tab}`} role="tabpanel" aria-labelledby={`development-tab-${m.tab}`} className="development-secondary-content">
            {m.tab === "changes" && <>{m.diffSha && <div className="development-history-diff"><span>Versión Git <code title={m.diffSha}>{shortSha(m.diffSha)}</code></span><button type="button" className="development-button" onClick={a.showCurrentDiff}>Volver a cambios actuales</button></div>}<DevelopmentDiffPanel diff={m.diff} loading={m.resourcesLoading} error={m.resourceError} /></>}
            {m.tab === "checks" && <DevelopmentChecksPanel checks={m.task.checks} verifiedRevision={m.task.verifiedRevision} revision={m.task.revision} busy={m.busy} enabled={developmentCapability(m.configuration, "checks")} onRun={() => a.runAction("checks")} />}
            {m.tab === "code" && <div className="development-code-workspace"><aside className="development-file-explorer"><label className="development-search"><Search size={13} /><input aria-label="Buscar archivos" placeholder="Buscar archivo…" value={m.fileSearch} onChange={event => a.setFileSearch(event.target.value)} /></label>{m.resourceError && <p className="development-inline-error">{m.resourceError}</p>}{m.resourcesLoading && <p className="development-panel-state">Leyendo archivos…</p>}{files.map(file => <button type="button" key={file.path} className={m.file?.path === file.path ? "active" : ""} onClick={() => a.openFile(file.path)} disabled={m.fileLoading || m.fileSaving}><FileCode2 size={13} /><span>{file.path}</span></button>)}{!files.length && !m.resourcesLoading && <p className="development-panel-state">No hay archivos para mostrar.</p>}</aside>
              <div className="development-file-area"><div className="development-file-toolbar"><span>{m.file?.path || "Seleccioná un archivo"}{m.fileDirty && <i>Sin guardar</i>}</span><div>{m.fileDirty && <button className="development-button" type="button" disabled={m.fileSaving} onClick={a.discardFile}>Descartar</button>}<button className="development-button" type="button" disabled={!m.fileDirty || developmentTaskBusy(m.task) || m.pending.length > 0 || m.fileSaving || m.file?.revision == null || !developmentCapability(m.configuration, "file_write")} onClick={a.saveFile}><Save size={13} />{m.fileSaving ? "Guardando…" : "Guardar archivo"}</button></div></div>
                {m.fileError && <p className="development-inline-error" role="alert">{m.fileError}</p>}{developmentAgentActive(m.task) && <p className="development-editor-lock"><Bot size={13} />El editor está bloqueado mientras el agente trabaja.</p>}
                {m.fileLoading ? <p className="development-panel-state" role="status">Leyendo archivo del sandbox…</p> : m.file && typeof m.file.content === "string" ? <Suspense fallback={<p className="development-panel-state" role="status">Abriendo editor de código…</p>}><CodeEditor path={m.file.path} content={m.fileDraft} onChange={a.setFileDraft} disabled={developmentTaskBusy(m.task) || m.pending.length > 0 || m.fileSaving || m.file.revision == null || !developmentCapability(m.configuration, "file_write")} /></Suspense> : <p className="development-panel-state">{m.file?.reason || "Abrí un archivo para editarlo en el mismo sandbox."}</p>}</div></div>}
            {m.tab === "versions" && <div className="development-versions"><div className="development-secondary-heading"><div><h3>Versiones y despliegues</h3><p>Commit actual <code>{shortSha(m.task.currentSha)}</code>{!developmentCanDeploy(m.task) && " · Guardá y verificá esta revisión para desplegar."}</p></div><div className="development-version-actions"><button className="development-button" disabled={m.busy || !developmentCanDeploy(m.task) || !developmentCapability(m.configuration, "deploy_preview")} onClick={() => a.runAction("deploy_preview", { sha: m.task.currentSha })}><Globe2 size={14} />Despliegue preview</button><button className="development-button publish" disabled={m.busy || !developmentCanDeploy(m.task) || !developmentCapability(m.configuration, "publish")} onClick={a.openPublish}><Rocket size={14} />Publicar</button></div></div>
              <form className="development-commit-form" onSubmit={a.commit}><label><span className="development-sr-only">Descripción de la versión Git</span><input value={m.commitMessage} onChange={event => a.setCommitMessage(event.target.value)} placeholder="Describí esta versión Git…" maxLength={240} /></label><button type="submit" className="development-button" disabled={m.busy || !m.commitMessage.trim() || !developmentCapability(m.configuration, "commit")}><GitCommitHorizontal size={14} />Guardar versión Git</button></form>
              {m.resourceError && <p className="development-inline-error">{m.resourceError}</p>}<div className="development-version-list">{(m.versions || m.task.versions || []).map((version, index) => <div className="development-version-row" key={version.sha || version.id || index}><GitCommitHorizontal size={17} /><div><strong>{version.message || "Commit guardado"}</strong><small>{dateLabel(version.createdAt)} · <code>{shortSha(version.sha)}</code></small></div><button className="development-button" type="button" disabled={!version.sha || !developmentCapability(m.configuration, "diff")} onClick={() => a.viewVersionDiff(version.sha)}><GitCompareArrows size={13} />Ver cambios</button></div>)}</div>
              {(m.task.deployments || []).map(deployment => <div className="development-deployment" key={deployment.id}><Globe2 size={16} /><div><strong>{deployment.target === "production" ? "Producción" : "Preview"}</strong><small>{developmentStatusLabel(deployment.state)} · {shortSha(deployment.sha)}</small></div>{["ready", "READY", "succeeded"].includes(deployment.state) && safeDevelopmentUrl(deployment.url) && <a href={safeDevelopmentUrl(deployment.url)} target="_blank" rel="noopener noreferrer">Abrir <ExternalLink size={12} /></a>}</div>)}
              {!m.resourcesLoading && !(m.versions || m.task.versions || []).length && !m.task.deployments?.length && <p className="development-panel-state">Todavía no hay versiones Git o despliegues registrados.</p>}</div>}
          </div>
        </section>
        {m.operation && m.task.activeOperation?.id === m.operation.id && <div className="development-operation-status" role="status"><span>Operación actual</span><strong>{developmentStatusLabel(m.task.state)}</strong></div>}
      </>}
      </>}
    </main></div>{access}
  </div>;
}

export default function DevelopmentPage() {
  const operator = useAgentOperatorSession(), { editorProps: { onRequestAccess }, access } = useHttpBackend();
  const [params, setParams] = useSearchParams(), [taskId, setTaskId] = useState(() => params.get("task") || ""), [creating, setCreating] = useState(false);
  const [tasks, setTasks] = useState([]), [listOwner, setListOwner] = useState(null), [task, setTask] = useState(null), [taskOwner, setTaskOwner] = useState(null), [configuration, setConfiguration] = useState(null);
  const [listLoading, setListLoading] = useState(false), [taskLoading, setTaskLoading] = useState(false), [diagnosticsLoading, setDiagnosticsLoading] = useState(true), [error, setError] = useState("");
  const [pending, setPending] = useState([]), [operation, setOperation] = useState(null), [uncertain, setUncertain] = useState(null), [liveMode, setLiveMode] = useState("connecting");
  const [search, setSearch] = useState(""), [newTitle, setNewTitle] = useState(""), [newInstruction, setNewInstruction] = useState(""), [instruction, setInstruction] = useState(""), [tab, setTab] = useState("changes");
  const [diff, setDiff] = useState(null), [files, setFiles] = useState([]), [versions, setVersions] = useState(null), [resourceError, setResourceError] = useState(""), [resourcesLoading, setResourcesLoading] = useState(false), [resourceTick, setResourceTick] = useState(0);
  const [diffSha, setDiffSha] = useState(null);
  const [file, setFile] = useState(null), [fileDraft, setFileDraft] = useState(""), [fileSearch, setFileSearch] = useState(""), [fileLoading, setFileLoading] = useState(false), [fileSaving, setFileSaving] = useState(false), [fileError, setFileError] = useState("");
  const [fileSaveWait, setFileSaveWait] = useState(null);
  const [commitMessage, setCommitMessage] = useState(""), [publishTarget, setPublishTarget] = useState(null), [publishText, setPublishText] = useState(""), [previewRefresh, setPreviewRefresh] = useState(0), [refresh, setRefresh] = useState(0);
  const scope = `${operator.uid || ""}:${taskId}`, scopeRef = useRef(scope), scopeEpoch = useRef(0), uidRef = useRef(operator.uid), taskRef = useRef(task), pendingRef = useRef([]), cursors = useRef(new Map()), fileSequence = useRef(0);
  if (scopeRef.current !== scope) { scopeRef.current = scope; scopeEpoch.current++; }
  uidRef.current = operator.uid; taskRef.current = task;
  const currentPending = pending.filter(item => item.scope === scope && item.uid === operator.uid && item.epoch === scopeEpoch.current);
  const visibleTask = task?.id === taskId && taskOwner === operator.uid ? task : null;
  const fileDirty = Boolean(file && typeof file.content === "string" && fileDraft !== file.content), busy = Boolean(visibleTask && developmentTaskBusy(visibleTask)) || currentPending.length > 0 || fileDirty;

  const acceptTask = useCallback((next, uid, epoch) => {
    acceptDevelopmentTask(null, next);
    if (uidRef.current !== uid || scopeRef.current !== `${uid}:${next.id}` || scopeEpoch.current !== epoch) return;
    setTask(previous => acceptDevelopmentTask(previous, next)); setTaskOwner(uid);
    setTasks(previous => previous.map(item => item.id === next.id ? { ...item, ...next } : item));
  }, []);
  const loadTask = useCallback(async (id = taskId, uid = operator.uid) => {
    if (!id || !uid) return;
    const epoch = scopeEpoch.current;
    const data = await developmentClient.request("load", { taskId: id }); acceptTask(data.task, uid, epoch); return data.task;
  }, [taskId, operator.uid, acceptTask]);

  useEffect(() => { const requested = params.get("task") || ""; if (requested !== taskId) { setTaskId(requested); setCreating(false); } }, [params]);

  useEffect(() => {
    setTask(null); setTaskOwner(null); setError(""); setOperation(null); setUncertain(null); setInstruction(""); setFile(null); setFileDraft(""); setFileError(""); setFileLoading(false); setFileSaving(false); setFileSaveWait(null); setDiff(null); setDiffSha(null); setFiles([]); setVersions(null); setResourceError(""); setResourcesLoading(false); setPublishTarget(null); fileSequence.current++;
    if (!operator.allowed || !taskId) { setTaskLoading(false); return; }
    const controller = new AbortController(), expected = scope, epoch = scopeEpoch.current; setTaskLoading(true);
    developmentClient.request("load", { taskId }, { signal: controller.signal }).then(data => { if (scopeRef.current === expected) acceptTask(data.task, operator.uid, epoch); })
      .catch(failure => { if (!controller.signal.aborted && scopeRef.current === expected && scopeEpoch.current === epoch) setError(failure.message); }).finally(() => { if (!controller.signal.aborted && scopeRef.current === expected && scopeEpoch.current === epoch) setTaskLoading(false); });
    return () => controller.abort();
  }, [scope, operator.allowed, acceptTask, refresh]);

  useEffect(() => {
    if (!operator.ready || !operator.allowed) { setTasks([]); setConfiguration(null); setDiagnosticsLoading(false); return; }
    const uid = operator.uid, controller = new AbortController(); setListLoading(true); setDiagnosticsLoading(true);
    Promise.allSettled([developmentClient.request("list", {}, { signal: controller.signal }), developmentClient.request("diagnostics", {}, { signal: controller.signal })]).then(results => {
      if (controller.signal.aborted || uidRef.current !== uid) return;
      const [listed, diagnostic] = results;
      if (listed.status === "fulfilled" && Array.isArray(listed.value.tasks)) { setTasks(listed.value.tasks); setListOwner(uid); }
      else setError(listed.status === "rejected" ? listed.reason.message : "No pudimos leer la lista de tareas.");
      if (diagnostic.status === "fulfilled") setConfiguration(diagnostic.value.configuration || diagnostic.value);
      else setError(diagnostic.reason.message);
      setListLoading(false); setDiagnosticsLoading(false);
    });
    return () => controller.abort();
  }, [operator.ready, operator.allowed, operator.uid, refresh]);

  useEffect(() => {
    if (!operator.allowed || !taskId) return;
    const expected = scope, epoch = scopeEpoch.current, controller = new AbortController(); let timer, reloadTimer, stopped = false;
    setLiveMode("connecting");
    const current = () => !stopped && scopeRef.current === expected && scopeEpoch.current === epoch;
    const reload = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(() => { if (current()) loadTask().catch(failure => { if (current()) setError(failure.message); }); }, 150); };
    async function connect() {
      if (!current()) return;
      let fallback = false;
      try {
        const result = await developmentClient.stream(taskId, { after: cursors.current.get(expected) || "", signal: controller.signal, onOpen: () => { if (scopeRef.current === expected && scopeEpoch.current === epoch) setLiveMode("stream"); }, onEvent: event => {
          if (scopeRef.current !== expected || scopeEpoch.current !== epoch) return;
          const cursor = event.id ?? event.data?.cursor; if (cursor != null) cursors.current.set(expected, cursor);
          if (event.data?.task) acceptTask(event.data.task, operator.uid, epoch); else reload();
        } });
        if (current() && result.cursor != null) cursors.current.set(expected, result.cursor);
      } catch (failure) { if (controller.signal.aborted || !current()) return; if ([401, 403].includes(failure.status)) { setError(failure.message); return; } fallback = true; }
      if (!current()) return;
      if (fallback) setLiveMode("poll");
      try { await loadTask(); } catch (failure) { if (current()) setError(failure.message); }
      if (current()) timer = setTimeout(connect, fallback ? 5000 : 1500);
    }
    connect(); return () => { stopped = true; controller.abort(); clearTimeout(timer); clearTimeout(reloadTimer); };
  }, [scope, operator.allowed, operator.uid, taskId, loadTask, acceptTask]);

  useEffect(() => {
    if (!visibleTask || !operator.allowed || developmentTaskBusy(visibleTask) && !(tab === "changes" && diffSha)) return;
    const action = { changes: "diff", code: "files", versions: "versions" }[tab];
    if (!action || !developmentCapability(configuration, action)) return;
    const expected = scope, epoch = scopeEpoch.current, controller = new AbortController(); setResourcesLoading(true); setResourceError("");
    developmentClient.request(action, { taskId, ...(action === "diff" && diffSha ? { sha: diffSha } : {}) }, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted || scopeRef.current !== expected || scopeEpoch.current !== epoch) return;
      if (action === "diff") setDiff(data.diff ?? null); else if (action === "files") setFiles(data.files || []); else setVersions(data.versions || []);
    }).catch(failure => { if (!controller.signal.aborted && scopeRef.current === expected && scopeEpoch.current === epoch) setResourceError(failure.message); }).finally(() => { if (!controller.signal.aborted && scopeRef.current === expected && scopeEpoch.current === epoch) setResourcesLoading(false); });
    return () => controller.abort();
  }, [visibleTask?.id, visibleTask?.revision, visibleTask?.agent?.status, visibleTask?.state, tab, diffSha, resourceTick, configuration, scope, taskId, operator.allowed]);

  useEffect(() => {
    if (!fileSaveWait || fileSaveWait.scope !== scope || fileSaveWait.epoch !== scopeEpoch.current || !visibleTask || developmentTaskBusy(visibleTask)
      || Number.isSafeInteger(visibleTask.cursor) && visibleTask.cursor <= fileSaveWait.afterCursor) return;
    if (visibleTask.error?.message) { setFileError(visibleTask.error.message); setFileSaving(false); setFileSaveWait(null); return; }
    const controller = new AbortController(), expected = fileSaveWait;
    developmentClient.request("file_read", { taskId, path: expected.path }, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted || scopeRef.current !== expected.scope || scopeEpoch.current !== expected.epoch) return;
      if (data.file?.path !== expected.path || typeof data.file.content !== "string") throw new Error("No se pudo verificar el archivo después de guardar.");
      setFile(data.file);
      if (data.file.content === expected.content) setFileDraft(data.file.content);
      else setFileError("El archivo actual no coincide con el contenido enviado. Conservamos tu edición para que puedas revisarla.");
    }).catch(failure => { if (!controller.signal.aborted && scopeRef.current === expected.scope && scopeEpoch.current === expected.epoch) setFileError(failure.message); })
      .finally(() => { if (!controller.signal.aborted && scopeRef.current === expected.scope && scopeEpoch.current === expected.epoch) { setFileSaving(false); setFileSaveWait(null); } });
    return () => controller.abort();
  }, [fileSaveWait, visibleTask?.cursor, visibleTask?.state, visibleTask?.error?.message, scope, taskId]);

  async function perform(action, body = {}, reuse) {
    const uid = operator.uid, expected = scopeRef.current, epoch = scopeEpoch.current, selected = taskRef.current;
    if (pendingRef.current.some(item => item.scope === expected && item.epoch === epoch) && action !== "cancel") throw new Error("Esperá a que termine la solicitud en curso.");
    const input = reuse?.payload || { ...body, ...(action !== "create" ? { taskId, expectedRevision: selected?.revision } : {}), operationId: crypto.randomUUID() };
    const descriptor = { action, operationId: input.operationId, payload: input, uid, scope: expected, epoch };
    pendingRef.current = [...pendingRef.current, descriptor]; setPending(pendingRef.current); setError("");
    try {
      const data = await developmentClient.request(action, input);
      if (uidRef.current !== uid || scopeRef.current !== expected || scopeEpoch.current !== epoch) return undefined;
      if (data.operation) setOperation(data.operation); setUncertain(null);
      if (action === "create") {
        if (!data.task?.id) throw new Error("El servidor no confirmó la creación de la tarea.");
        setTasks(previous => [data.task, ...previous.filter(item => item.id !== data.task.id)]); setListOwner(uid); setCreating(false); setTaskId(data.task.id); setParams({ task: data.task.id }, { replace: true }); setNewTitle(""); setNewInstruction("");
      } else if (data.task) acceptTask(data.task, uid, epoch); else await loadTask();
      if (action === "file_write" && !data.file) { setFileSaving(true); setFileSaveWait({ path: input.path, content: input.content, scope: expected, epoch, afterCursor: selected?.cursor ?? -1 }); }
      if (action === "preview") setPreviewRefresh(value => value + 1);
      setResourceTick(value => value + 1); return data;
    } catch (failure) {
      if (uidRef.current === uid && scopeRef.current === expected && scopeEpoch.current === epoch) { setError(failure.message); if (failure.uncertain) setUncertain(descriptor); }
      throw failure;
    } finally { pendingRef.current = pendingRef.current.filter(item => item.operationId !== descriptor.operationId); setPending(pendingRef.current); }
  }
  const runAction = (action, body) => perform(action, body).catch(() => null);
  function changeTask(id, isNew = false) {
    if (fileDirty) { setError("Guardá o descartá los cambios del archivo antes de cambiar de tarea."); return; }
    setCreating(isNew); setTaskId(id || ""); setParams(id ? { task: id } : {}, { replace: true });
  }
  async function openFile(path, force = false) {
    if (fileDirty && !force) { setFileError("Guardá o descartá los cambios antes de abrir otro archivo."); return; }
    const expected = scopeRef.current, sequence = ++fileSequence.current; setFileLoading(true); setFileError("");
    try { const data = await developmentClient.request("file_read", { taskId, path }); if (scopeRef.current !== expected || sequence !== fileSequence.current) return;
      if (!data.file || data.file.path !== path) throw new Error("El servidor no devolvió el archivo solicitado."); setFile(data.file); setFileDraft(typeof data.file.content === "string" ? data.file.content : "");
    } catch (failure) { if (scopeRef.current === expected && sequence === fileSequence.current) setFileError(failure.message); }
    finally { if (scopeRef.current === expected && sequence === fileSequence.current) setFileLoading(false); }
  }
  async function saveFile() {
    if (!file || file.revision == null || developmentTaskBusy(visibleTask)) return;
    const path = file.path, epoch = scopeEpoch.current; let queued = false; setFileSaving(true); setFileError("");
    try { const data = await perform("file_write", { path, content: fileDraft, expectedFileRevision: file.revision }); if (!data || scopeRef.current !== scope || scopeEpoch.current !== epoch) return;
      if (data?.file?.path === path && typeof data.file.content === "string") { setFile(data.file); setFileDraft(data.file.content); } else queued = true;
    } catch (failure) { if (scopeRef.current === scope && scopeEpoch.current === epoch) setFileError(failure.message); } finally { if (!queued && scopeEpoch.current === epoch) setFileSaving(false); }
  }
  const model = { tasks: listOwner === operator.uid ? tasks : [], task: visibleTask, taskId, creating, configuration, listLoading, taskLoading, diagnosticsLoading, error, pending: currentPending, operation, uncertain, liveMode,
    authReady: operator.ready, allowed: operator.allowed, search, newTitle, newInstruction, instruction, tab, diff, diffSha, files, versions, resourceError, resourcesLoading, file, fileDraft, fileDirty, fileSearch, fileLoading, fileSaving, fileError,
    commitMessage, publishTarget, publishText, previewRefresh, busy };
  const actions = { setSearch, setNewTitle, setNewInstruction, setInstruction, setTab, setFileSearch, setFileDraft, setCommitMessage, setPublishText,
    login: onRequestAccess, newTask: () => changeTask("", true), selectTask: id => changeTask(id), reload: () => { if (fileDirty) { setError("Guardá o descartá el archivo antes de volver a cargar la tarea."); return; } setError(""); setRefresh(value => value + 1); }, runAction,
    retryUncertain: () => { if (uncertain?.uid === operator.uid && uncertain.scope === scopeRef.current && uncertain.epoch === scopeEpoch.current) perform(uncertain.action, {}, uncertain).catch(() => {}); },
    createTask: event => { event.preventDefault(); runAction("create", { title: newTitle.trim(), ...(newInstruction.trim() ? { instruction: newInstruction.trim() } : {}) }); },
    sendInstruction: async event => { event.preventDefault(); const actionId=visibleTask?.pendingInput?.actions?.find(action=>['function_call','mcp_approval_request'].includes(action.type))?.id; try { if (await perform("instruct", { instruction: instruction.trim(), ...(actionId?{actionId}:{}) })) setInstruction(""); } catch { /* The actual error is visible above. */ } },
    refreshResources: () => setResourceTick(value => value + 1), openFile, saveFile, discardFile: () => file && openFile(file.path, true),
    viewVersionDiff: sha => { if (!visibleTask?.versions?.some(version => version.sha === sha)) return; setDiff(null); setDiffSha(sha); setTab("changes"); },
    showCurrentDiff: () => { setDiff(null); setDiffSha(null); setTab("changes"); setResourceTick(value => value + 1); },
    commit: async event => { event.preventDefault(); try { if (await perform("commit", { message: commitMessage.trim() })) setCommitMessage(""); } catch { /* Keep the commit description on failure. */ } },
    openPublish: () => { setPublishText(""); setPublishTarget({ sha: visibleTask.currentSha, revision: visibleTask.revision }); }, closePublish: () => setPublishTarget(null),
    confirmPublish: async event => { event.preventDefault(); if (publishText !== "PUBLICAR" || publishTarget?.sha !== visibleTask?.currentSha || publishTarget?.revision !== visibleTask?.revision) return;
      try { if (await perform("publish", { sha: publishTarget.sha, confirm: true })) setPublishTarget(null); } catch { /* Confirmation remains attached to the reviewed commit. */ } },
  };
  return <DevelopmentWorkspaceView model={model} actions={actions} access={access} />;
}
