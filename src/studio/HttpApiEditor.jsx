import { useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { Braces, FlaskConical, Maximize2, Minimize2, Plus, Save, Trash2 } from "lucide-react";
import { validateHttpOutputMappings } from "../../lib/studio/flow-http.mjs";
import {
  createHttpApiConfig,
  formatHttpJsonBody,
  getHttpApiVariableNames,
  HTTP_AUTH_TYPES,
  HTTP_BODY_FORMATS,
  HTTP_METHODS,
  HTTP_TIMEOUT_MAX,
  HTTP_TIMEOUT_MIN,
  validateHttpApiConfig,
} from "../../lib/studio/http-api.mjs";
import "./http-api-editor.css";

const bodyLabels = { none: "Sin cuerpo", json: "JSON", form: "Formulario URL encoded", multipart: "Multipart form data", text: "Texto" };
const authLabels = { none: "Sin autenticación", bearer: "Bearer Token", apiKey: "API Key", basic: "Basic Auth" };
const testTypes = { text: "Texto", number: "Número", boolean: "Booleano", date: "Fecha", json: "JSON" };
const outputTypes = { auto: "Original", text: "Texto", number: "Número", boolean: "Booleano", json: "JSON" };
const outputSources = { body: "Cuerpo", header: "Header", status: "Código HTTP" };
const pages = [["request", "Solicitud"], ["test", "Prueba y respuesta"], ["outputs", "Variables de salida"]];
const requestParts = [["query", "Parámetros"], ["headers", "Headers"], ["body", "Body"], ["auth", "Autenticación"]];
const responseParts = [["body", "Body"], ["headers", "Headers"]];
const fileToken = /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/u;
const FILE_LIMIT = 60 * 1024;

function Tabs({ id, label, items, value, onChange, secondary = false }) {
  function handleKey(event) {
    const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!direction && !["Home", "End"].includes(event.key)) return;
    const index = items.findIndex(([item]) => item === value);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + direction + items.length) % items.length;
    event.preventDefault();
    onChange(items[next][0]);
    event.currentTarget.querySelectorAll("[role=tab]")[next]?.focus();
  }

  return <div className={`http-tabs ${secondary ? "http-tabs-secondary" : ""}`} role="tablist" aria-label={label} onKeyDown={handleKey}>
    {items.map(([key, text]) => <button key={key} type="button" role="tab" id={`${id}-${key}-tab`} aria-controls={`${id}-${key}`}
      aria-selected={key === value} tabIndex={key === value ? 0 : -1} onClick={() => onChange(key)}>{text}</button>)}
  </div>;
}

function TabPanel({ id, name, children }) {
  return <section id={`${id}-${name}`} className="http-tab-panel" role="tabpanel" aria-labelledby={`${id}-${name}-tab`}>{children}</section>;
}

function requestOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return "";
  }
}

function credentialOrigin(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password &&
        parsed.pathname === "/" && !parsed.search && !parsed.hash) return parsed.origin;
  } catch {
    return "";
  }
  return "";
}

function requiresLogin(error) {
  return [401, 403].includes(error?.status);
}

function VariablePicker({ fieldLabel, variables, onInsert, onClose }) {
  const [search, setSearch] = useState("");
  const groups = new Map();
  const query = search.trim().toLocaleLowerCase();
  for (const { name, type, group, label } of variables) {
    if (query && !`${name} ${label || ""} ${group} ${type || ""}`.toLocaleLowerCase().includes(query)) continue;
    const options = groups.get(group) ?? [];
    options.push({ name, type, label });
    groups.set(group, options);
  }

  return <div className="http-picker-panel" aria-label={`Variables para ${fieldLabel}`} onKeyDown={(event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
    }
  }}>
    <label className="flow-field">Buscar variable<input autoFocus type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
    <div className="http-picker-options">
      {[...groups].map(([group, options]) => <div key={group} className="http-picker-group" aria-label={group}>
        <p>{group}</p>
        {options.map(({ name, type, label }) => <button key={name} type="button" onClick={() => onInsert(name)}>
          <span>{label && label !== name ? `${label} · ${name}` : name}</span>{type && <small>{testTypes[type] || type}</small>}
        </button>)}
      </div>)}
      {groups.size === 0 && <p className="flow-hint">{variables.length ? "No se encontraron variables." : "Todavía no hay variables disponibles."}</p>}
    </div>
    <button type="button" className="studio-button secondary flow-small-button" onClick={onClose}>Cerrar</button>
  </div>;
}

function TemplateField({ label, fieldLabel = label, value, onChange, variables, placeholder, multiline = false, json = false, expanded = false }) {
  const inputRef = useRef(null);
  const pickerRef = useRef(null);
  const location = useRef(null);
  const [picking, setPicking] = useState(false);
  const pickerId = useId();
  const text = value ?? "";
  const input = {
    ref: inputRef,
    value: text,
    placeholder,
    "aria-label": fieldLabel,
    onChange: (event) => onChange(event.target.value),
  };

  function openPicker() {
    const field = inputRef.current;
    location.current = [field.selectionStart ?? text.length, field.selectionEnd ?? text.length];
    setPicking(!picking);
  }

  function closePicker() {
    setPicking(false);
    pickerRef.current?.focus();
  }

  function insertVariable(name) {
    const field = inputRef.current;
    const [start, end] = location.current ?? [text.length, text.length];
    const token = `{{${name}}}`;
    onChange(text.slice(0, start) + token + text.slice(end));
    setPicking(false);
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return (
    <div className="http-template-field">
      <label className="flow-field">
        {label}
        {multiline ? <textarea rows={expanded ? 16 : json ? 7 : 4} spellCheck={!json} className={json ? "http-code-field" : undefined} {...input} /> : <input {...input} />}
      </label>
      <button type="button" ref={pickerRef} className="http-variable-button" aria-label={`Insertar variable en ${fieldLabel}`}
        aria-expanded={picking} aria-controls={picking ? pickerId : undefined} onClick={openPicker}>
        <Braces size={14} aria-hidden="true" /> Insertar variable
      </button>
      {picking && <div className="http-variable-picker" id={pickerId}>
        <VariablePicker fieldLabel={fieldLabel} variables={variables} onInsert={insertVariable} onClose={closePicker} />
      </div>}
    </div>
  );
}

function Pairs({ heading, rows, onChange, variables, headerOptions, multipart = false }) {
  const update = (id, changes) => onChange(rows.map((row) => row.id === id ? { ...row, ...changes } : row));
  return (
    <div className="http-form-fields" aria-label={heading}>
      <h4>{heading}</h4>
      {rows.map((row, index) => <div key={row.id} className="http-pair-row" data-disabled={row.enabled === false || undefined}>
        <label className="http-check http-pair-enabled">
          <input type="checkbox" checked={row.enabled !== false} aria-label={`Activar ${heading.toLowerCase()} ${index + 1}`}
            onChange={(event) => update(row.id, { enabled: event.target.checked })} />
          Activo
        </label>
        <TemplateField label="Clave" fieldLabel={`${heading}, clave ${index + 1}`} value={row.key} variables={variables}
          onChange={(key) => update(row.id, { key })} />
        {row.sensitive && headerOptions ? <div className="http-template-field">
          <CredentialSelect value={row.credentialId} options={headerOptions.credentials} onChange={(credentialId) => update(row.id, { credentialId })} />
          <p className="flow-hint">Elegí una API Key guardada para el mismo header.</p>
          {headerOptions.hasLogin ? <button type="button" className="studio-button secondary flow-small-button http-start-credential"
            onClick={() => headerOptions.onCreate(row)}>Nueva credencial</button> : headerOptions.requestAccess}
        </div> : <TemplateField label={multipart && row.kind === "file" ? "Variable del archivo" : "Valor"} fieldLabel={`${heading}, valor ${index + 1}`}
          value={row.value} variables={variables} placeholder={multipart && row.kind === "file" ? "{{archivo}}" : undefined}
          onChange={(value) => update(row.id, { value })} />}
        <button type="button" className="studio-button secondary flow-icon-button http-pair-remove" aria-label={`Quitar ${heading.toLowerCase()} ${index + 1}`}
          onClick={() => onChange(rows.filter((item) => item.id !== row.id))}><Trash2 size={15} aria-hidden="true" /></button>
        {headerOptions && <label className="http-check http-pair-extra">
          <input type="checkbox" checked={Boolean(row.sensitive)} aria-label={`Header sensible ${index + 1}`}
            onChange={(event) => update(row.id, { sensitive: event.target.checked, value: "", credentialId: "" })} />
          Valor sensible · usar credencial del backend
        </label>}
        {multipart && <label className="flow-field http-pair-extra http-body-format">Contenido del campo
          <select value={row.kind ?? "text"} onChange={(event) => update(row.id, { kind: event.target.value })}>
            <option value="text">Texto</option><option value="file">Archivo</option>
          </select>
        </label>}
      </div>)}
      <button type="button" className="studio-button secondary flow-small-button http-add-pair" aria-label={`Agregar campo en ${heading}`}
        onClick={() => onChange([...rows, { id: globalThis.crypto.randomUUID(), key: "", value: "" }])}>
        <Plus size={15} aria-hidden="true" /> Agregar campo
      </button>
    </div>
  );
}

function CredentialSelect({ value, options, onChange, loading }) {
  return <label className="flow-field">Credencial guardada
    <select value={value ?? ""} disabled={loading} onChange={(event) => onChange(event.target.value)}>
      <option value="">{loading ? "Cargando credenciales…" : "Elegí una credencial"}</option>
      {value && !options.some((record) => record.id === value) && <option value={value}>Credencial vinculada</option>}
      {options.map((record) => <option key={record.id} value={record.id}>{record.name} · {record.origin}</option>)}
    </select>
  </label>;
}

function CredentialFields({ type, origin, headerKey, onCreate, onSaved, onCancel, onAccessFailure }) {
  const [draft, setDraft] = useState({ name: "", origin, location: "header", keyName: headerKey ?? "", username: "", secret: "" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const field = (name) => ({ value: draft[name], onChange: (event) => setDraft({ ...draft, [name]: event.target.value }) });
  const secretLabel = { bearer: "Token", apiKey: "Clave de API", basic: "Contraseña" }[type];

  async function submit() {
    const name = draft.name.trim();
    const host = credentialOrigin(draft.origin.trim());
    if (!name || !host || !draft.secret.trim()) {
      setError("Completá el nombre, un origen HTTPS sin ruta y el secreto.");
      return;
    }
    if ((type === "apiKey" && !draft.keyName.trim()) || (type === "basic" && !draft.username.trim())) {
      setError(type === "apiKey" ? "Ingresá la clave del header o del parámetro." : "Ingresá el usuario de Basic Auth.");
      return;
    }

    const data = { name, origin: host, type };
    if (type === "bearer") data.token = draft.secret;
    if (type === "basic") Object.assign(data, { username: draft.username, password: draft.secret });
    if (type === "apiKey") Object.assign(data, { location: draft.location, keyName: draft.keyName.trim(), value: draft.secret });
    setError("");
    setPending(true);
    try {
      const record = await onCreate(data);
      onSaved(record, draft.keyName.trim());
    } catch (failure) {
      if (requiresLogin(failure)) onAccessFailure();
      setError(failure.message || "No se pudo guardar la credencial.");
    } finally {
      setDraft((current) => ({ ...current, secret: "" }));
      setPending(false);
    }
  }

  return (
    <fieldset className="flow-condition http-credential-fields">
      <legend>Nueva credencial · {authLabels[type]}</legend>
      <div className="http-field-grid">
        <label className="flow-field">Nombre de la credencial<input autoComplete="off" maxLength={100} {...field("name")} /></label>
        <label className="flow-field">Origen HTTPS<input placeholder="https://api.ejemplo.com" autoComplete="off" {...field("origin")} /></label>
      </div>
      {type === "apiKey" && (
        <div className="http-field-grid">
          {headerKey === undefined && <label className="flow-field">
            Enviar la clave en
            <select {...field("location")}><option value="header">Header</option><option value="query">Parámetro de consulta</option></select>
          </label>}
          <label className="flow-field">{draft.location === "header" ? "Nombre del header" : "Nombre del parámetro"}<input {...field("keyName")} /></label>
        </div>
      )}
      {type === "basic" && <label className="flow-field">Usuario<input autoComplete="off" {...field("username")} /></label>}
      <label className="flow-field">{secretLabel}<input type="password" autoComplete="new-password" {...field("secret")} /></label>
      {error && <p className="flow-error-text" role="alert">{error}</p>}
      <div className="http-editor-actions">
        <button type="button" className="studio-button secondary" onClick={onCancel} disabled={pending}>Cancelar credencial</button>
        <button type="button" className="studio-button" onClick={submit} disabled={pending}>{pending ? "Guardando credencial…" : "Guardar credencial"}</button>
      </div>
    </fieldset>
  );
}

function formatTestValue({ type, value } = {}) {
  if (value === undefined || (!value && type !== "text")) throw new Error("Ingresá un valor de prueba.");
  if (type === "boolean") return value === "true";
  if (type === "number") {
    if (!value.trim() || !Number.isFinite(Number(value))) throw new Error("Ingresá un número válido.");
    return Number(value);
  }
  if (type === "json") {
    try {
      return JSON.parse(value);
    } catch {
      throw new Error("Ingresá JSON válido.");
    }
  }
  return value;
}

function TestValueField({ name, entry, onChange }) {
  const { type, value } = entry;
  return (
    <div className="http-field-grid">
      <label className="flow-field">
        Tipo de {name}
        <select value={type} onChange={(event) => onChange({ type: event.target.value, value: "" })}>
          {Object.entries(testTypes).map(([id, text]) => <option value={id} key={id}>{text}</option>)}
        </select>
      </label>
      <label className="flow-field">
        Valor de {name}
        {type === "boolean" ? (
          <select value={value} onChange={(event) => onChange({ type, value: event.target.value })}>
            <option value="">Elegí un valor</option><option value="true">true</option><option value="false">false</option>
          </select>
        ) : type === "json" ? (
          <textarea rows={2} className="http-code-field" value={value} onChange={(event) => onChange({ type, value: event.target.value })} />
        ) : (
          <input type={type === "number" || type === "date" ? type : "text"} step={type === "number" ? "any" : undefined}
            value={value} onChange={(event) => onChange({ type, value: event.target.value })} />
        )}
      </label>
    </div>
  );
}

function FileTestValue({ name, entry, onChange, onError }) {
  const generation = useRef(0);
  const [pending, setPending] = useState(false);

  function selectFile(event) {
    const id = ++generation.current;
    const [file] = event.currentTarget.files;
    onChange({ type: "file", value: undefined });
    setPending(false);
    if (!file) return;
    if (file.size > FILE_LIMIT) {
      onError(`El archivo de prueba «${name}» supera los 60 KiB.`);
      event.currentTarget.value = "";
      return;
    }
    setPending(true);
    const reader = new FileReader();
    reader.addEventListener("loadend", () => {
      if (generation.current !== id) return;
      setPending(false);
      if (reader.error || typeof reader.result !== "string") {
        onError(`No se pudo leer el archivo de prueba «${name}».`);
        return;
      }
      onChange({ type: "file", value: { name: file.name, contentType: file.type, base64: reader.result.split(",", 2)[1] } });
    });
    reader.readAsDataURL(file);
  }

  return <label className="flow-field">Archivo para {name}
    <input type="file" onChange={selectFile} />
    <small className="flow-hint">{pending ? "Leyendo archivo…" : entry?.value?.name || "Hasta 60 KiB por archivo de prueba."}</small>
  </label>;
}

function ResponseNode({ label, value, path, onAdd, depth = 0 }) {
  const [expanded, setExpanded] = useState(false);
  const compound = value !== null && typeof value === "object";
  const array = Array.isArray(value);
  const entries = compound && expanded && depth < 20 ? Object.entries(value) : [];
  const preview = compound ? array ? `Array · ${value.length} elementos` : "Objeto" : JSON.stringify(value);
  return <li className="http-response-node">
    <div className="http-response-node-row">
      {compound && depth < 20 ? <button type="button" className="http-node-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "▾ " : "▸ "}{label}</button> : <code>{label}</code>}
      <small>{preview?.length > 220 ? `${preview.slice(0, 220)}…` : preview}</small>
      <button type="button" className="studio-button secondary flow-small-button http-pick-output" aria-label={`Mapear ${path}`} onClick={() => onAdd("body", path)}>
        <Plus size={13} aria-hidden="true" /> Mapear
      </button>
    </div>
    {entries.length > 0 && <ul>
      {entries.slice(0, 100).map(([key, item]) => <ResponseNode key={key} label={key} value={item} depth={depth + 1}
        path={`${path}${array ? `[${key}]` : /^[\p{L}\p{N}_-]+$/u.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`}`} onAdd={onAdd} />)}
      {entries.length > 100 && <li className="flow-hint">Mostrando 100 de {entries.length} campos en el árbol. El JSON muestra el cuerpo completo.</li>}
    </ul>}
  </li>;
}

function ResponseHeaders({ headers, onAdd }) {
  const entries = Object.entries(headers ?? {});
  return entries.length ? <ul className="http-response-headers">
    {entries.map(([key, value]) => <li key={key}>
      <code>{key}</code><span>{Array.isArray(value) ? value.join(" · ") : value}</span>
      <button type="button" className="studio-button secondary flow-small-button" aria-label={`Mapear header ${key}`} onClick={() => onAdd("header", key)}><Plus size={13} aria-hidden="true" /> Mapear</button>
    </li>)}
  </ul> : <p className="flow-hint">Sin headers de respuesta.</p>;
}

function TestResult({ result, onAdd }) {
  const [part, setPart] = useState("body");
  const id = useId();
  if (!result) return null;
  const attrs = [result.status && `HTTP ${result.status}`, Number.isFinite(result.durationMs) && `${result.durationMs} ms`].filter(Boolean);
  const body = typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
  return (
    <div className="http-test-result">
      {result.request && <details className="http-advanced">
        <summary>Solicitud resuelta</summary>
        <pre aria-label="Solicitud resuelta">{JSON.stringify(result.request, null, 2)}</pre>
      </details>}
      <div className="http-row-actions" aria-live="polite">
        <strong>{attrs.length > 0 ? attrs.join(" · ") : "Resultado de la prueba"}</strong>
        {result.status && <button type="button" className="studio-button secondary flow-small-button" onClick={() => onAdd("status", "")}>Mapear código HTTP</button>}
      </div>
      {result.error && <p className="flow-error-text">{result.error}</p>}
      {result.truncated && <p className="flow-hint">Se muestra una parte de la respuesta.</p>}
      <Tabs id={id} label="Partes de la respuesta" items={responseParts} value={part} onChange={setPart} secondary />
      <TabPanel id={id} name={part}>
        {part === "headers" ? <ResponseHeaders headers={result.headers} onAdd={onAdd} /> : <>
          {result.body == null || result.body === "" ? <p className="flow-hint">Sin cuerpo de respuesta.</p> : <>
            {typeof result.body === "object" && <ul className="http-response-tree"><ResponseNode label="Cuerpo" value={result.body} path="$" onAdd={onAdd} /></ul>}
            <details className="http-advanced" open={typeof result.body !== "object" ? true : undefined}>
              <summary>{typeof result.body === "string" ? "Texto de respuesta" : "Cuerpo de respuesta"}</summary>
              <pre aria-label="Cuerpo de respuesta">{body}</pre>
            </details>
          </>}
        </>}
      </TabPanel>
    </div>
  );
}

function OutputMappings({ rows, onChange, add }) {
  const update = (id, changes) => onChange(rows.map((row) => row.id === id ? { ...row, ...changes } : row));
  return <>
    <p className="flow-hint">Definí los datos que entrega esta API. Cada paso puede asignar esas salidas a sus propias variables del flujo.</p>
    <p className="flow-hint">Usá <code>$</code> para el cuerpo completo, <code>reserva.nombre</code> para un campo o <code>reservas[0].id</code> para un elemento.</p>
    <div className="http-output-list">
      {rows.map((row, index) => <fieldset className="http-output-row" key={row.id}>
        <legend>Salida de la API {index + 1}</legend>
        <label className="flow-field">Origen
          <select value={row.source} onChange={(event) => update(row.id, { source: event.target.value, path: "" })}>
            {Object.entries(outputSources).map(([source, caption]) => <option value={source} key={source}>{caption}</option>)}
          </select>
        </label>
        <label className="flow-field">{row.source === "header" ? "Clave del header" : "Ruta"}
          <input value={row.path ?? ""} disabled={row.source === "status"} placeholder={row.source === "header" ? "content-type" : "reserva.nombre"}
            onChange={(event) => update(row.id, { path: event.target.value })} />
        </label>
        <label className="flow-field">Nombre de salida
          <input value={row.name ?? ""} autoComplete="off" placeholder="nombre_titular" onChange={(event) => update(row.id, { name: event.target.value })} />
        </label>
        <label className="flow-field">Tipo
          <select value={row.type ?? "auto"} onChange={(event) => update(row.id, { type: event.target.value })}>
            {Object.entries(outputTypes).map(([type, caption]) => <option value={type} key={type}>{caption}</option>)}
          </select>
        </label>
        <label className="flow-field">Si falta el valor
          <select value={row.missing ?? "clear"} onChange={(event) => update(row.id, { missing: event.target.value })}>
            <option value="clear">Limpiar variable</option><option value="null">Guardar null</option>
          </select>
        </label>
        <button type="button" className="studio-button secondary flow-icon-button" aria-label={`Quitar mapeo ${index + 1}`}
          onClick={() => onChange(rows.filter((item) => item.id !== row.id))}><Trash2 size={15} aria-hidden="true" /></button>
      </fieldset>)}
      {!rows.length && <p className="flow-hint">Todavía no hay salidas definidas.</p>}
    </div>
    <div className="http-row-actions">
      <button type="button" className="studio-button secondary" onClick={() => add("body", "")}><Plus size={15} aria-hidden="true" /> Agregar salida</button>
      <button type="button" className="studio-button secondary" onClick={() => add("body", "$")}>Guardar cuerpo completo</button>
    </div>
  </>;
}

export default function HttpApiEditor({
  config,
  outputs = [],
  variables = [],
  onSave,
  onCancel,
  title,
  subtitle,
  headerActions,
  metadata,
  metadataDirty,
  initialPage = "request",
  onDirtyChange,
  editorRef,
  listCredentials,
  createCredential,
  testRequest,
  backendAccess = true,
  onRequestAccess,
}) {
  const [draft, setDraft] = useState(() => ({ ...createHttpApiConfig(), ...config }));
  const [outputRows, setOutputRows] = useState(outputs);
  const [baseline, setBaseline] = useState(() => JSON.stringify([draft, outputRows]));
  const [page, setPage] = useState(initialPage);
  const [part, setPart] = useState(draft.method === "GET" ? "query" : "body");
  const [credentials, setCredentials] = useState([]);
  const [credentialError, setCredentialError] = useState("");
  const [credentialLoading, setCredentialLoading] = useState(false);
  const [creatingCredential, setCreatingCredential] = useState(null);
  const [accessFailure, setAccessFailure] = useState(false);
  const [errors, setErrors] = useState([]);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [expandedBody, setExpandedBody] = useState(false);
  const [testValues, setTestValues] = useState({});
  const [result, setResult] = useState(null);
  const busy = useRef(false);
  const testGeneration = useRef(0);
  const id = useId();
  const dirty = JSON.stringify([draft, outputRows]) !== baseline;
  const variableTypes = new Map();
  for (const variable of variables) {
    const { name, type, label, group = "Variables del flujo" } = typeof variable === "string" ? { name: variable } : variable;
    if (name && (type || !variableTypes.has(name))) variableTypes.set(name, { name, type, label, group });
  }
  const variableOptions = [...variableTypes.values()].sort((a, b) => a.name.localeCompare(b.name));
  const references = getHttpApiVariableNames(draft);
  const fileVariables = new Set(draft.bodyFormat === "multipart" ? draft.form.flatMap((row) => {
    const match = row.enabled !== false && row.kind === "file" && fileToken.exec(row.value);
    return match ? [match[1].trim()] : [];
  }) : []);
  const authEnabled = draft.authType !== "none";
  const needsCredentials = authEnabled || draft.headers.some((row) => row.sensitive);
  const origin = requestOrigin(draft.url);
  const matchingOrigin = credentials.filter((record) => !origin || record.origin === origin);
  const available = matchingOrigin.filter((record) => record.type === draft.authType);
  const hasLogin = backendAccess && !accessFailure;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (backendAccess) setAccessFailure(false);
  }, [backendAccess]);

  useEffect(() => {
    if (!needsCredentials || !hasLogin || !listCredentials) return undefined;
    let current = true;
    setCredentialLoading(true);
    setCredentialError("");
    listCredentials().then((records) => {
      if (current) setCredentials(records);
    }).catch((failure) => {
      if (!current) return;
      if (requiresLogin(failure)) setAccessFailure(true);
      setCredentialError(failure.message || "No se pudieron cargar las credenciales.");
    }).finally(() => {
      if (current) setCredentialLoading(false);
    });
    return () => { current = false; };
  }, [needsCredentials, hasLogin, listCredentials]);

  function patch(changes) {
    testGeneration.current += 1;
    setDraft((current) => ({ ...current, ...changes }));
    setErrors([]);
    setResult(null);
  }

  function checked({ includeOutputs = false } = {}) {
    const validation = validateHttpApiConfig(draft);
    const saved = credentials.find((record) => record.id === draft.credentialId);
    if (saved && authEnabled && (saved.type !== draft.authType || (origin && saved.origin !== origin))) {
      validation.push("Elegí una credencial para el tipo de autenticación y el origen de esta solicitud.");
    }
    if (includeOutputs) validation.push(...validateHttpOutputMappings(outputRows));
    setErrors(validation);
    return validation.length === 0;
  }

  async function save() {
    if (busy.current || !checked({ includeOutputs: true })) return false;
    busy.current = true;
    setSaving(true);
    try {
      if (await onSave(draft, outputRows) === false) {
        setErrors(["No se pudieron guardar los cambios de la solicitud."]);
        return false;
      }
      setBaseline(JSON.stringify([draft, outputRows]));
      return true;
    } catch (failure) {
      setErrors([failure.message || "No se pudieron guardar los cambios de la solicitud."]);
      return false;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  useImperativeHandle(editorRef, () => ({ save }));

  function testField(name) {
    const defined = variableTypes.get(name)?.type;
    const type = Object.hasOwn(testTypes, defined) ? defined : "text";
    const entry = testValues[name];
    return entry && Object.hasOwn(testTypes, entry.type) ? entry : { type, value: "" };
  }

  function setTestValue(name, entry) {
    testGeneration.current += 1;
    setTestValues((current) => ({ ...current, [name]: entry }));
    setResult(null);
    setErrors([]);
  }

  async function runTest() {
    if (busy.current || !checked()) return;
    const values = Object.create(null);
    for (const name of references) {
      try {
        if (fileVariables.has(name)) {
          const entry = testValues[name];
          if (!entry || entry.type !== "file" || !entry.value) throw new Error("Elegí un archivo de prueba.");
          values[name] = entry.value;
        } else {
          if (!Object.hasOwn(testTypes, testValues[name]?.type)) throw new Error("Ingresá un valor de prueba.");
          values[name] = formatTestValue(testField(name));
        }
      } catch (failure) {
        setErrors([`Variable «${name}». ${failure.message}`]);
        return;
      }
    }
    busy.current = true;
    const generation = ++testGeneration.current;
    setTesting(true);
    setResult(null);
    try {
      const response = await testRequest(draft, values);
      if (generation === testGeneration.current) setResult(response);
    } catch (failure) {
      if (requiresLogin(failure)) setAccessFailure(true);
      if (generation === testGeneration.current) setErrors([failure.message || "No se pudo probar la solicitud."]);
    } finally {
      busy.current = false;
      setTesting(false);
    }
  }

  const requestAccess = onRequestAccess && !hasLogin
    ? <button type="button" className="studio-button secondary" onClick={() => { setAccessFailure(false); onRequestAccess(); }}>Ingresar para usar el backend</button>
    : null;

  const changingHeader = creatingCredential?.rowId ? draft.headers.find((row) => row.id === creatingCredential.rowId) : null;
  const headerCredentials = matchingOrigin.filter((record) => record.type === "apiKey");
  const headerOptions = {
    credentials: headerCredentials,
    hasLogin: Boolean(hasLogin && createCredential),
    requestAccess,
    onCreate: (row) => setCreatingCredential({ type: "apiKey", rowId: row.id }),
  };

  function credentialSaved(record, keyName) {
    setCredentials((current) => [...current.filter((item) => item.id !== record.id), record]);
    if (changingHeader) {
      patch({ headers: draft.headers.map((row) => row.id === changingHeader.id ? { ...row, key: keyName, credentialId: record.id } : row) });
    } else {
      patch({ credentialId: record.id });
    }
    setCreatingCredential(null);
  }

  function addOutput(source, path) {
    setOutputRows((current) => [...current, { id: globalThis.crypto.randomUUID(), source, path, name: "", type: source === "status" ? "number" : "auto", missing: "clear" }]);
    setErrors([]);
    setPage("outputs");
  }

  function updateBodyFormat() {
    try {
      patch({ body: formatHttpJsonBody(draft.body) });
    } catch (error) {
      setErrors([error.message]);
    }
  }

  return (
    <div className="http-api-editor">
      <header className="http-editor-header">
        <div className="http-editor-heading">
          <div className="http-editor-title">
            <h2>{title || "Solicitud HTTP"}</h2>
            {subtitle && <p className="flow-hint">{subtitle}</p>}
          </div>
          <div className="http-editor-actions">
            {onCancel && <button type="button" className="studio-button secondary" disabled={saving || testing} onClick={onCancel}>Cancelar</button>}
            {headerActions}
            <button type="button" className="studio-button secondary" disabled={saving || testing} onClick={() => setPage("test")}>
              <FlaskConical size={15} aria-hidden="true" /> Probar
            </button>
            <button type="button" className="studio-button" disabled={saving || testing} onClick={save}>
              <Save size={15} aria-hidden="true" /> {saving ? "Guardando…" : "Guardar"}
            </button>
          </div>
        </div>
        <p className="flow-hint http-editor-state" aria-live="polite">{dirty || metadataDirty ? "Cambios sin guardar" : "Sin cambios pendientes"}</p>
        <Tabs id={id} label="Configuración de API" items={pages} value={page} onChange={setPage} />
      </header>

      {errors.length > 0 && <div className="flow-notice flow-notice-error" role="alert"><ul>{errors.map((error, index) => <li key={index}>{error}</li>)}</ul></div>}

      <TabPanel id={id} name={page}>
        <fieldset className="http-editor-fields" disabled={testing || saving}>
          {page === "request" && <>
            {metadata}
            <div className="http-request-address">
              <label className="flow-field">Método HTTP
                <select value={draft.method} onChange={(event) => patch({ method: event.target.value, bodyFormat: event.target.value === "GET" ? "none" : draft.bodyFormat })}>
                  {HTTP_METHODS.map((method) => <option value={method} key={method}>{method}</option>)}
                </select>
              </label>
              <TemplateField label="URL del endpoint" value={draft.url} onChange={(url) => patch({ url })} variables={variableOptions} placeholder="https://api.ejemplo.com/reservas o /ruta-interna" />
            </div>
            {draft.url.trim().startsWith("/") && <p className="flow-hint">Ruta interna. El backend usa su origen HTTPS configurado.</p>}
            <Tabs id={`${id}-request-part`} label="Partes de la solicitud" items={requestParts} value={part} onChange={setPart} secondary />
            <TabPanel id={`${id}-request-part`} name={part}>
              {part === "query" && <Pairs heading="Parámetros de consulta" rows={draft.query} onChange={(query) => patch({ query })} variables={variableOptions} />}
              {part === "headers" && <>
                <Pairs heading="Headers" rows={draft.headers} onChange={(headers) => patch({ headers })} variables={variableOptions} headerOptions={headerOptions} />
                {credentialError && needsCredentials && <p className="flow-error-text" role="alert">{credentialError}</p>}
                {changingHeader && hasLogin && createCredential && <CredentialFields key={changingHeader.id} type="apiKey" origin={origin} headerKey={changingHeader.key} onCreate={createCredential}
                  onCancel={() => setCreatingCredential(null)} onAccessFailure={() => setAccessFailure(true)} onSaved={credentialSaved} />}
              </>}
              {part === "body" && (draft.method === "GET" ? <p className="flow-hint">GET envía parámetros en la URL.</p> : <>
                <label className="flow-field http-body-format">Formato del cuerpo
                  <select value={draft.bodyFormat} onChange={(event) => patch({ bodyFormat: event.target.value })}>
                    {HTTP_BODY_FORMATS.map((format) => <option value={format} key={format}>{bodyLabels[format]}</option>)}
                  </select>
                </label>
                {["form", "multipart"].includes(draft.bodyFormat) && <Pairs heading="Campos del formulario" rows={draft.form} onChange={(form) => patch({ form })}
                  variables={variableOptions} multipart={draft.bodyFormat === "multipart"} />}
                {(draft.bodyFormat === "json" || draft.bodyFormat === "text") && <>
                  <TemplateField label={draft.bodyFormat === "json" ? "Cuerpo JSON" : "Cuerpo de texto"} value={draft.body} onChange={(body) => patch({ body })}
                    variables={variableOptions} multiline json={draft.bodyFormat === "json"} expanded={expandedBody} />
                  <div className="http-row-actions">
                    {draft.bodyFormat === "json" && <button type="button" className="studio-button secondary flow-small-button" onClick={updateBodyFormat}>Formatear JSON</button>}
                    <button type="button" className="studio-button secondary flow-small-button" onClick={() => setExpandedBody(!expandedBody)} aria-expanded={expandedBody}>
                      {expandedBody ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}{expandedBody ? "Reducir editor" : "Ampliar editor"}
                    </button>
                  </div>
                </>}
                {draft.bodyFormat === "json" && <p className="flow-hint">Para conservar el tipo JSON, insertá la variable como valor sin comillas.</p>}
              </>)}
              {part === "auth" && <>
                <label className="flow-field http-body-format">Tipo de autenticación
                  <select value={draft.authType} onChange={(event) => { patch({ authType: event.target.value, credentialId: "" }); setCreatingCredential(null); }}>
                    {HTTP_AUTH_TYPES.map((type) => <option value={type} key={type}>{authLabels[type]}</option>)}
                  </select>
                </label>
                {authEnabled && <>
                  <CredentialSelect value={draft.credentialId} loading={credentialLoading && hasLogin} options={available} onChange={(credentialId) => patch({ credentialId })} />
                  {credentialError && <p className="flow-error-text" role="alert">{credentialError}</p>}
                  {hasLogin && !createCredential && <p className="flow-hint">El servicio de credenciales no está disponible.</p>}
                  {!hasLogin && (requestAccess ?? <p className="flow-hint">Ingresá con una cuenta autorizada para usar las credenciales.</p>)}
                  {hasLogin && createCredential && <>
                    <button type="button" className="studio-button secondary http-start-credential" onClick={() => setCreatingCredential({ type: draft.authType })}>
                      <Plus size={15} aria-hidden="true" /> Nueva credencial
                    </button>
                    {creatingCredential && !creatingCredential.rowId && <CredentialFields key={draft.authType} type={draft.authType} origin={origin} onCreate={createCredential}
                      onCancel={() => setCreatingCredential(null)} onAccessFailure={() => setAccessFailure(true)} onSaved={credentialSaved} />}
                  </>}
                </>}
              </>}
            </TabPanel>
            <details className="http-advanced">
              <summary>Opciones avanzadas</summary>
              <div className="http-field-grid">
                <label className="flow-field">Tiempo máximo de espera (ms)
                  <input type="number" step={1} min={HTTP_TIMEOUT_MIN} max={HTTP_TIMEOUT_MAX} value={draft.timeoutMs}
                    onChange={(event) => patch({ timeoutMs: event.target.value === "" ? "" : Number(event.target.value) })} />
                </label>
                <p className="flow-hint">El backend hace un intento por cada visita al paso.</p>
              </div>
            </details>
          </>}

          {page === "test" && <>
            <h3>Valores para la prueba</h3>
            {references.map((name) => fileVariables.has(name)
              ? <FileTestValue key={name} name={name} entry={testValues[name]} onChange={(entry) => setTestValue(name, entry)} onError={(message) => setErrors([message])} />
              : <TestValueField key={name} name={name} entry={testField(name)} onChange={(entry) => setTestValue(name, entry)} />)}
            {!references.length && <p className="flow-hint">Esta solicitud usa valores fijos.</p>}
            <p className="flow-hint">La prueba envía una solicitud real desde el backend.{draft.method !== "GET" && ` ${draft.method} puede modificar datos del servicio de destino.`}</p>
            <div className="http-row-actions">
              {hasLogin && testRequest
                ? <button type="button" className="studio-button http-start-credential" onClick={runTest} disabled={testing}>
                  <FlaskConical size={15} aria-hidden="true" /> {testing ? "Ejecutando solicitud…" : "Probar solicitud"}
                </button>
                : requestAccess ?? <p className="flow-hint">El servicio de pruebas no está disponible para esta sesión.</p>}
            </div>
            <TestResult result={result} onAdd={addOutput} />
          </>}

          {page === "outputs" && <OutputMappings rows={outputRows} add={addOutput} onChange={(rows) => { setOutputRows(rows); setErrors([]); }} />}
        </fieldset>
      </TabPanel>
    </div>
  );
}
