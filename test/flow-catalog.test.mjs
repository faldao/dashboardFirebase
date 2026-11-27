import assert from "node:assert/strict";
import test from "node:test";
import { getReservationExampleGroup, RESERVATION_EXAMPLE_KEY } from "../lib/studio/flow-catalog.mjs";

const title = "Identificar una reserva por WhatsApp";
const legacyExample = (id) => ({ id, name: title, steps: [{ operation: "buscar_reservas_por_ingreso" }] });

test("agrupa las copias del ejemplo y conserva los diseños que solo coinciden por título", () => {
  const first = legacyExample("primero");
  const copy = legacyExample("copia");
  const unrelated = { ...legacyExample("otro"), steps: [] };
  const group = getReservationExampleGroup([unrelated, first, copy]);

  assert.equal(group.primary, first);
  assert.deepEqual(group.copies, [copy]);
  assert.equal(getReservationExampleGroup([unrelated]), null);
});

test("mantiene la identidad del flujo principal tras renombrarlo o versionar una copia anterior", () => {
  const main = { id: "principal", name: "Recepción", steps: [], exampleKey: RESERVATION_EXAMPLE_KEY };
  const copy = { ...legacyExample("copia"), versions: [{ number: 1 }] };
  const group = getReservationExampleGroup([copy, main]);

  assert.equal(group.primary, main);
  assert.deepEqual(group.copies, [copy]);
});
