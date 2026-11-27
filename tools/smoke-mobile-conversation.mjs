// Isolated test conversation. Calls only entryPoint and HANDLER0; never sends WhatsApp or writes a reservation.
import { randomUUID } from "node:crypto";
const origin = "https://viproomertest5.vercel.app";
const session_id = `studio_smoke_${randomUUID()}`;
async function post(path, body) {
  const start = Date.now();
  const response = await fetch(new URL(path, origin), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(28000) });
  const value = await response.json().catch(() => ({}));
  return { http: response.status, durationMs: Date.now() - start, value };
}
try {
  const message = "Hola, soy Mariela";
  const entry = await post("/api/entryPoint", { session_id, user_message: message, simulation: true });
  if (entry.http !== 200 || entry.value.session_id !== session_id) throw new Error(`entryPoint HTTP ${entry.http}`);
  console.log(JSON.stringify({ check: "entryPoint-real", http: entry.http, durationMs: entry.durationMs, sessionPreserved: true, language: entry.value.idioma }));
  const first = await post("/api/chatExtractWithRespuestaIAHandler0", { session_id, user_message: message, respuesta_ia: "", simulation: true });
  if (first.http !== 200 || typeof first.value.respuesta_ia !== "string") throw new Error(`HANDLER0 HTTP ${first.http}`);
  console.log(JSON.stringify({ check: "HANDLER0-real-primer-turno", http: first.http, durationMs: first.durationMs, session_id, intention: first.value.intencion, reply: first.value.respuesta_ia }));
  const second = await post("/api/chatExtractWithRespuestaIAHandler0", { session_id, user_message: "Tengo una reserva, quiero saber si está todo bien", respuesta_ia: first.value.respuesta_ia, simulation: true });
  if (second.http !== 200 || second.value.intencion !== "consulta_reserva_existente") throw new Error(`Segundo HANDLER0 HTTP ${second.http}`);
  console.log(JSON.stringify({ check: "HANDLER0-real-segundo-turno", http: second.http, durationMs: second.durationMs, sessionPreserved: true, previousReplyPassed: true, intention: second.value.intencion, reply: second.value.respuesta_ia }));
} catch (error) { console.error(JSON.stringify({ failed: true, error: error.message })); process.exitCode = 1; }
