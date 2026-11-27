import assert from "node:assert/strict";
import test from "node:test";
import {
  activateFlowVersion,
  canSaveFlowVersion,
  flowProductionVersion,
  getDraftVersion,
  getFlowVersion,
  publishFlowVersion,
  restoreFlowVersionAsDraft,
} from "../lib/studio/flow-versions.mjs";

function legacyFlow() {
  return {
    id: "recepcion",
    name: "Recepción",
    status: "production",
    startStepId: "bienvenida",
    steps: [{ id: "bienvenida", type: "whatsapp", message: "¡Hola!" }],
    prompts: [{ id: "HANDLER0", scope: "generic" }],
    apis: [{ id: "lookup", scope: "exclusive" }],
    variables: [{ id: "huesped", name: "huesped", value: "" }],
  };
}

test("un flujo anterior empieza como borrador 1 sin una versión activa", () => {
  const flow = legacyFlow();

  assert.equal(getDraftVersion(flow), 1);
  assert.equal(flowProductionVersion(flow), null);
  assert.equal(getFlowVersion(flow, 1), null);
  assert.equal(canSaveFlowVersion(flow), true);

  const saved = publishFlowVersion(flow, { now: 100, activate: false });
  assert.equal(getDraftVersion(saved), 2);
  assert.equal(flowProductionVersion(saved), null);
  assert.equal(saved.versions[0].savedAt, 100);
  const { status, ...definition } = flow;
  assert.deepEqual(getFlowVersion(saved, 1), definition);
  assert.equal(flow.versions, undefined);
});

test("editar o inspeccionar una configuración publicada no modifica la versión guardada", () => {
  const flow = publishFlowVersion(legacyFlow(), { now: 100 });
  const original = getFlowVersion(flow, 1);
  const inspected = getFlowVersion(flow, 1);
  flow.steps[0].message = "Bienvenido";
  inspected.prompts[0].scope = "exclusive";
  flow.apis[0].id = "lookup_v2";
  flow.variables[0].value = "nuevo valor";
  assert.deepEqual(getFlowVersion(flow, 1), original);

  const saved = publishFlowVersion(flow, { now: 200, activate: false });
  assert.equal(flowProductionVersion(saved), 1);
  assert.equal(getDraftVersion(saved), 3);
  assert.equal(getFlowVersion(saved, 2).steps[0].message, "Bienvenido");
  assert.deepEqual(getFlowVersion(saved, 1), original);
});

test("activar otra versión cambia el puntero de producción y conserva el borrador", () => {
  const first = publishFlowVersion(legacyFlow(), { now: 100 });
  const edited = { ...first, steps: [{ ...first.steps[0], message: "Segundo texto" }] };
  const second = publishFlowVersion(edited, { now: 200 });
  assert.equal(flowProductionVersion(second), 2);

  const rolledBack = activateFlowVersion(second, 1);
  assert.equal(flowProductionVersion(rolledBack), 1);
  assert.equal(flowProductionVersion(second), 2);
  assert.deepEqual(rolledBack.steps, edited.steps);
  assert.equal(getDraftVersion(rolledBack), 3);
  assert.throws(() => activateFlowVersion(second, 5), /no existe/);
});

test("restaurar la definición como borrador conserva identidad y publicaciones", () => {
  const first = publishFlowVersion(legacyFlow(), { now: 100 });
  const edited = {
    ...first,
    name: "Atención inicial",
    newConfiguration: true,
    steps: [{ ...first.steps[0], message: "Otro texto" }],
  };
  const second = publishFlowVersion(edited, { now: new Date(200) });
  const restored = restoreFlowVersionAsDraft(second, 1);

  assert.equal(restored.id, second.id);
  assert.equal(restored.name, "Atención inicial");
  assert.equal(restored.status, second.status);
  assert.equal(restored.newConfiguration, undefined);
  assert.equal(restored.steps[0].message, "¡Hola!");
  assert.equal(flowProductionVersion(restored), 2);
  assert.equal(restored.versions[1].savedAt, 200);
  assert.equal(getFlowVersion(restored, 1).name, "Recepción");
  assert.equal(getDraftVersion(restored), 3);
  assert.equal(getFlowVersion(publishFlowVersion(restored, { now: 300 }), 3).steps[0].message, "¡Hola!");
  assert.throws(() => restoreFlowVersionAsDraft(second, 5), /no existe/);
});

test("un cambio de nombre o del orden de las claves no guarda un duplicado", () => {
  const saved = publishFlowVersion(legacyFlow(), { now: 100 });
  const equivalent = {
    ...saved,
    name: "Un nuevo nombre",
    status: "development",
    exampleKey: "reservation-intake",
    steps: [{ message: "¡Hola!", type: "whatsapp", id: "bienvenida" }],
  };

  assert.equal(canSaveFlowVersion(equivalent), false);
  assert.throws(() => publishFlowVersion(equivalent), /coincide/);
  assert.equal(flowProductionVersion({ ...saved, productionVersion: 999 }), null);
  assert.equal(restoreFlowVersionAsDraft(equivalent, 1).exampleKey, equivalent.exampleKey);
});
