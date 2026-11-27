import { createHandler0Demo } from "./handler0-demo.mjs";
import { configureOsvaldobotReservationHandoff, OSVALDOBOT_FLOW_ID } from "./osvaldobot-reservations.mjs";
import { ensureGuestAssistanceWorkspace } from "./guest-assistance-flows.mjs";
import { ensureGuestProfileWorkspace } from "./guest-profile-flow.mjs";

export function createInitialMobileWorkspace() {
  const base = { ...createHandler0Demo(), id: OSVALDOBOT_FLOW_ID, name: "Osvaldobot · Prueba inicial" };
  const connected = configureOsvaldobotReservationHandoff([base]);
  if (!connected.changed) throw new Error("No se pudo configurar la prueba inicial.");
  const { workspace, warnings } = ensureGuestAssistanceWorkspace({ flows: connected.flows, genericApis: [] });
  if (warnings.length) throw new Error("La prueba inicial necesita revisar sus conexiones.");
  const profile = ensureGuestProfileWorkspace(workspace);
  if (profile.warnings.length) throw new Error("La prueba inicial necesita revisar el flujo de contacto.");
  return { flowId: OSVALDOBOT_FLOW_ID, flows: profile.workspace.flows, genericApis: profile.workspace.genericApis };
}
