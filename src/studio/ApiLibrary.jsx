import { useCallback, useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { ArrowLeft, Copy, Link2, Plug, Plus, Search, Trash2, Unlink2 } from "lucide-react";
import { flowVariableOptions, httpApiUsedBy, isHttpApiStep } from "../../lib/studio/flow-http.mjs";
import { createHttpApiConfig } from "../../lib/studio/http-api.mjs";
import { resourceId } from "../../lib/studio/model.mjs";
import HttpApiEditor from "./HttpApiEditor";
import { useHttpBackend } from "./HttpBackend";
import { Modal } from "./StudioShell";
import { useFlowStorage } from "./flow-storage";
import { useAgentWorkspace } from "./AgentWorkspace";
import "./flows.css";
import "./api-library.css";

const apiName = (api) => api.name || api.id;
const apiKey = (api) => `${api.request ? "http" : "operation"}:${api.scope}:${api.id}`;
const scopeName = (scope) => scope === "exclusive" ? "Exclusiva del flujo" : "Genérica";
const searchValue = (value) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("es");

function apiGroups(flow, genericApis) {
  const groups = { exclusive: [], generic: [...genericApis] };
  if (!flow) return groups;

  const declarations = flow.apis ?? [];
  const operations = new Map(declarations.filter((api) => !api.request &&
    (api.scope !== "generic" || !genericApis.some((candidate) => candidate.id === api.id)))
    .map((api) => [api.id, api]));
  for (const step of flow.steps) {
    const id = step.operation?.trim();
    if (step.type !== "api" || !id || isHttpApiStep(step) || operations.has(id)) continue;
    operations.set(id, { id, scope: "generic" });
  }
  groups.exclusive.push(...declarations.filter((api) => api.scope === "exclusive" && api.request));
  for (const api of operations.values()) {
    groups[api.scope === "generic" ? "generic" : "exclusive"].push(api);
  }
  return groups;
}

function matchingSteps(definition, api) {
  if (api.scope === "generic" && api.request && definition.apis?.some((item) => item.id === api.id && item.scope === "exclusive" && item.request)) return [];
  return (definition.steps ?? []).filter((step) => step.type === "api" && step.operation?.trim() === api.id &&
    isHttpApiStep(step) === Boolean(api.request));
}

function isLinked(definition, api) {
  return definition.apis?.some((item) => item.id === api.id && item.scope === api.scope) || matchingSteps(definition, api).length > 0;
}

function referencesTo(api, flow, flows) {
  const owners = api.scope === "exclusive" || !api.request ? (flow ? [flow] : []) : flows;
  return owners.flatMap((owner) => {
    const editions = [{ definition: owner }, ...(owner.versions ?? []).filter(({ snapshot }) => snapshot)
      .map(({ snapshot, number }) => ({ definition: snapshot, number }))];
    return editions.flatMap(({ definition, number }) => {
      if (!isLinked(definition, api)) return [];
      const steps = matchingSteps(definition, api);
      const location = [owner.name || "Flujo sin nombre", number == null ? "Borrador" : `Versión ${number}`];
      if (steps.length === 0) return api.scope === "exclusive" ? [] : [{ key: `${owner.id}:${number}`, label: [...location, "Vínculo en el catálogo"].join(" · ") }];
      return steps.map((step) => ({ key: `${owner.id}:${number}:${step.id}`, label: [...location, step.name || "Paso sin nombre"].join(" · ") }));
    });
  });
}

function References({ items }) {
  if (items.length === 0) return <p className="flow-hint">Sin referencias en flujos.</p>;
  return <ul className="api-references">{items.map(({ key, label }) => <li key={key}>{label}</li>)}</ul>;
}

function DefinitionEditor({ api, allowScope, variables, editorRef, onDirtyChange, onSave, headerActions, initialPage }) {
  const initialMetadata = () => ({ id: api?.id ?? "", name: api?.name ?? "", description: api?.description ?? "", scope: api?.scope ?? (allowScope ? "exclusive" : "generic") });
  const [metadata, setMetadata] = useState(initialMetadata);
  const [baseline, setBaseline] = useState(initialMetadata);
  const [requestDirty, setRequestDirty] = useState(false);
  const { editorProps, access } = useHttpBackend();
  const metadataDirty = Object.keys(baseline).some((key) => metadata[key] !== baseline[key]);
  const pending = !api?.saved || metadataDirty;

  useEffect(() => {
    onDirtyChange(pending || requestDirty);
  }, [onDirtyChange, pending, requestDirty]);

  function definition(request, outputs) {
    if (!metadata.name.trim()) throw new Error("Poné un nombre a la API.");
    const settings = Object.fromEntries(Object.keys(createHttpApiConfig()).map((key) => [key, request[key]]));
    return { id: resourceId(metadata.id), name: metadata.name.trim(), description: metadata.description.trim(), scope: metadata.scope, request: settings, outputs };
  }

  async function save(request, outputs) {
    const saved = definition(request, outputs);
    if (!(await onSave(saved))) return false;
    const { id, name, description, scope } = saved;
    setMetadata({ id, name, description, scope });
    setBaseline({ id, name, description, scope });
    return true;
  }

  const update = (key) => (event) => setMetadata((prior) => ({ ...prior, [key]: event.target.value }));
  const metadataFields = (
    <div className="api-definition-fields">
      <label className="flow-field">Nombre de la API<input value={metadata.name} maxLength={150} onChange={update("name")} /></label>
      <label className="flow-field">ID de la API<input value={metadata.id} maxLength={100} readOnly={Boolean(api?.saved)} placeholder="buscar_reservas" onChange={update("id")} /></label>
      <label className="flow-field">Alcance
        <select value={metadata.scope} disabled={Boolean(api?.saved) || !allowScope} onChange={update("scope")}>
          <option value="exclusive">Exclusiva del flujo</option><option value="generic">Genérica</option>
        </select>
      </label>
      <label className="flow-field api-definition-description">Descripción de la API (opcional)<textarea rows={2} maxLength={500} value={metadata.description} onChange={update("description")} /></label>
    </div>
  );

  return (
    <>
      <HttpApiEditor {...editorProps} config={api?.request} outputs={api?.outputs} editorRef={editorRef} variables={variables} initialPage={initialPage}
        title={metadata.name.trim() || "Nueva API"} subtitle={[metadata.id, scopeName(metadata.scope)].filter(Boolean).join(" · ")}
        headerActions={headerActions} metadata={metadataFields} metadataDirty={pending} onDirtyChange={setRequestDirty}
        onSave={save} testRequest={editorProps.testRequest} />
      {access}
    </>
  );
}

function assignApiToStep(flow, stepId, api) {
  if (!flow || !stepId || !flow.steps.some((step) => step.id === stepId && step.type === "api")) return undefined;
  return { ...flow, steps: flow.steps.map((step) => step.id === stepId && step.type === "api" ? { ...step, apiMode: "http", operation: api.id } : step) };
}

function ApiListGroup({ scope, apis, flow, flows, selectionKey, onSelect }) {
  return (
    <section className="api-list-group" aria-label={scope === "exclusive" ? "Exclusivas del flujo" : "Genéricas"}>
      <h3>{scope === "exclusive" ? "Exclusivas del flujo" : "Genéricas"}</h3>
      {apis.length === 0 ? <p className="flow-hint">Sin resultados.</p> : (
        <ul>
          {apis.map((api) => {
            const key = apiKey(api);
            const count = (flow ? [flow] : flows).reduce((total, item) => total + matchingSteps(item, api).length, 0);
            const linked = flow && isLinked(flow, api);
            const status = !api.request ? "Operación interna" : flow && api.scope === "generic" ? linked ? "Vinculada" : "Disponible" : "Guardada";
            return <li key={key}>
              <button type="button" className="api-list-item" aria-pressed={selectionKey === key} onClick={() => onSelect(api)}>
                <span className={api.request ? `api-method api-method-${api.request.method?.toLowerCase()}` : "api-method"}>{api.request?.method ?? "INT"}</span>
                <span className="api-list-detail"><strong>{apiName(api)}</strong><small>{status} · {count} {count === 1 ? "paso" : "pasos"}</small></span>
              </button>
            </li>;
          })}
        </ul>
      )}
    </section>
  );
}

export function ApiLibrary({ flow, flows, genericApis, onSaveApi, onRemoveApi, onChangeFlow, launch, onReturnToStep, registerGuard }) {
  const agent = useAgentWorkspace();
  const groups = apiGroups(flow, genericApis);
  const apis = [...groups.exclusive, ...groups.generic];
  const initialApi = apis.find((api) => Boolean(api.request) !== Boolean(launch?.legacy) && api.id === launch?.apiId) ??
    apis.find((api) => api.id === launch?.apiId) ?? apis[0];
  const [selection, setSelection] = useState(() => launch?.create ? { key: "new", draft: {}, assignStep: launch.stepId } : { key: initialApi && apiKey(initialApi) });
  const [query, setQuery] = useState("");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    const key = `api:${flow?.id || "library"}`;
    agent?.setResourceDirty?.(key, dirty);
    return () => agent?.setResourceDirty?.(key, false);
  }, [agent?.agentId, agent?.setResourceDirty, flow?.id, dirty]);
  const [pendingNav, setPendingNav] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [notice, setNotice] = useState("");
  const [listOpen, setListOpen] = useState(!launch);
  const [operationId, setOperationId] = useState("");
  const editorRef = useRef(null);
  const blocker = useBlocker(dirty);
  const api = apis.find((item) => apiKey(item) === selection.key);
  const filter = (items) => items.filter((item) => searchValue(`${apiName(item)} ${item.id} ${item.request?.method ?? ""}`).includes(searchValue(query.trim())));
  const go = useCallback((action) => {
    if (dirty) setPendingNav({ action });
    else action();
  }, [dirty]);

  useEffect(() => {
    if (!registerGuard) return undefined;
    registerGuard(go);
    return () => registerGuard(null);
  }, [go, registerGuard]);

  useEffect(() => {
    if (blocker.state !== "blocked") return;
    setPendingNav({ action: blocker.proceed, cancel: blocker.reset });
  }, [blocker.proceed, blocker.reset, blocker.state]);

  useEffect(() => {
    if (!dirty) return undefined;
    const protectDraft = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", protectDraft);
    return () => window.removeEventListener("beforeunload", protectDraft);
  }, [dirty]);

  function select(next) {
    if (next.key === selection.key && next.key !== "new") return;
    go(() => {
      setSelection(next);
      setDirty(false);
      setNotice("");
      setListOpen(false);
    });
  }

  function newApi(source, legacyId) {
    const prefix = (legacyId || source?.id || "").slice(0, 85);
    let id = prefix ? `${prefix}-${legacyId ? "http" : "copia"}` : "";
    let sequence = 2;
    const exists = (candidate) => apis.some((item) => item.id === candidate) ||
      flows.some((item) => item.apis?.some((entry) => entry.scope === "exclusive" && entry.id === candidate));
    const base = id;
    while (id && exists(id)) id = `${base}-${sequence++}`;
    select({ key: "new", draft: source ? { ...source, id, name: `${apiName(source)} (copia)`, saved: false } : { id, name: legacyId ? `${legacyId} HTTP` : "" }, nonce: globalThis.crypto.randomUUID() });
  }

  function requestConfirmation({ title, text, references = [], label, action }) {
    return new Promise((resolve, reject) => setConfirm({ title, text, references, label, action, resolve, reject }));
  }

  async function closeConfirmation(accepted) {
    const task = confirm;
    setConfirm(null);
    if (!task) return;
    try {
      task.resolve(accepted ? (await task.action()) !== false : false);
    } catch (failure) {
      task.reject(failure);
    }
  }

  function saveDefinition(next) {
    const previous = selection.draft ? undefined : api;
    const nextFlow = selection.assignStep ? assignApiToStep(flow, selection.assignStep, next) : undefined;
    const save = async () => {
      if (!(await onSaveApi(next, previous, nextFlow))) return false;
      if (selection.draft) setSelection({ key: apiKey(next) });
      setDirty(false);
      return true;
    };
    const references = previous?.scope === "generic" ? referencesTo(previous, flow, flows) : [];
    if (references.length === 0) return save();
    return requestConfirmation({ title: "Actualizar API compartida", text: `Se actualizará «${apiName(previous)}» en estas referencias.`,
      references, label: "Guardar cambios", action: save });
  }

  async function changeLink(item) {
    const existing = flow.apis?.find((entry) => entry.scope === item.scope && entry.id === item.id);
    const steps = matchingSteps(flow, item);
    if (existing && steps.length > 0) return;
    if (!item.request && !existing) {
      const owner = flows.find((candidate) => candidate.id !== flow.id && candidate.apis?.some((entry) =>
        entry.id === item.id && entry.scope === "exclusive" && !entry.request));
      if (owner) {
        setNotice(`La operación es exclusiva de «${owner.name || "Flujo sin nombre"}».`);
        return;
      }
    }
    const nextApis = existing ? flow.apis.filter((entry) => entry !== existing) : [...(flow.apis ?? []), { id: item.id, scope: item.scope }];
    if (await onChangeFlow?.({ ...flow, apis: nextApis })) setNotice(existing ? "API desvinculada del flujo." : "API vinculada al flujo.");
  }

  async function registerOperation(event) {
    event.preventDefault();
    try {
      const id = resourceId(operationId);
      if (flow.apis?.some((item) => item.id === id)) throw new Error("El ID ya está registrado en este flujo.");
      if (genericApis.some((item) => item.id === id)) throw new Error("Ese ID identifica una solicitud HTTP de la biblioteca.");
      const owner = flows.find((item) => item.id !== flow.id && item.apis?.some((entry) => entry.id === id && entry.scope === "exclusive" && !entry.request));
      if (owner) throw new Error(`La operación es exclusiva de «${owner.name || "Flujo sin nombre"}».`);
      const operation = { id, scope: "generic" };
      if (!(await onChangeFlow?.({ ...flow, apis: [...(flow.apis ?? []), operation] }))) return;
      if (!dirty) setSelection({ key: apiKey(operation) });
      setOperationId("");
      setNotice("Operación vinculada al flujo.");
    } catch (error) {
      setNotice(error.message);
    }
  }

  function headerActions(item) {
    const references = referencesTo(item, flow, flows);
    const linked = Boolean(flow && isLinked(flow, item));
    const declared = flow?.apis?.some((entry) => entry.id === item.id && entry.scope === item.scope);
    const usedInFlow = flow && matchingSteps(flow, item).length > 0;
    const canLinkOperation = !item.request && !genericApis.some((api) => api.id === item.id) &&
      !flow?.apis?.some((api) => api.id === item.id && api.request);
    return (
      <div className="api-item-actions">
        {onReturnToStep && launch?.stepId && <button type="button" className="studio-button secondary" onClick={() => go(() => onReturnToStep(launch.stepId))}><ArrowLeft size={15} aria-hidden="true" /> Volver al paso</button>}
        {item.request && <button type="button" className="studio-button secondary" disabled={dirty} title={dirty ? "Guardá los cambios para duplicar la API." : undefined}
          onClick={() => newApi(item)}><Copy size={15} aria-hidden="true" /> Duplicar</button>}
        {flow && onChangeFlow && ((item.request && item.scope === "generic") || canLinkOperation) && <button type="button" className="studio-button secondary" disabled={Boolean(declared && usedInFlow)}
          title={declared && usedInFlow ? "Quitá primero los pasos que usan esta API." : undefined}
          onClick={() => changeLink(item)}>
          {declared ? <Unlink2 size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
          {declared ? "Desvincular" : linked ? "Vincular al catálogo" : "Vincular al flujo"}
        </button>}
        {item.request && <button type="button" className="studio-button secondary" disabled={references.length > 0}
          title={references.length > 0 ? "Revisá las referencias en flujos antes de eliminar esta API." : undefined}
          onClick={() => void requestConfirmation({ title: "Eliminar API", text: `Se eliminará «${apiName(item)}».`,
            references, label: "Eliminar", action: async () => {
              if (!(await onRemoveApi(item))) return false;
              setSelection({ key: undefined });
              setDirty(false);
              return true;
            } }).catch((error) => setNotice(error.message))}><Trash2 size={15} aria-hidden="true" /> Eliminar</button>}
      </div>
    );
  }

  async function finishNavigation(mode) {
    const navigation = pendingNav;
    setPendingNav(null);
    if (!navigation) return;
    if (mode === "save" && !(await editorRef.current?.save())) {
      navigation.cancel?.();
      return;
    }
    setDirty(false);
    navigation.action();
  }

  const closeNavigation = () => {
    pendingNav?.cancel?.();
    setPendingNav(null);
  };

  return (
    <section className="api-library" aria-label={flow ? "APIs del flujo" : "Biblioteca de APIs"}>
      <aside className="studio-panel api-library-sidebar" aria-label="Listado de APIs">
        <header className="api-list-header">
          <div><h2>APIs <span>{apis.length}</span></h2><button type="button" className="studio-button secondary api-mobile-toggle" aria-expanded={listOpen} onClick={() => setListOpen((open) => !open)}>{listOpen ? "Ocultar listado" : "Ver listado"}</button></div>
          <button type="button" className="studio-button" onClick={() => newApi()}><Plus size={15} aria-hidden="true" /> Nueva API</button>
        </header>
        <div className="api-list-body" data-open={listOpen}>
          <label className="flow-field api-list-search"><Search size={15} aria-hidden="true" /><input type="search" aria-label="Buscar por nombre o ID" placeholder="Buscar por nombre o ID" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          {flow && <ApiListGroup scope="exclusive" apis={filter(groups.exclusive)} flow={flow} flows={flows} selectionKey={selection.key} onSelect={(item) => select({ key: apiKey(item) })} />}
          <ApiListGroup scope="generic" apis={filter(groups.generic)} flow={flow} flows={flows} selectionKey={selection.key} onSelect={(item) => select({ key: apiKey(item) })} />
          {flow && onChangeFlow && <details className="api-operation-register"><summary>Vincular operación interna</summary><form onSubmit={registerOperation}>
            <label className="flow-field">ID de la operación<input value={operationId} onChange={(event) => setOperationId(event.target.value)} required /></label>
            <button type="submit" className="studio-button secondary">Vincular</button>
          </form></details>}
        </div>
      </aside>

      <section className="studio-panel api-library-detail" aria-label="Editor de API">
        {notice && <div className="flow-notice" role="status">{notice}</div>}
        {selection.draft || api?.request ? (
          <DefinitionEditor key={`${selection.key}:${selection.nonce ?? ""}`} api={selection.draft ?? { ...api, saved: true }} allowScope={Boolean(flow)}
            editorRef={editorRef} variables={(flow ? [flow] : flows).flatMap((item) => flowVariableOptions(item, genericApis, launch?.stepId))} onDirtyChange={setDirty} onSave={saveDefinition}
            initialPage={launch?.panel}
            headerActions={api ? headerActions(api) : onReturnToStep && launch?.stepId && <button type="button" className="studio-button secondary" onClick={() => go(() => onReturnToStep(launch.stepId))}>Volver al paso</button>} />
        ) : api ? (
          <div className="api-legacy-detail">
            <h2>{apiName(api)}</h2><p className="flow-hint">Operación interna · {api.id}</p>
            <p>Los pasos pueden seguir usando esta operación por ID. Podés configurar una solicitud HTTP con su propia definición.</p>
            {headerActions(api)}
            <button type="button" className="studio-button" onClick={() => newApi(undefined, api.id)}>Configurar solicitud HTTP</button>
          </div>
        ) : <div className="api-library-empty"><Plug size={25} aria-hidden="true" /><h2>Elegí una API del listado</h2><p className="flow-hint">Desde acá podés crear y probar solicitudes para tus flujos.</p></div>}
        {api && <details className="api-library-references"><summary>Referencias en flujos</summary><References items={referencesTo(api, flow, flows)} /></details>}
      </section>

      {pendingNav && <Modal title="Cambios sin guardar" onClose={closeNavigation}>
        <p>Guardá o descartá los cambios en la API antes de continuar.</p>
        <div className="flow-modal-actions"><button type="button" className="studio-button secondary" onClick={closeNavigation}>Cancelar</button>
          <button type="button" className="studio-button secondary" onClick={() => void finishNavigation("discard")}>Descartar</button>
          <button type="button" className="studio-button" onClick={() => void finishNavigation("save")}>Guardar y continuar</button>
        </div>
      </Modal>}
      {confirm && <Modal title={confirm.title} onClose={() => closeConfirmation(false)}>
        <p>{confirm.text}</p>
        {confirm.references.length > 0 && <References items={confirm.references} />}
        <div className="flow-modal-actions"><button type="button" className="studio-button secondary" onClick={() => closeConfirmation(false)}>Cancelar</button>
          <button type="button" className="studio-button" onClick={() => closeConfirmation(true)}>{confirm.label}</button></div>
      </Modal>}
    </section>
  );
}

export function saveApiDefinition({ api, previous, flow, flows, genericApis, save, nextFlow }) {
  const existing = genericApis.find((item) => item.id === api.id);
  const local = (flow?.apis ?? []).find((item) => item.id === api.id);
  if (api.scope === "generic") {
    if (existing && previous !== existing) throw new Error("Ya hay una API genérica con ese ID.");
    if (flows.some((item) => item.apis?.some((entry) => entry.id === api.id && entry.scope === "exclusive"))) {
      throw new Error("Ese ID ya se usa para una API exclusiva.");
    }
    const nextApis = existing ? genericApis.map((item) => item.id === api.id ? api : item) : [...genericApis, api];
    return save(nextFlow ? flows.map((item) => item.id === nextFlow.id ? nextFlow : item) : flows, nextApis);
  }
  if (!flow || existing || (local && local !== previous)) throw new Error("Ese ID ya está en uso. Elegí otro ID para la API exclusiva.");
  const apis = local ? flow.apis.map((item) => item.id === api.id ? api : item) : [...(flow.apis ?? []), api];
  return save(flows.map((item) => item.id === flow.id ? { ...(nextFlow ?? flow), apis } : item), genericApis);
}

export default function ApisPage() {
  const { agentId, flows, genericApis, loading, failure, save, reload } = useFlowStorage();
  return (
    <div className="flow-page">
      <div className="studio-page-heading"><div><h1>APIs</h1></div></div>
      {failure && <div className="flow-notice flow-notice-error" role="alert">{failure}
        <button type="button" className="studio-button secondary" onClick={reload}>Recargar</button>
      </div>}
      {loading ? <p className="studio-loading">Cargando APIs del agente…</p> : <ApiLibrary key={agentId || "legacy"} flows={flows} genericApis={genericApis} onSaveApi={(api, previous) => saveApiDefinition({ api, previous, flows, genericApis, save })}
        onRemoveApi={(api) => !flows.some((flow) => httpApiUsedBy(flow, api.id, "generic")) &&
          save(flows, genericApis.filter((item) => item.id !== api.id))} />}
    </div>
  );
}
