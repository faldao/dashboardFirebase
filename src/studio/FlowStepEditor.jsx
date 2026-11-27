import { useId, useRef, useState } from "react";
import { ArrowDown, ArrowRight, ArrowUp } from "lucide-react";
import {
  createBinding,
  createCondition,
  FLOW_CONDITION_OPERATORS,
  waitsForGuestMessage,
} from "../../lib/studio/flow-model.mjs";
import { FLOW_USER_MESSAGE_VARIABLE, flowVariableOptions, getFlowHttpApi, HTTP_OUTPUT_TYPES, httpApisForFlow, httpStepOutputs } from "../../lib/studio/flow-http.mjs";
import { hasLegacyHttpOutputs } from "../../lib/studio/flow-http-ownership.mjs";
import { getHttpApiVariableNames } from "../../lib/studio/http-api.mjs";
import { NEW_RESERVATION_OPERATION } from '../../lib/studio/new-reservation-logic.mjs';

const operatorLabels = {
  equals: "Es igual a",
  not_equals: "Es distinto de",
  contains: "Contiene",
  exists: "Tiene valor",
  not_exists: "Está vacía",
  greater_than: "Es mayor que",
  less_than: "Es menor que",
};

const stepColors = [
  { label: "Predeterminado", value: "" },
  { label: "Verde", value: "#2e8058" },
  { label: "Azul", value: "#2563eb" },
  { label: "Violeta", value: "#7c3aed" },
  { label: "Magenta", value: "#b42377" },
  { label: "Naranja", value: "#b45309" },
  { label: "Rojo", value: "#c02634" },
];

function StepColorField({ value, onChange }) {
  const name = useId();
  const savedColor = typeof value === "string" ? value.toLowerCase() : "";
  const hasCustomColor = /^#[\da-f]{6}$/.test(savedColor) &&
    !stepColors.some((color) => color.value === savedColor);
  const colors = hasCustomColor
    ? [...stepColors, { label: "Color guardado", value: savedColor }]
    : stepColors;
  const selected = colors.some((color) => color.value === savedColor) ? savedColor : "";

  return (
    <fieldset className="flow-color-field">
      <legend>Color del paso y sus flechas</legend>
      <div className="flow-color-options">
        {colors.map((color) => (
          <label className="flow-color-choice" key={color.value}>
            <input
              type="radio"
              name={name}
              value={color.value}
              checked={selected === color.value}
              onChange={() => onChange(color.value)}
            />
            <span
              className="flow-color-swatch"
              aria-hidden="true"
              data-default={color.value ? undefined : ""}
              style={color.value ? { "--step-color": color.value } : undefined}
            />
            <span>{color.label}</span>
          </label>
        ))}
        <label className="flow-color-custom">
          <input type="color" value={selected || "#315f4e"} onChange={(event) => onChange(event.target.value)} />
          <span>Personalizado</span>
        </label>
      </div>
    </fieldset>
  );
}

function DestinationSelect({ flow, flows, label, value, onChange }) {
  const otherFlows = flows.filter((item) => item.id !== flow.id);
  const available = [
    ...flow.steps.map((item) => item.id),
    ...otherFlows.map((item) => `flow:${item.id}`),
  ];

  return (
    <label className="flow-field">
      <span>{label}</span>
      <select value={value ?? ""} onChange={(event) => onChange(event.target.value)}>
        <option value="">Finalizar</option>
        {value && !available.includes(value) && (
          <option value={value}>Destino no disponible</option>
        )}
        <optgroup label="Pasos de este flujo">
          {flow.steps.map((item, index) => (
            <option key={item.id} value={item.id}>
              {index + 1}. {item.name || "Paso sin nombre"}
            </option>
          ))}
        </optgroup>
        {otherFlows.length > 0 && (
          <optgroup label="Inicio de otro flujo">
            {otherFlows.map((item) => {
              const start = item.steps.find((candidate) => candidate.id === item.startStepId);
              return (
                <option key={item.id} value={`flow:${item.id}`}>
                  {item.name || "Flujo sin nombre"}{start?.name ? ` → ${start.name}` : ""}
                </option>
              );
            })}
          </optgroup>
        )}
      </select>
    </label>
  );
}

function BindingFields({ kind, type, bindings, onChange, templateListId }) {
  const isInput = kind === "inputs";
  const capturesReply = type === "whatsapp" && !isInput;
  const heading = isInput ? "Datos de entrada" : capturesReply ? "Variables adicionales de la respuesta" : "Variables de salida";
  const nameLabel = isInput ? "Parámetro de la API" : "Variable";
  const valueLabel = isInput ? "Valor o variable" : "Ruta en la respuesta JSON";
  const addLabel = isInput ? "Agregar parámetro" : "Agregar variable";
  const visibleBindings = capturesReply ? bindings.filter((binding) => binding.name?.trim() !== FLOW_USER_MESSAGE_VARIABLE) : bindings;

  function update(id, field, value) {
    onChange(bindings.map((binding) => (
      binding.id === id ? { ...binding, [field]: value } : binding
    )));
  }

  function add() {
    const binding = createBinding();
    onChange([...bindings, capturesReply ? { ...binding, value: "reply" } : binding]);
  }

  return (
    <section className="flow-section">
      <div className="flow-section-heading">
        <h3>{heading}</h3>
        <button className="studio-button secondary flow-small-button" type="button" onClick={add}>
          {addLabel}
        </button>
      </div>
      <p className="flow-hint">
        {capturesReply && "El mensaje ya está disponible en {{user_message}}. Podés guardar una copia en otras variables para conservar respuestas específicas."}
        {isInput && "Asigná un valor fijo o usá una variable con el formato {{nombre}}."}
        {!isInput && !capturesReply && "Indicá qué campo de la respuesta guardar en cada variable."}
      </p>
      <div className="flow-rows">
        {visibleBindings.map((binding, index) => (
          <div className="flow-binding-row" key={binding.id}>
            <label className="flow-field">
              <span>{nameLabel}</span>
              <input
                value={binding.name}
                placeholder={isInput ? "fechaIngreso" : capturesReply ? "respuesta_huesped" : "reserva_id"}
                onChange={(event) => update(binding.id, "name", event.target.value)}
              />
            </label>
            {capturesReply ? (
              <span className="flow-binding-source">Mensaje entrante de WhatsApp</span>
            ) : (
              <label className="flow-field">
                <span>{valueLabel}</span>
                <input
                  value={String(binding.value ?? "")}
                  list={isInput ? templateListId : undefined}
                  placeholder={isInput ? "{{fecha_ingreso}}" : "data.reserva.id"}
                  onChange={(event) => update(binding.id, "value", event.target.value)}
                />
              </label>
            )}
            <button
              className="studio-button secondary flow-small-button"
              type="button"
              aria-label={`${isInput ? "Quitar parámetro" : "Quitar variable"} ${index + 1}`}
              onClick={() => onChange(bindings.filter((item) => item.id !== binding.id))}
            >
              Quitar
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function MessageField({ label, value = "", onChange, options, rows, placeholder }) {
  const field = useRef(null);
  const groups = [...new Set(options.map(({ group }) => group))];
  function insert(name) {
    if (!name) return;
    const { selectionStart, selectionEnd } = field.current;
    const token = `{{${name}}}`;
    onChange(value.slice(0, selectionStart) + token + value.slice(selectionEnd));
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(selectionStart + token.length, selectionStart + token.length);
    });
  }
  return <>
    <label className="flow-field">{label}
      <textarea ref={field} value={value} rows={rows} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
    </label>
    {groups.length > 0 && <label className="flow-field flow-message-variable">Insertar variable
      <select value="" onChange={(event) => insert(event.target.value)}>
        <option value="">Elegí una variable</option>
        {groups.map((group) => <optgroup key={group} label={group}>
          {options.filter((item) => item.group === group).map(({ name, type, label }) =>
            <option key={name} value={name}>{name}{type && ` · ${HTTP_OUTPUT_TYPES[type] ?? type}`}{label && ` · ${label}`}</option>)}
        </optgroup>)}
      </select>
    </label>}
  </>;
}

function HttpBindings({ api, step, patch, variableListId, templateListId, onEditOutputs }) {
  const inputNames = getHttpApiVariableNames(api.request);
  const inputBindings = step.httpInputs ?? [];
  const aliases = step.httpOutputAliases ?? {};
  function assignInput(name, value) {
    const previous = inputBindings.find((item) => item.name === name);
    const others = inputBindings.filter((item) => item.name !== name);
    patch({ httpInputs: value === undefined ? others : [...others, { name, value,
      ...(previous && Object.hasOwn(previous, "fallbackValue") ? { fallbackValue: previous.fallbackValue } : {}),
    }] });
  }
  return <>
    {inputNames.length > 0 && <section className="flow-section">
      <h3>Entradas de la API</h3>
      <p className="flow-hint">Asigná un valor o insertá una variable del flujo. Si lo dejás vacío, el paso busca una variable con el mismo nombre.</p>
      {inputNames.map((name) => {
        const binding = inputBindings.find((item) => item.name === name);
        const empty = binding?.value === "";
        if (binding?.objectVariables) return <div className="flow-rows" key={name}>
          <div className="flow-field">
            <span>{name} · Objeto con datos ya obtenidos</span>
            <p className="flow-hint">Se usan primero {binding.objectVariables.sources?.join(", ") || "las variables indicadas"}. Las siguientes fuentes completan únicamente los campos faltantes.</p>
            <details><summary>Campos y variables de origen</summary>
              <ul>{Object.entries(binding.objectVariables.fields || {}).map(([field, variables]) => <li key={field}><code>{field}</code>: {variables.join(", ") || "campo de las fuentes"}</li>)}</ul>
            </details>
            <button className="studio-button secondary flow-small-button" type="button"
              onClick={() => assignInput(name, `{{${binding.objectVariables.sources?.[0] || name}}}`)}>Usar expresión</button>
          </div>
        </div>;
        return <div className="flow-rows" key={name}>
          <label className="flow-field">{name}
            <input list={templateListId} placeholder={`{{${name}}}`} value={binding?.value ?? ""} disabled={empty}
              onChange={(event) => assignInput(name, event.target.value || undefined)} />
          </label>
          <label className="flow-await-reply">
            <input type="checkbox" checked={empty} onChange={(event) => assignInput(name, event.target.checked ? "" : undefined)} />
            Enviar texto vacío
          </label>
        </div>;
      })}
    </section>}
    {!hasLegacyHttpOutputs(step) && <section className="flow-section">
      <h3>Asignar salidas al flujo</h3>
      <button className="studio-button secondary flow-small-button" type="button" onClick={onEditOutputs}>Definir salidas de la API</button>
      {api.outputs?.length > 0 ? <>
        <p className="flow-hint">Asigná cada salida a una variable del flujo. Vacío usa el nombre de la salida.</p>
        {api.outputs.map((mapping) => <div className="flow-api-output-binding" key={mapping.id}>
          <div><strong>{mapping.name}</strong><small>{HTTP_OUTPUT_TYPES[mapping.type] ?? mapping.type}</small></div>
          <label className="flow-field">Variable del flujo
            <input list={variableListId} placeholder={mapping.name} value={Object.hasOwn(aliases, mapping.id) ? aliases[mapping.id] : ""}
              onChange={(event) => {
                const updated = { ...aliases };
                if (event.target.value) updated[mapping.id] = event.target.value;
                else delete updated[mapping.id];
                patch({ httpOutputAliases: updated });
              }} />
          </label>
        </div>)}
      </> : <p className="flow-hint">La API todavía no tiene salidas definidas. Agregalas en Editar API → Variables de salida.</p>}
    </section>}
  </>;
}

function LegacyHttpOutputRepair({ step, patch }) {
  const rows = Array.isArray(step.outputs) ? step.outputs : [];
  function changeRow(index, changes) {
    patch({ outputs: rows.map((output, position) => position === index ? { ...output, ...changes } : output) });
  }
  return <details>
    <summary>Corregir mapeos anteriores</summary>
    <div className="flow-rows">
      {rows.map((output, index) => <fieldset className="flow-condition" key={`${output?.id ?? "salida"}:${index}`}>
        <legend>Mapeo guardado {index + 1}</legend>
        <label className="flow-field">Variable guardada<input value={output?.name ?? ""} onChange={(event) => changeRow(index, { name: event.target.value })} /></label>
        <label className="flow-field">Ruta guardada<input value={String(output?.value ?? "")} onChange={(event) => changeRow(index, { value: event.target.value })} /></label>
        <button className="studio-button secondary flow-small-button" type="button"
          onClick={() => patch({ outputs: rows.filter((_, position) => position !== index) })}>Quitar mapeo guardado {index + 1}</button>
      </fieldset>)}
      {step.responseVariable?.trim() && <label className="flow-field">Variable guardada para el cuerpo completo
        <input value={step.responseVariable} onChange={(event) => patch({ responseVariable: event.target.value })} />
      </label>}
      {step.statusVariable?.trim() && <label className="flow-field">Variable guardada para el código HTTP
        <input value={step.statusVariable} onChange={(event) => patch({ statusVariable: event.target.value })} />
      </label>}
    </div>
  </details>;
}

function LegacyHttpOutputs({ api, step, onOrganize, patch }) {
  const [error, setError] = useState("");
  const mappings = httpStepOutputs(step, api);

  function organize() {
    setError("");
    try {
      if (onOrganize() === false) setError("No se pudieron guardar los cambios. Revisá el aviso del flujo.");
    } catch (failure) {
      setError(failure.message);
    }
  }

  return <section className="flow-section" aria-label="Mapeos existentes del paso">
    <h3>Mapeos existentes del paso</h3>
    <p className="flow-hint">Los mapeos guardados siguen aplicándose. Podés organizarlos en la definición de API y conservar las variables del flujo.</p>
    <details>
      <summary>Ver mapeos efectivos ({mappings.length})</summary>
      <ul className="flow-api-legacy-outputs">{mappings.map((mapping, index) => <li key={`${mapping.id}:${index}`}>
        <code>{mapping.source === "status" ? "Código HTTP" : `${mapping.source === "header" ? "Header" : "Body"} · ${mapping.path}`}</code>
        <ArrowRight size={14} aria-hidden="true" /><code>{mapping.name}</code>
      </li>)}</ul>
    </details>
    {api && <p className="flow-hint">Si la definición se comparte con otros pasos, se creará una variante exclusiva para este paso.</p>}
    <button className="studio-button secondary" type="button" disabled={!api} onClick={organize}>Organizar mapeos en la API</button>
    {!api && <p className="flow-hint">Elegí la API guardada para organizar los mapeos.</p>}
    {error && <>
      <p className="flow-error-text" role="alert">{error}</p>
      <LegacyHttpOutputRepair step={step} patch={patch} />
    </>}
  </section>;
}

export default function FlowStepEditor({ flow, flows, genericApis = [], step, predecessors, onChange, onSelectPredecessor, onOpenApi, onOrganizeOutputs }) {
  const variableListId = useId();
  const templateListId = useId();
  const apiListId = useId();
  const promptListId = useId();
  const otherFlows = flows.filter((item) => item.id !== flow.id);
  const resourceIds = (kind) => [...new Set([
    ...(flow[kind] ?? []),
    ...otherFlows.flatMap((item) => (item[kind] ?? []).filter((resource) => resource.scope === "generic")),
  ].filter((resource) => kind !== "apis" || !resource.request).map((resource) => resource.id).filter(Boolean))].sort();
  const options = new Map();
  for (const variable of [
    ...flowVariableOptions(flow, genericApis, step.id),
    ...otherFlows.flatMap((item) => flowVariableOptions(item, genericApis)),
  ]) {
    if (!options.has(variable.name)) options.set(variable.name, variable);
  }
  const variables = [...options.values()];
  const apiMode = step.apiMode ?? (step.operation ? "operation" : "http");
  const http = step.type === "api" && apiMode === "http";
  const availableApis = httpApisForFlow(flow, genericApis);
  const selectedApi = http ? getFlowHttpApi(flow, step.operation, genericApis) : null;

  function patch(changes) {
    onChange({ ...step, ...changes });
  }

  function updateCondition(id, changes) {
    patch({ conditions: step.conditions.map((condition) => (
      condition.id === id ? { ...condition, ...changes } : condition
    )) });
  }

  function moveCondition(index, offset) {
    const conditions = [...step.conditions];
    const [condition] = conditions.splice(index, 1);
    conditions.splice(index + offset, 0, condition);
    patch({ conditions });
  }

  return (
    <div className="flow-step-editor">
      <datalist id={variableListId}>
        {variables.map(({ name, group, type }) => <option value={name} label={`${group}${type ? ` · ${HTTP_OUTPUT_TYPES[type] ?? type}` : ""}`} key={name} />)}
      </datalist>
      <datalist id={templateListId}>
        {variables.map(({ name, group, type }) => <option value={`{{${name}}}`} label={`${group}${type ? ` · ${HTTP_OUTPUT_TYPES[type] ?? type}` : ""}`} key={name} />)}
      </datalist>
      <datalist id={apiListId}>
        {resourceIds("apis").map((id) => <option value={id} key={id} />)}
      </datalist>
      <datalist id={promptListId}>
        {resourceIds("prompts").map((id) => <option value={id} key={id} />)}
      </datalist>

      <section className="flow-section">
        <label className="flow-field">
          <span>Nombre del paso</span>
          <input value={step.name} onChange={(event) => patch({ name: event.target.value })} />
        </label>
        {step.type === "api" && <label className="flow-field">
          <span>Descripción del paso (opcional)</span>
          <textarea rows={2} maxLength={500} value={step.description ?? ""} onChange={(event) => patch({ description: event.target.value })} />
        </label>}
        <StepColorField value={step.color} onChange={(color) => patch({ color })} />
        <div className="flow-predecessors">
          <h3>Pasos anteriores</h3>
          {predecessors.length === 0 ? (
            <p className="flow-hint">Este paso no tiene conexiones entrantes.</p>
          ) : (
            <div className="flow-predecessor-list">
              {predecessors.map((item) => (
                <button
                  className="studio-button secondary flow-small-button"
                  type="button"
                  key={`${item.flowId}:${item.id}`}
                  onClick={() => onSelectPredecessor(item.flowId, item.id)}
                >
                  <ArrowRight size={14} aria-hidden="true" />
                  {item.flowId !== flow.id && `${item.flowName || "Flujo sin nombre"} / `}{item.name || "Paso sin nombre"}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {step.type === "whatsapp" && (
        <section className="flow-section">
          <MessageField label="Mensaje de WhatsApp" value={step.message} rows={4} placeholder="¿Cuál es tu fecha de llegada?"
            options={variables} onChange={(message) => patch({ message })} />
          <label className="flow-await-reply">
            <input type="checkbox" checked={waitsForGuestMessage(step)} onChange={(event) => patch({ waitForReply: event.target.checked })} />
            Esperar respuesta del huésped
          </label>
          <p className="flow-hint">Cada respuesta recibida actualiza {"{{user_message}}"}. Para recibir el primer mensaje, activá la espera y dejá el mensaje de salida vacío.</p>
          {step.id === flow.startStepId && waitsForGuestMessage(step) && <>
            <label className="flow-await-reply">
              <input type="checkbox" checked={step.useCurrentMessage === true} onChange={(event) => patch({ useCurrentMessage: event.target.checked })} />
              Usar el mensaje actual al llegar desde otro flujo
            </label>
            <p className="flow-hint">Al entrar desde otro flujo, procesa su último mensaje una sola vez. Al iniciar una conversación, espera el primer mensaje del huésped.</p>
          </>}
        </section>
      )}

      {step.type === "image" && (
        <section className="flow-section">
          <label className="flow-field">
            <span>URL HTTPS de la imagen</span>
            <input
              type="url"
              value={step.imageUrl ?? ""}
              placeholder="https://ejemplo.com/bienvenida.jpg"
              onChange={(event) => patch({ imageUrl: event.target.value })}
            />
          </label>
          <MessageField label="Texto de la imagen (opcional)" value={step.message} rows={3}
            options={variables} onChange={(message) => patch({ message })} />
        </section>
      )}

      {step.type === "api" && (
        <>
          <section className="flow-section">
            <h3>API que ejecuta el paso</h3>
            <label className="flow-field">Tipo de ejecución
              <select value={apiMode} onChange={(event) => patch({ apiMode: event.target.value, operation: event.target.value === 'local' ? NEW_RESERVATION_OPERATION : "", httpInputs: [], httpOutputAliases: {} })}>
                <option value="http">Solicitud HTTP</option>
                <option value="operation">Operación interna por ID</option>
                <option value="local">Lógica de nueva reserva</option>
              </select>
            </label>
            {http ? <>
              <label className="flow-field">API guardada
                <select value={step.operation} onChange={(event) => patch({ apiMode: "http", operation: event.target.value, httpInputs: [], httpOutputAliases: {} })}>
                  <option value="">Elegí una API</option>
                  {step.operation && !selectedApi && <option value={step.operation}>API no disponible</option>}
                  {availableApis.map((api) => <option value={api.id} key={api.id}>{api.name} · {api.scope === "exclusive" ? "De este flujo" : "Genérica"}</option>)}
                </select>
              </label>
              <div className="flow-condition-actions">
                {selectedApi && <button className="studio-button secondary" type="button" onClick={() => onOpenApi(selectedApi.id)}>Editar API</button>}
                <button className="studio-button secondary" type="button" onClick={() => onOpenApi(undefined, true)}>Configurar nueva API</button>
              </div>
            </> : apiMode === 'local' ? <p className="flow-hint">Conserva el borrador, valida las selecciones y decide el siguiente paso. Se ejecuta automáticamente sin llamar a otra API ni modificar los prompts.</p> : <>
            <label className="flow-field">
              <span>ID de la operación de API</span>
              <input
                value={step.operation}
                list={apiListId}
                placeholder="buscar_reservas"
                onChange={(event) => patch({ operation: event.target.value })}
              />
            </label>
            {step.operation?.trim() && <button className="studio-button secondary" type="button" onClick={() => onOpenApi(step.operation.trim(), false, true)}>Ver operación en la biblioteca</button>}
            <label className="flow-field">
              <span>ID del prompt asociado (opcional)</span>
              <input
                value={step.promptId ?? ""}
                list={promptListId}
                onChange={(event) => patch({ promptId: event.target.value })}
              />
            </label>
            </>}
          </section>
          {!http && <BindingFields
            kind="inputs"
            type={step.type}
            bindings={step.inputs}
            onChange={(inputs) => patch({ inputs })}
            templateListId={templateListId}
          />}
          {selectedApi && <div className="flow-hint flow-api-summary"><strong>{selectedApi.request.method}</strong><code>{selectedApi.request.url}</code></div>}
          {selectedApi && <HttpBindings api={selectedApi} step={step} patch={patch} variableListId={variableListId} templateListId={templateListId}
            onEditOutputs={() => onOpenApi(selectedApi.id, false, false, "outputs")} />}
          {http && hasLegacyHttpOutputs(step) && <LegacyHttpOutputs api={selectedApi} step={step} patch={patch} onOrganize={onOrganizeOutputs} />}
        </>
      )}

      {step.type !== "image" && !http && (step.type !== "whatsapp" || waitsForGuestMessage(step)) && (
        <BindingFields
          kind="outputs"
          type={step.type}
          bindings={step.outputs}
          onChange={(outputs) => patch({ outputs })}
        />
      )}

      <section className="flow-section">
        <div className="flow-section-heading">
          <h3>Condiciones y destinos</h3>
          <button
            className="studio-button secondary flow-small-button"
            type="button"
            onClick={() => patch({ conditions: [...step.conditions, createCondition()] })}
          >
            Agregar condición
          </button>
        </div>
        <p className="flow-hint">{http ? "Con una respuesta 2xx se evalúan las condiciones en orden. Un fallo HTTP o de conexión toma la salida de error." : "Las condiciones se evalúan en orden. Se toma el destino de la primera que se cumpla."}</p>
        <div className="flow-rows">
          {step.conditions.map((condition, index) => (
            <fieldset className="flow-condition" key={condition.id}>
              <legend>Condición {index + 1}</legend>
              <div className="flow-condition-fields">
                <label className="flow-field">
                  <span>Variable</span>
                  <input
                    list={variableListId}
                    value={condition.variable}
                    onChange={(event) => updateCondition(condition.id, { variable: event.target.value })}
                  />
                </label>
                <label className="flow-field">
                  <span>Operador</span>
                  <select
                    value={condition.operator}
                    onChange={(event) => updateCondition(condition.id, { operator: event.target.value })}
                  >
                    {FLOW_CONDITION_OPERATORS.map((operator) => (
                      <option key={operator} value={operator}>{operatorLabels[operator]}</option>
                    ))}
                  </select>
                </label>
                {!["exists", "not_exists"].includes(condition.operator) && (
                  <label className="flow-field">
                    <span>Valor de comparación</span>
                    <input
                      list={templateListId}
                      value={String(condition.value ?? "")}
                      onChange={(event) => updateCondition(condition.id, { value: event.target.value })}
                    />
                  </label>
                )}
                <DestinationSelect
                  flow={flow}
                  flows={flows}
                  label="Si se cumple, ir a"
                  value={condition.nextStepId}
                  onChange={(nextStepId) => updateCondition(condition.id, { nextStepId })}
                />
              </div>
              <div className="flow-condition-actions">
                <button className="studio-button secondary flow-small-button" type="button" disabled={index === 0} onClick={() => moveCondition(index, -1)}>
                  <ArrowUp size={14} aria-hidden="true" /> Subir
                </button>
                <button className="studio-button secondary flow-small-button" type="button" disabled={index === step.conditions.length - 1} onClick={() => moveCondition(index, 1)}>
                  <ArrowDown size={14} aria-hidden="true" /> Bajar
                </button>
                <button
                  className="studio-button secondary flow-small-button"
                  type="button"
                  onClick={() => patch({ conditions: step.conditions.filter((item) => item.id !== condition.id) })}
                >
                  Quitar
                </button>
              </div>
            </fieldset>
          ))}
        </div>
        <DestinationSelect
          flow={flow}
          flows={flows}
          label={http ? "Salida de éxito por defecto" : step.conditions.length > 0 ? "Si ninguna se cumple, ir a" : "Siguiente paso"}
          value={step.defaultNextStepId}
          onChange={(defaultNextStepId) => patch({ defaultNextStepId })}
        />
        {http && <DestinationSelect flow={flow} flows={flows} label="Salida de error" value={step.errorNextStepId}
          onChange={(errorNextStepId) => patch({ errorNextStepId })} />}
      </section>
    </div>
  );
}
