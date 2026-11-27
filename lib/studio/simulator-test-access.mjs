// Temporary exception explicitly authorized for the acceptance executor.
// Firebase token validation, the operator allowlist and snapshot ownership still
// apply. Expiration is server controlled; no request can extend this window.
export const TEMPORARY_SIMULATOR_ACCESS = Object.freeze({
  snapshotId: '7177d8f8-9af8-4a5c-b089-5209ef68b1ca',
  startsAt: '2026-11-21T19:26:00.000Z',
  expiresAt: '2026-11-22T19:26:00.000Z',
});

export function allowsTemporarySimulatorAccess(operator, payload, now, access = TEMPORARY_SIMULATOR_ACCESS) {
  const start = Date.parse(access?.startsAt), end = Date.parse(access?.expiresAt);
  return operator?.firebase?.sign_in_provider === 'custom' &&
    Number.isFinite(now) && Number.isFinite(start) && Number.isFinite(end) &&
    end > start && end - start <= 24 * 60 * 60 * 1000 && now >= start && now < end &&
    typeof access?.snapshotId === 'string' && payload?.id === access.snapshotId &&
    (['mobile_load', 'mobile_execute', 'mobile_consultas_poll'].includes(payload?.action) ||
      payload?.action === 'mobile_consultas_reply' && payload.alcance === 'reserva');
}
