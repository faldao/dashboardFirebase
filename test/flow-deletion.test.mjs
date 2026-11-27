import assert from "node:assert/strict";
import test from "node:test";
import { deleteFlowFromCatalog, getFlowDeletionReferences } from "../lib/studio/flow-deletion.mjs";
import { publishFlowVersion } from "../lib/studio/flow-versions.mjs";

function flow(id, steps = []) {
  return { id, name: `Flujo ${id}`, steps };
}

test("las salidas por defecto, error y condición bloquean la eliminación, una referencia por paso", () => {
  const target = flow("reservas");
  const source = flow("recepcion", [
    { id: "inicio", name: "Buscar reserva", defaultNextStepId: "flow:reservas" },
    { id: "api", name: "Consultar API", errorNextStepId: "flow:reservas" },
    { id: "decision", name: "Elegir destino", conditions: [{ nextStepId: "flow:reservas" }, { nextStepId: "flow:reservas" }], defaultNextStepId: "flow:reservas" },
    { id: "local", name: "Paso local", defaultNextStepId: "reservas", conditions: [{ nextStepId: "flow:otro" }] },
  ]);
  const flows = [target, source];

  assert.deepEqual(getFlowDeletionReferences(flows, target.id), [
    { flowId: source.id, flowName: source.name, stepId: "inicio", stepName: "Buscar reserva" },
    { flowId: source.id, flowName: source.name, stepId: "api", stepName: "Consultar API" },
    { flowId: source.id, flowName: source.name, stepId: "decision", stepName: "Elegir destino" },
  ]);
  assert.throws(() => deleteFlowFromCatalog(flows, target.id), /No se puede eliminar.*Buscar reserva.*Flujo recepcion/);
  assert.equal(flows.length, 2);
  assert.equal(flows[0], target);
});

test("las versiones guardadas conservan sus referencias aunque el borrador ya no invoque al flujo", () => {
  const target = flow("reservas");
  const original = flow("recepcion", [{ id: "salto", name: "Revisar reserva", defaultNextStepId: "flow:reservas" }]);
  const published = publishFlowVersion(original, { now: 100 });
  const source = { ...published, steps: [{ ...published.steps[0], defaultNextStepId: "" }], productionVersion: null };
  const snapshot = structuredClone(source.versions);

  assert.deepEqual(getFlowDeletionReferences([target, source], target.id), [{
    flowId: source.id, flowName: source.name, stepId: "salto", stepName: "Revisar reserva", version: 1,
  }]);
  assert.throws(() => deleteFlowFromCatalog([target, source], target.id), /versión 1/);
  assert.deepEqual(source.versions, snapshot);
});

test("elimina únicamente el ID elegido con sus versiones y APIs exclusivas, preservando las demás identidades", () => {
  const target = { ...flow("reservas"), exampleKey: "reservation-intake", apis: [{ id: "exclusiva", scope: "exclusive" }], versions: [{ number: 1, snapshot: flow("reservas") }] };
  const sameGroup = { ...flow("copia"), name: target.name, exampleKey: target.exampleKey };
  const other = flow("otro");
  const flows = Object.freeze([target, sameGroup, other]);

  const result = deleteFlowFromCatalog(flows, target.id);
  assert.notEqual(result, flows);
  assert.deepEqual(result, [sameGroup, other]);
  assert.equal(result[0], sameGroup);
  assert.equal(result[1], other);
  assert.equal(flows.length, 3);
});

test("las autorreferencias del flujo y sus versiones no impiden eliminarlo", () => {
  const self = flow("reservas", [{ id: "reinicio", defaultNextStepId: "flow:reservas", errorNextStepId: "flow:reservas", conditions: [{ nextStepId: "flow:reservas" }] }]);
  const target = publishFlowVersion(self, { now: 100 });
  const other = flow("otro");

  assert.deepEqual(getFlowDeletionReferences([target, other], target.id), []);
  assert.deepEqual(deleteFlowFromCatalog([target, other], target.id), [other]);
});

test("un ID ausente no elimina otro flujo ni modifica el catálogo", () => {
  const existing = flow("reservas");
  const flows = [existing];
  assert.throws(() => deleteFlowFromCatalog(flows, "inexistente"), /ya no existe/);
  assert.deepEqual(flows, [existing]);
  assert.equal(flows[0], existing);
});

test("los registros incompletos no ocultan referencias válidas posteriores del borrador ni de sus versiones", () => {
  const target = flow("reservas");
  const source = {
    ...flow("recepcion", [null, false, 42, "incompleto", [], {
      id: "decision", name: "Decidir", conditions: [null, false, "incompleta", { nextStepId: "flow:reservas" }],
    }]),
    versions: [null, { number: 1, snapshot: { steps: [null, "incompleto", { id: "salto", name: "Derivar", defaultNextStepId: "flow:reservas" }] } }],
  };
  const flows = [target, source];

  assert.deepEqual(getFlowDeletionReferences(flows, target.id), [
    { flowId: source.id, flowName: source.name, stepId: "decision", stepName: "Decidir" },
    { flowId: source.id, flowName: source.name, stepId: "salto", stepName: "Derivar", version: 1 },
  ]);
  assert.throws(() => deleteFlowFromCatalog(flows, target.id), /No se puede eliminar.*Decidir/);
  assert.deepEqual(flows, [target, source]);
});
