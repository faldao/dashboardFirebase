import { useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLink, Plus, Trash2 } from "lucide-react";
import { resourceId } from "../../lib/studio/model.mjs";
import { FLOW_SESSION_VARIABLE, FLOW_USER_MESSAGE_VARIABLE, FLOW_USER_MESSAGE_HISTORY_VARIABLE, FLOW_ASSISTANT_MESSAGE_VARIABLE, FLOW_CONVERSATION_HISTORY_VARIABLE, getFlowHttpApi, httpStepOutputs, isHttpApiStep } from "../../lib/studio/flow-http.mjs";
import { useStudio } from "./StudioShell";
import { agentPath, useAgentWorkspace } from "./AgentWorkspace";
import "./flow-resources.css";

const resourceNames = {
  prompts: { title: "Prompts del flujo", label: "Prompt", stepField: "promptId" },
  apis: { title: "Operaciones registradas", label: "Operación de API", stepField: "operation" },
};

const variableTypes = {
  text: "Texto",
  number: "Número",
  boolean: "Sí/No",
  date: "Fecha",
  json: "JSON",
};

const stepName = (step, index) => `${index + 1}. ${step.name || "Paso sin nombre"}`;

function RemoveButton({ children, onClick }) {
  return (
    <button type="button" className="studio-button secondary flow-resource-remove" aria-label={`Quitar ${children}`} onClick={onClick}>
      <Trash2 size={15} />
    </button>
  );
}

function ResourceLinks({ kind, flow, flows, onChange }) {
  const agent = useAgentWorkspace();
  const { prompts = [], loading, error: loadError } = useStudio() ?? {};
  const { title, label, stepField } = resourceNames[kind];
  const isApi = kind === "apis";
  const resources = flow[kind] ?? [];
  const declared = isApi ? resources.filter((item) => !item.request) : resources;
  const usedBy = new Map();
  flow.steps.forEach((step, index) => {
    if (isApi && isHttpApiStep(step)) return;
    const resource = step[stepField]?.trim();
    if (!resource) return;
    usedBy.set(resource, [...(usedBy.get(resource) ?? []), stepName(step, index)]);
  });
  const external = flows.filter((item) => item.id !== flow.id);
  const activePrompts = prompts.filter((record) => !record._studio?.deleted);
  const promptsById = new Map(activePrompts.map((record) => [record.id, record]));
  const [value, setValue] = useState("");
  const [scope, setScope] = useState("generic");
  const [error, setError] = useState("");
  const suggestionIds = isApi
    ? new Set([
        ...usedBy.keys(),
        ...external.flatMap((item) => (item.apis ?? []).filter((api) => api.scope === "generic" && !api.request).map((api) => api.id)),
      ])
    : new Set(activePrompts.map((record) => record.id));
  const suggestions = [...suggestionIds]
    .filter((id) => !declared.some((item) => item.id === id) && !exclusiveOwner(id))
    .sort((a, b) => a.localeCompare(b));
  const listId = `flow-${kind}-${flow.id}`;
  const rows = [
    ...declared,
    ...[...usedBy.keys()].filter((id) => !declared.some((item) => item.id === id)).map((id) => ({ id })),
  ];

  function exclusiveOwner(id) {
    return external.find((item) => (item[kind] ?? []).some((entry) => entry.id === id && entry.scope === "exclusive" && (!isApi || !entry.request)));
  }

  async function saveLink(id, nextScope) {
    if (isApi && resources.some((item) => item.id === id && item.request)) {
      setError("Ese ID pertenece a una solicitud HTTP de este flujo.");
      return false;
    }
    const owner = exclusiveOwner(id);
    if (owner) {
      setError(`«${id}» es exclusivo del flujo «${owner.name || "Sin nombre"}».`);
      return false;
    }
    const sharedWith = external.find((item) => (item[kind] ?? []).some((entry) => entry.id === id && (!isApi || !entry.request)) ||
      item.steps.some((step) => step[stepField]?.trim() === id && (!isApi || !isHttpApiStep(step))));
    if (nextScope === "exclusive" && sharedWith) {
      setError(`«${id}» ya se usa en «${sharedWith.name || "Sin nombre"}». Dejalo como genérico para compartirlo.`);
      return false;
    }
    const entry = { id, scope: nextScope };
    const next = declared.some((item) => item.id === id)
      ? resources.map((item) => item.id === id ? entry : item)
      : [...resources, entry];
    if ((await onChange({ ...flow, [kind]: next })) === false) return false;
    setError("");
    return true;
  }

  async function submit(event) {
    event.preventDefault();
    try {
      const id = resourceId(value);
      if (await saveLink(id, scope)) setValue("");
    } catch (failure) {
      setError(failure.message);
    }
  }

  return (
    <section className="studio-panel flow-resource-panel" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <p>{isApi ? "Vinculá los identificadores de operación que usás en los pasos de API." : "Vinculá los prompts de la biblioteca que usás en este flujo."}</p>
      </header>
      {!isApi && loading && <p className="flow-resource-note" role="status">Cargando la biblioteca de prompts…</p>}
      {!isApi && loadError && <p className="flow-resource-note">La biblioteca no está disponible. Podés escribir el ID del prompt.</p>}
      <form className="flow-resource-form" onSubmit={submit}>
        <label className="flow-field">
          {label}
          <input list={listId} placeholder={isApi ? "buscar_reservas" : "HANDLER0"} value={value} onChange={(event) => setValue(event.target.value)} required />
        </label>
        <datalist id={listId}>
          {suggestions.map((id) => <option key={id} value={id} label={promptsById.get(id)?.descripcion} />)}
        </datalist>
        <label className="flow-field">
          Alcance
          <select value={scope} onChange={(event) => setScope(event.target.value)}>
            <option value="generic">{isApi ? "Genérica" : "Genérico"}</option>
            <option value="exclusive">Exclusivo del flujo</option>
          </select>
        </label>
        <button className="studio-button" type="submit"><Plus size={16} /> Vincular</button>
      </form>
      {error && <p className="flow-resource-error" role="alert">{error}</p>}
      {rows.length === 0 ? (
        <p className="flow-resource-note">{isApi ? "Todavía no hay operaciones vinculadas." : "Todavía no hay prompts vinculados."}</p>
      ) : (
        <ul className="flow-resource-items">
          {rows.map(({ id, scope: savedScope }) => {
            const steps = usedBy.get(id);
            const description = !isApi && promptsById.get(id)?.descripcion;
            return (
              <li key={id}>
                <div>
                  {!isApi ? <Link className="flow-resource-link" to={agent ? agentPath(agent.agentId, "prompts", id) : `/prompts/${encodeURIComponent(id)}`}>{id}<ExternalLink size={13} /></Link> : <strong>{id}</strong>}
                  {description && <small>{description}</small>}
                  {steps?.length > 0 && <small>Pasos {steps.join(" · ")}</small>}
                </div>
                {!savedScope && <span className="flow-resource-note">Referenciado en un paso</span>}
                <div className="flow-resource-row-actions">
                  {savedScope ? (
                    <>
                      <select aria-label={`Alcance de ${id}`} value={savedScope} onChange={(event) => saveLink(id, event.target.value)}>
                        <option value="generic">{isApi ? "Genérica" : "Genérico"}</option>
                        <option value="exclusive">Exclusivo del flujo</option>
                      </select>
                      <RemoveButton onClick={async () => {
                        if ((await onChange({ ...flow, [kind]: resources.filter((item) => item.id !== id) })) !== false) setError("");
                      }}>{id}</RemoveButton>
                    </>
                  ) : (
                    <button type="button" className="studio-button secondary" onClick={() => saveLink(id, "generic")}>Vincular</button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Variables({ flow, genericApis, onChange }) {
  const definitions = flow.variables ?? [];
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState("session");
  const [stepId, setStepId] = useState("");
  const [type, setType] = useState("text");
  const [error, setError] = useState("");
  const steps = new Map(flow.steps.map((step, index) => [step.id, stepName(step, index)]));
  const outputs = flow.steps.flatMap((step) => {
    const mappings = isHttpApiStep(step) ? httpStepOutputs(step, getFlowHttpApi(flow, step.operation, genericApis)).map(({ source, path, ...output }) => ({
      ...output, value: source === "status" ? "Código HTTP" : source === "header" ? `Header · ${path}` : path === "$" ? "Cuerpo completo de la respuesta" : path,
    })) : step.outputs ?? [];
    return mappings.filter((output) => output.name?.trim() && ![FLOW_SESSION_VARIABLE, FLOW_USER_MESSAGE_VARIABLE, FLOW_USER_MESSAGE_HISTORY_VARIABLE, FLOW_ASSISTANT_MESSAGE_VARIABLE, FLOW_CONVERSATION_HISTORY_VARIABLE].includes(output.name.trim()))
      .map((output) => ({ ...output, stepId: step.id }));
  });

  function edit(variable = {}) {
    setEditing(variable.id ?? null);
    setName(variable.name ?? "");
    setScope(variable.scope ?? "session");
    setStepId(variable.stepId ?? "");
    setType(variable.type ?? "text");
    setError("");
  }

  async function submit(event) {
    event.preventDefault();
    const variable = name.trim();
    const assignedStep = scope === "step" ? stepId : "";
    if ([FLOW_SESSION_VARIABLE, FLOW_USER_MESSAGE_VARIABLE, FLOW_USER_MESSAGE_HISTORY_VARIABLE, FLOW_ASSISTANT_MESSAGE_VARIABLE, FLOW_CONVERSATION_HISTORY_VARIABLE].includes(variable)) {
      setError(`El sistema asigna ${variable} automáticamente durante la conversación.`);
      return;
    }
    if (!/^[\p{L}_][\p{L}\p{N}_]{0,99}$/u.test(variable) || ["__proto__", "constructor", "prototype"].includes(variable)) {
      setError("Usá un nombre con letras, números o guiones bajos que empiece con una letra o un guion bajo.");
      return;
    }
    if (scope === "step" && !steps.has(assignedStep)) {
      setError("Elegí el paso al que pertenece la variable.");
      return;
    }
    if (definitions.some((item) => item.id !== editing && item.name === variable && item.scope === scope && (item.stepId ?? "") === assignedStep)) {
      setError("Ya existe una variable con ese nombre y alcance.");
      return;
    }
    const entry = { id: editing ?? globalThis.crypto.randomUUID(), name: variable, scope, stepId: assignedStep, type };
    const variables = editing ? definitions.map((item) => item.id === editing ? entry : item) : [...definitions, entry];
    if ((await onChange({ ...flow, variables })) !== false) edit();
  }

  return (
    <section className="studio-panel flow-resource-panel" aria-label="Variables del flujo">
      <header>
        <h2>Variables del flujo</h2>
        <p>Definí los datos que usa el flujo y elegí si pertenecen a la sesión o a un paso.</p>
      </header>
      <form className="flow-resource-form flow-resource-form-variables" onSubmit={submit}>
        <label className="flow-field">Nombre<input value={name} placeholder="nombre_contacto" onChange={(event) => setName(event.target.value)} required /></label>
        <label className="flow-field">
          Alcance
          <select value={scope} onChange={(event) => setScope(event.target.value)}>
            <option value="session">Sesión</option><option value="step">Paso</option>
          </select>
        </label>
        {scope === "step" && (
          <label className="flow-field">
            Paso
            <select value={stepId} onChange={(event) => setStepId(event.target.value)} required>
              <option value="">Elegí un paso</option>
              {[...steps].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
        )}
        <label className="flow-field">
          Tipo
          <select value={type} onChange={(event) => setType(event.target.value)}>
            {Object.entries(variableTypes).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
        </label>
        <div className="flow-resource-row-actions">
          {editing && <button className="studio-button secondary" type="button" onClick={() => edit()}>Cancelar</button>}
          <button className="studio-button" type="submit">{editing ? "Guardar cambios" : <><Plus size={16} /> Agregar variable</>}</button>
        </div>
      </form>
      {error && <p className="flow-resource-error" role="alert">{error}</p>}
        <ul className="flow-resource-items">
          <li>
            <div><strong>{FLOW_SESSION_VARIABLE}</strong><small>Identificador generado al iniciar la conversación · Texto</small></div>
            <span className="flow-resource-scope">Sesión · Sistema</span>
          </li>
          <li>
            <div><strong>{FLOW_USER_MESSAGE_VARIABLE}</strong><small>Último mensaje recibido del huésped · Texto</small></div>
            <span className="flow-resource-scope">Sesión · Sistema</span>
          </li>
          <li>
            <div><strong>{FLOW_USER_MESSAGE_HISTORY_VARIABLE}</strong><small>Últimos 20 mensajes del huésped · JSON · Hasta 16 KiB</small></div>
            <span className="flow-resource-scope">Sesión · Sistema</span>
          </li>
          <li>
            <div><strong>{FLOW_ASSISTANT_MESSAGE_VARIABLE}</strong><small>Último mensaje mostrado por el asistente · Texto</small></div>
            <span className="flow-resource-scope">Sesión · Sistema</span>
          </li>
          <li>
            <div><strong>{FLOW_CONVERSATION_HISTORY_VARIABLE}</strong><small>Últimos 20 mensajes visibles del huésped y del asistente, en orden · JSON · Hasta 16 KiB</small></div>
            <span className="flow-resource-scope">Sesión · Sistema</span>
          </li>
          {definitions.filter((item) => ![FLOW_SESSION_VARIABLE, FLOW_USER_MESSAGE_VARIABLE, FLOW_USER_MESSAGE_HISTORY_VARIABLE, FLOW_ASSISTANT_MESSAGE_VARIABLE, FLOW_CONVERSATION_HISTORY_VARIABLE].includes(item.name?.trim())).map((item) => (
            <li key={item.id}>
              <div><strong>{item.name}</strong><small>{variableTypes[item.type] ?? item.type}</small></div>
              <span className="flow-resource-scope">{item.scope === "session" ? "Sesión" : steps.get(item.stepId) || "Paso eliminado"}</span>
              <div className="flow-resource-row-actions">
                <button className="studio-button secondary" type="button" aria-label={`Editar ${item.name}`} onClick={() => edit(item)}>Editar</button>
                <RemoveButton onClick={async () => {
                  if ((await onChange({ ...flow, variables: definitions.filter((variable) => variable.id !== item.id) })) !== false && editing === item.id) edit();
                }}>{item.name}</RemoveButton>
              </div>
            </li>
          ))}
        </ul>
      {outputs.length > 0 && (
        <section className="flow-resource-outputs" aria-label="Salidas de los pasos">
          <h3>Salidas de los pasos</h3>
          <ul className="flow-resource-items">
            {outputs.map((output) => {
              const definition = definitions.find((item) => item.name === output.name.trim() && item.scope === "step" && item.stepId === output.stepId) ??
                definitions.find((item) => item.name === output.name.trim() && item.scope === "session");
              return (
                <li key={`${output.stepId}:${output.id}`}>
                  <div><strong>{output.name}</strong><small>{steps.get(output.stepId)} · {output.value === "reply" ? "Respuesta de WhatsApp" : output.value}</small></div>
                  <span className="flow-resource-scope">{definition?.scope === "step" ? "Paso" : "Sesión"}{output.type && output.type !== "auto" ? ` · ${variableTypes[output.type] ?? output.type}` : ""}</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </section>
  );
}

export default function FlowResources({ tab, flow, flows = [], genericApis = [], onChange }) {
  if (tab === "variables") return <Variables key={flow.id} flow={flow} genericApis={genericApis} onChange={onChange} />;
  if (!Object.hasOwn(resourceNames, tab)) return null;
  return <ResourceLinks key={`${flow.id}:${tab}`} kind={tab} flow={flow} flows={flows} onChange={onChange} />;
}
