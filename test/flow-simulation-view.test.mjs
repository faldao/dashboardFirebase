import assert from "node:assert/strict";
import test from "node:test";
import { flowSimulationMessages, flowSimulationStatus } from "../src/studio/useFlowSimulation.js";

test("desktop y móvil usan el mismo historial visible sin duplicar el mensaje transferido", () => {
  const trace = [
    { flowId: "start", stepId: "receive", visitIndex: 0, reply: "Hola, soy Mariela" },
    { flowId: "target", stepId: "receive", visitIndex: 0, reply: "Hola, soy Mariela", reusedCurrentMessage: true },
    { flowId: "target", stepId: "api", visitIndex: 0, outputs: { respuesta_ia: "Dato interno no enviado" } },
    { flowId: "target", stepId: "reply", visitIndex: 0, message: "Hola, Mariela. ¿Qué necesitás?", reply: "Mi reserva" },
    { flowId: "target", stepId: "image", visitIndex: 0, imageUrl: "https://example.test/image.png", message: "Plano" },
  ];
  const messages = flowSimulationMessages(trace);
  assert.deepEqual(messages.map((entry) => entry.text), ["Hola, soy Mariela", "Hola, Mariela. ¿Qué necesitás?", "Mi reserva", "Plano"]);
  assert.equal(messages.filter((entry) => entry.role === "guest").length, 2);
  assert.equal(messages.at(-1).imageUrl, "https://example.test/image.png");
  assert.equal(new Set(messages.map((entry) => entry.key)).size, messages.length);
});

test("el estado compartido distingue final, error y límites del motor", () => {
  assert.match(flowSimulationStatus({ status: "finished" }), /terminó/);
  assert.equal(flowSimulationStatus({ status: "error", trace: [{ error: "Falta el destino" }] }), "Falta el destino");
  assert.match(flowSimulationStatus({ status: "limit", limitReason: "history" }), /historial/);
  assert.match(flowSimulationStatus({ status: "limit", limitReason: "automatic" }), /50 pasos/);
  assert.equal(flowSimulationStatus({ status: "awaiting_input" }), "");
});
