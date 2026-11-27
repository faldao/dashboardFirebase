import { configureOsvaldobotReservationHandoff } from "./osvaldobot-reservations.mjs";
import { upgradeReservationGuestOutput } from "./reservation-identification-flow.mjs";
import { ensureGuestAssistanceWorkspace } from "./guest-assistance-flows.mjs";
import { ensureGuestProfileWorkspace } from "./guest-profile-flow.mjs";
import { OSVALDOBOT_FLOW_ID } from "./osvaldobot-reservations.mjs";
import { ensureNewReservationWorkspace } from './new-reservation-flows.mjs';

export const OSVALDOBOT_WORKSPACE_MIGRATION = "osvaldobot-reservation-handoff-v1";
export const RESERVATION_GUEST_OUTPUT_MIGRATION = "reservation-guest-output-v1";
export const GUEST_ASSISTANCE_WORKSPACE_MIGRATION = "guest-assistance-v1";
export const GUEST_PROFILE_WORKSPACE_MIGRATION = "guest-contact-profile-v1";

// The receipt lives outside flow snapshots so restoring an older version remains intentional.
export function migrateReservationWorkspace(workspace, { now = Date.now() } = {}) {
  const receipts = workspace.studioMigrations && typeof workspace.studioMigrations === "object" && !Array.isArray(workspace.studioMigrations)
    ? workspace.studioMigrations : {};
  let current = workspace;
  const warnings = [];
  if (!receipts[OSVALDOBOT_WORKSPACE_MIGRATION]) {
    const result = configureOsvaldobotReservationHandoff(current.flows, { genericApis: current.genericApis, now });
    warnings.push(...result.warnings);
    if (result.changed) current = { ...current, flows: result.flows, studioMigrations: { ...receipts,
      [OSVALDOBOT_WORKSPACE_MIGRATION]: { appliedAt: now, sourceFlowId: result.sourceFlowId, targetFlowId: result.targetFlowId },
    } };
  }
  if (!receipts[RESERVATION_GUEST_OUTPUT_MIGRATION]) {
    const results = current.flows.map((flow) => upgradeReservationGuestOutput(flow, { now }));
    const eligible = results.filter((result) => result.eligible);
    if (eligible.length) current = {
      ...current,
      flows: results.some((result) => result.changed) ? results.map((result) => result.flow) : current.flows,
      studioMigrations: { ...(current.studioMigrations || receipts),
        [RESERVATION_GUEST_OUTPUT_MIGRATION]: { appliedAt: now, flowIds: eligible.map((result) => result.flow.id) },
      },
    };
  }
  if (!receipts[GUEST_ASSISTANCE_WORKSPACE_MIGRATION] && current.flows.some((flow) => flow.id === OSVALDOBOT_FLOW_ID)) {
    const result = ensureGuestAssistanceWorkspace(current, { now });
    warnings.push(...result.warnings);
    if (result.changed) current = { ...result.workspace, studioMigrations: { ...(result.workspace.studioMigrations || receipts),
      [GUEST_ASSISTANCE_WORKSPACE_MIGRATION]: { appliedAt: now, hubFlowId: result.hubFlowId, identificationFlowId: result.identificationFlowId },
    } };
  }
  if (!(current.studioMigrations || receipts)[GUEST_PROFILE_WORKSPACE_MIGRATION]) {
    const result = ensureGuestProfileWorkspace(current, { now });
    warnings.push(...result.warnings);
    if (result.eligible) current = { ...result.workspace, studioMigrations: { ...(result.workspace.studioMigrations || receipts),
      [GUEST_PROFILE_WORKSPACE_MIGRATION]: { appliedAt: now, contactFlowId: result.contactFlowId, identificationFlowId: result.identificationFlowId },
    } };
  }
  const reservations=ensureNewReservationWorkspace(current,{now});
  warnings.push(...reservations.warnings);
  current=reservations.workspace;
  return { workspace: current, changed: current !== workspace, warnings };
}
