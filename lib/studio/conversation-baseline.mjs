export const CONVERSATION_BASELINE = Object.freeze({
  nombre: 'Conversación anterior al reinicio simple', fecha: '2026-11-20',
  carpeta: 'resguardos/2026-11-20-conversacion-anterior',
  despliegues: {
    backend: 'dpl_YeN2kStczfZNfiRzuBCSSEHzJLGL',
    studio: 'dpl_zCHkHYA2qpB2tEnfp78pr6q4RYc8',
    hosts: 'dpl_6heTc97PxJWcFuFZmxSr4UePTp2z',
  },
});

export function belongsToPreviousConversation(flow) {
  return flow.id === '8d47f880-bc1e-4b4b-a349-34a5f7f9c24c' ||
    /^guest-assistance-/u.test(flow.exampleKey || '') ||
    ['guest-contact-verification-v1', 'hosts-reservation-identification-v1'].includes(flow.exampleKey);
}
