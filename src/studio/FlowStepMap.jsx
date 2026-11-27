import { useId } from "react";
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpRight, Image as ImageIcon, MessageCircle, Plug, Plus, RotateCcw } from "lucide-react";
import { getTargetFlowId } from "../../lib/studio/flow-model.mjs";
import { isHttpApiStep } from "../../lib/studio/flow-http.mjs";
import "./flow-step-map.css";

const stepTypes = {
  whatsapp: { label: "Mensaje · WhatsApp", icon: MessageCircle },
  api: { label: "Ejecutar API", icon: Plug },
  image: { label: "Imagen · WhatsApp", icon: ImageIcon },
};

const operators = {
  equals: "es igual a",
  not_equals: "es distinto de",
  contains: "contiene",
  exists: "tiene valor",
  not_exists: "está vacía",
  greater_than: "es mayor que",
  less_than: "es menor que",
};

function stepColor(step) {
  return /^#[0-9a-f]{6}$/i.test(step.color) ? step.color : "";
}

function numberTextColor(color) {
  const rgb = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16) / 255);
  const linear = rgb.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722 > 0.179 ? "#101510" : "#ffffff";
}

function connectionColors(edge) {
  const source = stepColor(edge.source.step);
  const target = stepColor(edge.target.step);
  return { from: source || target || "currentColor", to: target || source || "currentColor" };
}

function ConnectionArrow({ edge, direction = "right", size = 17 }) {
  const gradientId = useId();
  const { from, to } = connectionColors(edge);
  const Arrow = { up: ArrowUp, down: ArrowDown, right: ArrowRight, flow: ArrowUpRight, same: RotateCcw }[direction];
  const vertical = direction === "up" || direction === "down";
  return (
    <Arrow size={size} strokeWidth={2.1} stroke={from === to ? from : `url(#${gradientId})`} aria-hidden="true">
      {from !== to && (
        <defs>
          <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={vertical ? 0 : 3} x2={vertical ? 0 : 21}
            y1={direction === "up" || direction === "flow" ? 21 : 3} y2={direction === "up" || direction === "flow" ? 3 : vertical ? 21 : 3}>
            <stop stopColor={from} />
            <stop offset="100%" stopColor={to} />
          </linearGradient>
        </defs>
      )}
    </Arrow>
  );
}

function conditionLabel(condition) {
  return [condition.variable || "Variable pendiente", operators[condition.operator] || condition.operator, condition.value].join(" ").trim();
}

function getConnections(currentFlow, flows) {
  const uniqueFlows = new Map(flows.map((flow) => [flow.id, flow]));
  uniqueFlows.set(currentFlow.id, currentFlow);
  const byFlow = new Map([...uniqueFlows.values()].map((flow) => [
    flow.id,
    new Map(flow.steps.map((step, index) => [step.id, { flow, step, number: index + 1 }])),
  ]));
  const incoming = new Map();
  const outgoing = new Map();

  function add(map, key, edge) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(edge);
  }

  for (const [flowId, stepMap] of byFlow) {
    for (const source of stepMap.values()) {
      const targets = [
        { id: source.step.defaultNextStepId, label: isHttpApiStep(source.step) ? "Salida de éxito" : "Salida por defecto", conditional: false },
        ...source.step.conditions.map((condition) => ({
          id: condition.nextStepId, label: conditionLabel(condition), conditional: true,
        })),
        ...(isHttpApiStep(source.step) ? [{ id: source.step.errorNextStepId, label: "Salida de error", conditional: true }] : []),
      ];
      for (const [index, route] of targets.entries()) {
        if (!route.id) continue;
        const crossFlowId = getTargetFlowId(route.id);
        const destinationFlowId = crossFlowId ?? flowId;
        const targetStepId = crossFlowId ? uniqueFlows.get(crossFlowId)?.startStepId : route.id;
        const target = byFlow.get(destinationFlowId)?.get(targetStepId);
        if (!target) continue;
        const isCrossFlow = flowId !== destinationFlowId;
        const direction = isCrossFlow ? "flow" : target.number > source.number ? "down" : target.number < source.number ? "up" : "same";
        const isDirect = !route.conditional && !isCrossFlow && target.number === source.number + 1;
        const edge = { source, target, route, index, direction, isCrossFlow, isDirect };
        if (destinationFlowId === currentFlow.id) add(incoming, target.step.id, edge);
        if (flowId === currentFlow.id) add(outgoing, source.step.id, edge);
      }
    }
  }
  return { incoming, outgoing };
}

function endpointLabel(endpoint, crossFlow) {
  const name = endpoint.step.name || "Paso sin nombre";
  return crossFlow
    ? `${endpoint.flow.name || "Flujo sin nombre"}, paso ${endpoint.number}: ${name}`
    : `Paso ${endpoint.number}: ${name}`;
}

function IncomingConnections({ edges, onSelect }) {
  return (
    <div className="flow-map-incoming">
      {edges.map((edge) => {
        const { source, isCrossFlow, index, route } = edge;
        const label = `Desde ${endpointLabel(source, isCrossFlow)} · ${route.label}`;
        return (
          <button type="button" className="flow-map-reference" key={`${source.flow.id}:${source.step.id}:${index}`}
            onClick={() => onSelect(source.flow.id, source.step.id)} aria-label={label} title={label}>
            {isCrossFlow && <span className="flow-map-peer-name">{source.flow.name || "Flujo"}</span>}
            <span>{source.number}</span><ConnectionArrow edge={edge} />
          </button>
        );
      })}
    </div>
  );
}

function OutgoingConnections({ edges, onSelect }) {
  const direct = edges.find((edge) => edge.isDirect);
  const alternatives = edges.filter((edge) => !edge.isDirect);
  return (
    <>
      {direct && (
        <button type="button" className="flow-map-direct" onClick={() => onSelect(direct.target.flow.id, direct.target.step.id)}
          aria-label={`Salida directa al paso ${direct.target.number}`} title={`Salida directa al paso ${direct.target.number}`}>
          <ConnectionArrow edge={direct} direction="down" size={21} />
        </button>
      )}
      {alternatives.length > 0 && (
        <div className="flow-map-outgoing">
          {alternatives.map((edge) => {
            const { target, isCrossFlow, index, route, direction } = edge;
            const label = `${route.label} → ${endpointLabel(target, isCrossFlow)}`;
            return (
              <button key={index} type="button" className="flow-map-alternative" aria-label={label} title={label}
                onClick={() => onSelect(target.flow.id, target.step.id)}>
                <ConnectionArrow edge={edge} direction={direction} />
                {isCrossFlow && <span className="flow-map-peer-name">{target.flow.name || "Flujo"}</span>}
                <span>{target.number}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

export default function FlowStepMap({ flow, flows, step, onSelect, newType, onChangeNewType, onAddStep }) {
  const { incoming, outgoing } = getConnections(flow, flows);
  return (
    <aside className="studio-panel flow-step-map" aria-label="Pasos del flujo">
      <div className="flow-map-heading"><h2>Pasos</h2><span>{flow.steps.length}</span></div>
      {flow.steps.length > 0 && (
        <div className="flow-map-labels" aria-hidden="true"><span>Entradas</span><span>Secuencia</span><span>Alternativas</span></div>
      )}
      <ol className="flow-map-list">
        {flow.steps.map((item, index) => {
          const type = stepTypes[item.type] ?? stepTypes.whatsapp;
          const TypeIcon = type.icon;
          const color = stepColor(item);
          const isActive = step?.id === item.id;
          const isStart = item.id === flow.startStepId;
          return (
            <li className="flow-map-row" key={item.id}>
              <IncomingConnections edges={incoming.get(item.id) ?? []} onSelect={onSelect} />
              <button type="button" className="flow-map-step" aria-current={isActive ? "step" : undefined}
                onClick={() => onSelect(flow.id, item.id)}>
                <span className="flow-map-number" style={color ? { backgroundColor: color, color: numberTextColor(color) } : undefined}>{index + 1}</span>
                <span className="flow-map-caption">
                  <strong>{item.name || "Paso sin nombre"}</strong>
                  <small><TypeIcon size={13} aria-hidden="true" /><span>{type.label}{isStart ? " · Inicio" : ""}</span></small>
                </span>
              </button>
              <OutgoingConnections edges={outgoing.get(item.id) ?? []} onSelect={onSelect} />
            </li>
          );
        })}
      </ol>
      <div className="flow-add-step">
        <select aria-label="Tipo de paso nuevo" value={newType} onChange={(event) => onChangeNewType(event.target.value)}>
          {Object.entries(stepTypes).map(([type, { label }]) => <option key={type} value={type}>{label}</option>)}
        </select>
        <button className="studio-button secondary" type="button" onClick={onAddStep}><Plus size={16} aria-hidden="true" /> Agregar paso</button>
      </div>
    </aside>
  );
}
