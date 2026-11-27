import { useEffect, useRef, useState } from "react";
import { FLOW_SESSION_VARIABLE } from "../../lib/studio/flow-http.mjs";
import { isHttpStepResult } from "../../lib/studio/flow-preview.mjs";
import { HANDLER0_DEMO_KEY } from "../../lib/studio/handler0-demo.mjs";
import { useHttpBackend } from "./HttpBackend";
import { Modal } from "./StudioShell";
import { useFlowSimulation } from "./useFlowSimulation";
import { reservationInteractionReply } from '../../lib/studio/reservation-media.mjs';
import ReservationAttachments from './ReservationAttachments';
import "./flow-simulation.css";

const statusLabels = {
  finished: "Simulación finalizada.",
  error: "La simulación se detuvo por un error.",
  limit: "La simulación se detuvo tras 50 pasos sin una nueva respuesta del huésped. Revisá las conexiones que repiten pasos automáticamente.",
};

const reservationFixtures = {
  extraer_datos_de_ingreso: {
    example: '{"arrivalDate":"2027-03-08","property":null}',
    hint: "Usá null en property para simular una búsqueda en todas las propiedades.",
  },
  buscar_reservas_por_ingreso: {
    example: '{"status":"unique","candidates":[{"id":"ejemplo-1"}]}',
    hint: "Probá status: unique, ambiguous, not_found, property_unknown o unavailable.",
  },
  verificar_codigo_de_canal: {
    example: '{"status":"unique"}',
    hint: "Usá unique si el código del canal identifica una reserva, o not_found si no coincide.",
  },
};

function analysisFixture(inputs) {
  const message = typeof inputs.message === "string" ? inputs.message.trim().toLowerCase() : "";
  const details = {
    intent: "greeting",
    contactName: inputs.contactName ?? null,
    guestName: inputs.guestName ?? null,
    arrivalDate: inputs.arrivalDate ?? null,
    property: inputs.property ?? null,
    bookingDataStatus: "not_requested",
  };

  if (message === "hola mi nombre es mariela") {
    details.contactName = "Mariela";
  } else if (message === "tengo un reserva, quiero saber si esta todo bien.") {
    details.intent = "existing_reservation";
    details.bookingDataStatus = "missing_surname_and_date";
  } else if (message === "pérez, el 8 de marzo de 2027") {
    details.intent = "existing_reservation";
    details.guestName ??= `${details.contactName ?? "Mariela"} Pérez`;
    details.arrivalDate ??= "2027-03-08";
    details.bookingDataStatus = "complete";
  }

  return {
    example: JSON.stringify(details, null, 2),
    hint: "Simulá la salida de gpt-6-luna. Conservá los datos que ya tenías y usá null para los campos faltantes.",
  };
}

function guestExample(entry, exampleKey) {
  if (entry.stepName === "Recibir primer mensaje del huésped") {
    return exampleKey === HANDLER0_DEMO_KEY ? "Hola, soy Mariela" : "Hola mi nombre es mariela";
  }
  if (entry.stepName === "Saludar por nombre y esperar respuesta") return "tengo un reserva, quiero saber si esta todo bien.";
  if (entry.stepName === "Pedir apellido y fecha") return "Pérez, el 8 de marzo de 2027";
  return "";
}

function formatValues(values) {
  return JSON.stringify(values, (_key, value) => value === undefined ? "Sin valor" : value, 2);
}

function PreviewInput({ entry, exampleKey, onSubmit }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const isApi = entry.awaitingInput === "api";
  const fixture = entry.operation === "analizar_turno_de_reservas"
    ? analysisFixture(entry.inputs) : reservationFixtures[entry.operation];
  const example = isApi ? fixture?.example : guestExample(entry, exampleKey);

  function submit(event) {
    event.preventDefault();
    if (!isApi) {
      onSubmit(value);
      return;
    }
    try {
      const parsed = JSON.parse(value);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      onSubmit(parsed);
    } catch {
      setError("Ingresá un objeto JSON válido.");
    }
  }

  return (
    <form className={`flow-preview-input${isApi ? "" : " flow-simulation-composer"}`} onSubmit={submit}>
      <label className="flow-field">
        {isApi ? "Respuesta JSON simulada" : "Mensaje simulado del huésped"}
        <textarea rows={isApi ? 4 : 2} value={value} placeholder={example || (isApi ? "{}" : "Escribí un mensaje…")} onChange={(event) => {
          setValue(event.target.value);
          setError("");
        }} />
      </label>
      {fixture?.hint && <p className="flow-hint">{fixture.hint}</p>}
      {error && <p className="flow-error-text" role="alert">{error}</p>}
      <div className="flow-simulation-actions">
        {example && !value && (
          <button className="studio-button secondary" type="button" onClick={() => setValue(example)}>Usar ejemplo</button>
        )}
        <button className="studio-button" type="submit" disabled={!value.trim()}>Continuar</button>
      </div>
    </form>
  );
}

function traceDestination(entry, flows) {
  if (!entry.nextStepId) return "Finalizar";
  if (entry.nextStepId.startsWith("flow:")) {
    return flows.find((item) => item.id === entry.nextStepId.slice(5))?.name || "Flujo de destino";
  }
  return flows.find((item) => item.id === entry.flowId)?.steps.find((item) => item.id === entry.nextStepId)?.name || "Paso de destino";
}

function HttpStepInput({ request, pending, mode, requestError, backendAccess, onRequestAccess, onExecute, onResult }) {
  const [value, setValue] = useState('{"status":200,"body":{}}');
  const [error, setError] = useState("");

  function submit(event) {
    event.preventDefault();
    if (pending) return;
    try {
      const result = JSON.parse(value);
      if (!isHttpStepResult(result)) throw new Error();
      onResult(result);
    } catch {
      setError('Usá un objeto JSON como {"status":200,"body":{}}. Para simular un fallo de red, usá null como código.');
    }
  }

  return (
    <div className="flow-preview-input">
      <p className="flow-hint">{mode === "real"
        ? "Las APIs se ejecutan automáticamente. El flujo continúa hasta esperar un mensaje del huésped o finalizar."
        : "Ejecutá esta solicitud real o ingresá una respuesta simulada para avanzar un paso."}</p>
      {requestError && <p className="flow-error-text" role="alert">{requestError}</p>}
      {pending && <p className="flow-hint" role="status">Ejecutando solicitud…</p>}
      {(!backendAccess || mode === "manual" || requestError) && <button type="button" className="studio-button" disabled={pending}
        onClick={backendAccess ? () => onExecute({ retry: true }) : onRequestAccess}>
        {!backendAccess ? "Ingresar para continuar" : requestError ? "Reintentar solicitud" : "Ejecutar solicitud real"}
      </button>}
      {mode === "manual" && <form className="flow-preview-input" onSubmit={submit}>
        <label className="flow-field">Respuesta HTTP simulada<textarea rows={3} value={value} disabled={pending} onChange={(event) => setValue(event.target.value)} /></label>
        {error && <p className="flow-error-text" role="alert">{error}</p>}
        <button type="submit" className="studio-button secondary" disabled={pending}>Continuar con respuesta simulada</button>
      </form>}
    </div>
  );
}

function Conversation({ messages, sessionId, onAttachmentAction, attachmentsDisabled, children }) {
  const timeline = useRef(null);
  const lastMessage = messages.at(-1)?.key;
  const lastAssistantKey = messages.findLast(message => message.role === 'assistant')?.key;

  useEffect(() => {
    const node = timeline.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [lastMessage, sessionId]);

  return (
    <section className="flow-simulation-chat" aria-label="Conversación">
      <h3>Conversación</h3>
      <div className="flow-simulation-timeline" ref={timeline} role="log" aria-label="Mensajes de la conversación">
        {messages.length > 0 ? (
          <ol>
            {messages.map(({ key, speaker, text, imageUrl, attachments }) => (
              <li className={`flow-simulation-bubble${attachments?.length ? ' has-reservation-attachments' : ''}`} data-speaker={speaker} key={key}>
                <span>{speaker}</span>
                {imageUrl && <p>Imagen · <code>{imageUrl}</code></p>}
                {text && <p>{text}</p>}
                <ReservationAttachments attachments={attachments} onAction={onAttachmentAction} disabled={attachmentsDisabled || key !== lastAssistantKey} />
              </li>
            ))}
          </ol>
        ) : <p className="flow-hint">Los mensajes aparecen acá a medida que avanza el flujo.</p>}
      </div>
      {children}
    </section>
  );
}

function VariableValues({ sessionId, variables }) {
  const values = Object.entries(variables).filter(([name]) => name !== FLOW_SESSION_VARIABLE);
  return (
    <section aria-label="Variables de sesión">
      <h3>Variables</h3>
      <dl className="flow-simulation-variables">
        <div>
          <dt>ID de sesión</dt>
          <dd><code>{sessionId}</code></dd>
        </div>
        {values.map(([name, value]) => (
          <div key={name}>
            <dt><code>{name}</code></dt>
            <dd><code>{typeof value === "string" ? value : formatValues(value)}</code></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ExecutionTrace({ trace, flow, flows }) {
  const operations = trace.filter((entry) => entry.operation || entry.error || entry.ignoredSessionOutput || entry.ignoredUserMessageOutput);
  if (!operations.length) return null;
  return (
    <section aria-label="Llamadas y errores">
      <h3>Llamadas y errores</h3>
      <ol className="flow-trace" aria-label="Recorrido de la simulación">
        {operations.map((entry) => (
          <li key={`${entry.flowId}:${entry.stepId}:${entry.visitIndex}`}>
            <div className="flow-trace-heading">
              <strong>{entry.stepName || "Paso de destino"}</strong>
              {entry.flowId !== flow.id && entry.flowName && <small>{entry.flowName}</small>}
            </div>
            {entry.operation && <p>{entry.httpMethod || "API interna"} · <code>{entry.operation}</code></p>}
            {entry.httpStatus != null && <p>HTTP {entry.httpStatus}{entry.httpDurationMs != null && ` · ${entry.httpDurationMs} ms`}</p>}
            {entry.httpError && <p className="flow-error-text">{entry.httpError}</p>}
            {entry.error && <p className="flow-error-text">{entry.error}</p>}
            {entry.ignoredSessionOutput && <p className="flow-hint">Se conservó el ID de sesión asignado al iniciar la simulación.</p>}
            {entry.ignoredUserMessageOutput && <p className="flow-hint">Se conservó el último mensaje recibido del huésped en user_message.</p>}
            {entry.missingVariables?.length > 0 && <p className="flow-error-text">Variables sin valor · {entry.missingVariables.join(", ")}</p>}
            {entry.inputs && Object.keys(entry.inputs).length > 0 && <details><summary>Entradas de API</summary><pre>{formatValues(entry.inputs)}</pre></details>}
            {entry.outputs && Object.keys(entry.outputs).length > 0 && <details><summary>Variables guardadas</summary><pre>{formatValues(entry.outputs)}</pre></details>}
            {entry.nextStepId !== undefined && !entry.error && (
              <small className="flow-trace-destination">{entry.httpError ? "Salida de error" : entry.matchedCondition ? "Condición cumplida" : "Salida por defecto"} → {traceDestination(entry, flows)}</small>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function FlowPreview({ flow, flows, genericApis = [], onClose }) {
  const { editorProps: { testRequest, backendAccess, onRequestAccess }, access } = useHttpBackend();
  const { sessionId, errors, result, current, currentFlow, request, inputKey, messages, pending, executionMode, setExecutionMode,
    requestError, awaitingReply, recordInput, executeHttpStep, restart, dispose } = useFlowSimulation({ flow, flows, genericApis, testRequest, backendAccess });

  function close() {
    if (dispose()) onClose();
  }

  function attachmentAction(action) {
    if (!awaitingReply || pending) return;
    const reply = reservationInteractionReply(action);
    if (reply) recordInput(reply);
  }

  return (
    <Modal title="Simular flujo" className="flow-simulation-modal" onClose={close}>
      <div className="flow-preview">
        {errors.length > 0 ? (
          <div className="flow-notice flow-notice-error" role="alert">
            <ul>{errors.map((error, index) => <li key={index}>{error}</li>)}</ul>
          </div>
        ) : (
          <>
            <div className="flow-simulation-mode">
              <label className="flow-field">Ejecución de APIs
                <select value={executionMode} disabled={pending} onChange={(event) => setExecutionMode(event.target.value)}>
                  <option value="real">APIs reales · Automático</option>
                  <option value="manual">Paso a paso · Real o simulado</option>
                </select>
              </label>
              <p className="flow-hint">{executionMode === "real"
                ? "Al enviar un mensaje, se ejecutan las APIs configuradas en el flujo con sus servicios reales."
                : "Cada llamada espera tu respuesta de prueba o una ejecución manual."}</p>
            </div>
            <div className="flow-simulation-view">
              <Conversation messages={messages} sessionId={sessionId} onAttachmentAction={attachmentAction} attachmentsDisabled={!awaitingReply || pending}>
                {awaitingReply && <PreviewInput key={inputKey} entry={current} exampleKey={currentFlow?.exampleKey} onSubmit={recordInput} />}
                {pending && <p className="flow-simulation-status flow-hint" role="status">Procesando tu mensaje…</p>}
                {statusLabels[result.status] && <p className="flow-simulation-status flow-hint" role="status">{result.limitReason === "history"
                  ? "Esta simulación alcanzó el máximo de historial. Reiniciá la simulación para comenzar otra conversación."
                  : statusLabels[result.status]}</p>}
              </Conversation>
              <aside className="flow-simulation-inspector" aria-label="Estado del flujo">
                {current?.stepName && <section aria-label="Paso actual">
                  <h3>{result.status === "finished" ? "Último paso" : "Paso actual"}</h3>
                  <p><strong>{current.stepName}</strong></p>
                </section>}
                {result.status === "awaiting_input" && !awaitingReply && current && (
                  request ? <HttpStepInput key={inputKey} request={request} mode={executionMode}
                    requestError={requestError}
                    backendAccess={backendAccess} onRequestAccess={onRequestAccess}
                    pending={pending} onExecute={executeHttpStep} onResult={recordInput} /> :
                    <PreviewInput key={inputKey} entry={current} onSubmit={recordInput} />
                )}
                <VariableValues sessionId={sessionId} variables={result.variables} />
                <ExecutionTrace trace={result.trace} flow={flow} flows={flows} />
              </aside>
            </div>
            <div className="flow-modal-actions">
              <button className="studio-button secondary" type="button" onClick={restart} disabled={pending}>Reiniciar simulación</button>
            </div>
          </>
        )}
      </div>
      {access}
    </Modal>
  );
}
