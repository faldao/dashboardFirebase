export const RESERVATION_EXAMPLE_KEY = "reservation-intake";

const legacyExampleTitle = "Identificar una reserva por WhatsApp";
const legacySearchOperation = "buscar_reservas_por_ingreso";

export function isReservationExample(flow) {
  return flow?.exampleKey === RESERVATION_EXAMPLE_KEY || (
    flow?.name === legacyExampleTitle && Array.isArray(flow.steps) &&
    flow.steps.some((step) => step?.operation === legacySearchOperation)
  );
}

function examplePriority(flow) {
  const versioned = Array.isArray(flow.versions) && flow.versions.length > 0;
  const tagged = flow.exampleKey === RESERVATION_EXAMPLE_KEY;
  return (versioned ? 1 : 0) + (tagged ? 2 : 0);
}

export function getReservationExampleGroup(flows) {
  const examples = new Map();
  for (const flow of flows) {
    if (isReservationExample(flow) && typeof flow.id === "string" && flow.id.trim()) {
      const existing = examples.get(flow.id);
      if (!existing || examplePriority(flow) > examplePriority(existing)) examples.set(flow.id, flow);
    }
  }
  if (!examples.size) return null;

  const unique = [...examples.values()];
  const primary = unique.reduce((best, flow) => examplePriority(flow) > examplePriority(best) ? flow : best);
  return { primary, copies: unique.filter((flow) => flow.id !== primary.id) };
}
