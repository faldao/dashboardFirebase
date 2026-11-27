import assert from "node:assert/strict";
import test from "node:test";
import { createHandler0Demo } from "../lib/studio/handler0-demo.mjs";
import { OSVALDOBOT_FLOW_ID } from "../lib/studio/osvaldobot-reservations.mjs";
import { getDraftVersion, restoreFlowVersionAsDraft, publishFlowVersion } from "../lib/studio/flow-versions.mjs";
import { createReservationIdentificationFlow } from "../lib/studio/reservation-identification-flow.mjs";
import { migrateReservationWorkspace, OSVALDOBOT_WORKSPACE_MIGRATION, RESERVATION_GUEST_OUTPUT_MIGRATION, GUEST_ASSISTANCE_WORKSPACE_MIGRATION } from "../lib/studio/workspace-migrations.mjs";

function previousGuestMapping() {
  const flow = createReservationIdentificationFlow();
  flow.apis[2].outputs = flow.apis[2].outputs.filter((mapping) => mapping.name !== "reserva_identificada");
  return flow;
}

test("conecta únicamente Osvaldobot una vez y conserva los metadatos y versiones del espacio de trabajo", () => {
  const source = { ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: "Osvaldobot" };
  const other = createHandler0Demo();
  const original = structuredClone(source);
  const workspace = { flows: [source, other], genericApis: [], customMetadata: { retained: true }, studioMigrations: { older: { appliedAt: 10 } } };
  const result = migrateReservationWorkspace(workspace, { now: 1000 });
  assert.equal(result.changed, true);
  const connected = result.workspace.flows.find(({ id }) => id === source.id);
  assert.ok(connected.reservationHandoff);
  assert.equal(getDraftVersion(connected), 3);
  assert.equal(connected.productionVersion, null);
  assert.deepEqual(connected.versions[0].snapshot.steps, original.steps);
  assert.equal(result.workspace.flows.find(({ id }) => id === other.id), other);
  assert.equal(result.workspace.customMetadata, workspace.customMetadata);
  assert.equal(result.workspace.studioMigrations.older, workspace.studioMigrations.older);
  assert.equal(result.workspace.studioMigrations[OSVALDOBOT_WORKSPACE_MIGRATION].targetFlowId, connected.reservationHandoff.targetFlowId);
  const repeated = migrateReservationWorkspace(result.workspace);
  assert.equal(repeated.changed, false);
  assert.equal(repeated.workspace, result.workspace);
  assert.deepEqual(source, original);
});

test("restaurar una versión anterior no dispara una reconexión automática", () => {
  const workspace = { flows: [{ ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: "Osvaldobot" }], genericApis: [] };
  const applied = migrateReservationWorkspace(workspace).workspace;
  const source = applied.flows.find(({ id }) => id === OSVALDOBOT_FLOW_ID);
  const restored = restoreFlowVersionAsDraft(source, 1);
  assert.equal(restored.reservationHandoff, undefined);
  const restoredWorkspace = { ...applied, flows: applied.flows.map((flow) => flow.id === restored.id ? restored : flow) };
  const checked = migrateReservationWorkspace(restoredWorkspace);
  assert.equal(checked.changed, false);
  assert.equal(checked.workspace, restoredWorkspace);
  assert.equal(checked.workspace.flows.find(({ id }) => id === restored.id).reservationHandoff, undefined);
});

test("un espacio sin el ID autorizado permanece intacto", () => {
  const workspace = { flows: [createHandler0Demo()], genericApis: [] };
  const result = migrateReservationWorkspace(workspace);
  assert.equal(result.changed, false);
  assert.equal(result.workspace, workspace);
  assert.equal(result.workspace.studioMigrations, undefined);
});

test("actualiza una API guest guardada después del primer receipt, archiva antes y persiste la migración sin cambiar sesiones", () => {
  const original = previousGuestMapping();
  const source = { ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: "Osvaldobot" };
  const beforeSource = structuredClone(source);
  const workspace = { flows: [source, original], genericApis: [], customMetadata: { retain: true }, studioMigrations: {
    [OSVALDOBOT_WORKSPACE_MIGRATION]: { appliedAt: 10, sourceFlowId: source.id, targetFlowId: original.id },
    [GUEST_ASSISTANCE_WORKSPACE_MIGRATION]: { appliedAt: 10 },
  } };
  const result = migrateReservationWorkspace(workspace, { now: 1000 });
  assert.equal(result.changed, true);
  const updated = result.workspace.flows.find((flow) => flow.id === original.id);
  const mapping = updated.apis[2].outputs.find((entry) => entry.name === "reserva_identificada");
  assert.equal(mapping.path, "$.reservation");
  assert.equal(mapping.type, "json");
  assert.equal(updated.versions.length, 1);
  assert.equal(updated.productionVersion, null);
  assert.deepEqual(updated.versions[0].snapshot.apis, original.apis);
  assert.equal(original.versions, undefined);
  assert.deepEqual(result.workspace.flows.find((flow) => flow.id === source.id), beforeSource);
  assert.equal(result.workspace.customMetadata, workspace.customMetadata);
  assert.equal(result.workspace.studioMigrations[OSVALDOBOT_WORKSPACE_MIGRATION], workspace.studioMigrations[OSVALDOBOT_WORKSPACE_MIGRATION]);
  assert.deepEqual(result.workspace.studioMigrations[RESERVATION_GUEST_OUTPUT_MIGRATION].flowIds, [original.id]);
  const persisted = JSON.parse(JSON.stringify(result.workspace));
  const repeated = migrateReservationWorkspace(persisted, { now: 2000 });
  assert.equal(repeated.changed, false);
  assert.equal(repeated.workspace, persisted);
});

test("restaurar el mapeo anterior no vuelve a aplicar la corrección guest ni altera el puntero de producción", () => {
  const published = publishFlowVersion(previousGuestMapping(), { now: 50 });
  const workspace = { flows: [published], genericApis: [], studioMigrations: { [OSVALDOBOT_WORKSPACE_MIGRATION]: { appliedAt: 10 } } };
  const applied = migrateReservationWorkspace(workspace, { now: 100 }).workspace;
  assert.equal(applied.flows[0].productionVersion, 1);
  assert.equal(applied.flows[0].versions.length, 1, "la definición anterior ya estaba archivada");
  const restored = restoreFlowVersionAsDraft(applied.flows[0], 1);
  assert.equal(restored.apis[2].outputs.some((mapping) => mapping.name === "reserva_identificada"), false);
  const restoredWorkspace = { ...applied, flows: [restored] };
  const checked = migrateReservationWorkspace(restoredWorkspace);
  assert.equal(checked.changed, false);
  assert.equal(checked.workspace, restoredWorkspace);
  assert.equal(checked.workspace.flows[0].productionVersion, 1);
});

test("conserva los mapeos personalizados y excluye APIs o flujos que no reconoce", () => {
  for (const custom of [
    { id: "custom-output", source: "body", path: "$.reservation", name: "mi_reserva", type: "json", missing: "null" },
    { id: "occupied-name", source: "body", path: "$.otra", name: "reserva_identificada", type: "json", missing: "null" },
  ]) {
    const flow = previousGuestMapping();
    flow.apis[2].outputs.push(custom);
    const result = migrateReservationWorkspace({ flows: [flow], genericApis: [] });
    assert.equal(result.workspace.flows[0], flow);
    assert.deepEqual(result.workspace.flows[0].apis[2].outputs, flow.apis[2].outputs);
    assert.equal(flow.versions, undefined);
  }
  for (const edit of [
    (flow) => { flow.exampleKey = "otro-flujo"; },
    (flow) => { flow.apis[2].request.url = "https://example.test/api/reservationGuest"; },
    (flow) => { flow.apis[2].id = "mi_api_personal"; },
  ]) {
    const flow = previousGuestMapping(); edit(flow);
    const workspace = { flows: [flow], genericApis: [] };
    const result = migrateReservationWorkspace(workspace);
    assert.equal(result.changed, false);
    assert.equal(result.workspace, workspace);
    assert.equal(result.workspace.studioMigrations, undefined);
  }
});

test("la migración de asistencia no se reaplica al restaurar Osvaldobot o la identificación anterior", () => {
  const source = { ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: "Osvaldobot" };
  const applied = migrateReservationWorkspace({ flows: [source], genericApis: [] }, { now: 100 }).workspace;
  const receipt = applied.studioMigrations[GUEST_ASSISTANCE_WORKSPACE_MIGRATION];
  const connected = applied.flows.find((flow) => flow.id === source.id);
  const identification = applied.flows.find((flow) => flow.id === receipt.identificationFlowId);
  const restoredSource = restoreFlowVersionAsDraft(connected, connected.versions.at(-1).number);
  const originalIdentification = identification.versions.find((version) => version.snapshot.guestAssistanceVersion === undefined);
  const restoredIdentification = restoreFlowVersionAsDraft(identification, originalIdentification.number);
  const restored = { ...applied, flows: applied.flows.map((flow) => flow.id === restoredSource.id ? restoredSource : flow.id === restoredIdentification.id ? restoredIdentification : flow) };
  const checked = migrateReservationWorkspace(restored, { now: 200 });
  assert.equal(checked.changed, false);
  assert.equal(checked.workspace, restored);
  assert.equal(restoredIdentification.steps.find((step) => step.id === restoredIdentification.startStepId).type, "whatsapp");
  assert.equal(restoredIdentification.guestAssistanceVersion, undefined);
  assert.equal(checked.workspace.studioMigrations[GUEST_ASSISTANCE_WORKSPACE_MIGRATION], receipt);
});
