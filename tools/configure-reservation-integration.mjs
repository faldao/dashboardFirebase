// Configures only the two NEW integration secrets. Never downloads production environment variables.
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const projects = path.dirname(studio);
const statePath = path.join(studio, ".vercel", "reservation-integration-secrets.json");
const cliPath = path.join(process.env.APPDATA || "", "npm", "node_modules", "vercel", "dist", "index.js");
const hostsUrl = "https://dashboard-hosts.vercel.app/api/integrations/reservation-search";
const backendUrl = "https://viproomertest5.vercel.app";

async function state() {
  try { return JSON.parse(await fs.readFile(statePath, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    const created = { hostsToken: randomBytes(32).toString("hex"), identificationToken: randomBytes(32).toString("hex") };
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(statePath, JSON.stringify(created), { flag: "wx", mode: 0o600 });
    return created;
  }
}

async function configure(project, name, value) {
  const child = spawn(process.execPath, [cliPath, "env", "add", name, "production", "--sensitive", "--yes"], {
    cwd: project, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  // CLI output is deliberately not echoed: it must not leak a submitted secret.
  child.stdout.resume(); child.stderr.resume();
  child.stdin.on("error", () => {});
  child.stdin.end(value);
  const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  if (code !== 0) throw new Error(`No se pudo configurar ${name} en ${path.basename(project)}.`);
  console.log(JSON.stringify({ project: path.basename(project), configured: name }));
}

async function post(url, body, token) {
  const started = Date.now();
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000), redirect: "error", cache: "no-store",
  });
  const data = await response.json();
  return { http: response.status, durationMs: Date.now() - started, data };
}

async function verify(secrets) {
  const hostInput = { arrival_date: "2027-03-08", guest_name: "Jhonatan Perez Arango" };
  const denied = await post(hostsUrl, hostInput);
  if (denied.http !== 401) throw new Error(`Hosts no rechazó el acceso sin credencial: HTTP ${denied.http}.`);
  const hosts = await post(hostsUrl, hostInput, secrets.hostsToken);
  if (hosts.http !== 200 || !hosts.data.ok || hosts.data.status === "unavailable") throw new Error("La consulta de Hosts no está operativa.");
  console.log(JSON.stringify({ check: "hosts-search-all-properties", http: hosts.http, durationMs: hosts.durationMs,
    status: hosts.data.status, count: hosts.data.count, requires_channel_code: hosts.data.requires_channel_code }));
  const session_id = globalThis.crypto.randomUUID();
  const entry = await post(`${backendUrl}/api/entryPoint`, { session_id, user_message: "Hola, soy Mariela" });
  if (entry.http !== 200 || entry.data.session_id !== session_id) throw new Error("entryPoint no inicializó la sesión.");
  let datos = null, respuesta_ia = "";
  for (const user_message of ["Hola, soy Mariela", "La reserva está a nombre de Jhonatan Perez Arango", "Ingreso el 8 de marzo de 2027"]) {
    const result = await post(`${backendUrl}/api/identifyReservation`, { session_id, user_message, respuesta_ia, datos }, secrets.identificationToken);
    if (result.http !== 200 || result.data.session_id !== session_id || result.data.status === "unavailable") throw new Error(`Falló el turno de identificación: HTTP ${result.http}, ${result.data.status || "error"}.`);
    datos = result.data.datos; respuesta_ia = result.data.respuesta_ia;
    console.log(JSON.stringify({ check: "identification-turn", session_id, user_message, http: result.http,
      durationMs: result.durationMs, status: result.data.status, respuesta_ia, datos,
      reservation_id: result.data.reservation?.id || null, requires_channel_code: result.data.requires_channel_code }));
  }
}

try {
  const mode = process.argv[2];
  if (mode === "--cleanup") {
    await fs.unlink(statePath).catch((error) => { if (error.code !== "ENOENT") throw error; });
    console.log("Se eliminó el archivo temporal de las dos credenciales nuevas.");
  } else if (mode === "--configure") {
    const secrets = await state();
    await configure(path.join(projects, "dashboard-hosts"), "HOSTS_RESERVATION_SEARCH_TOKEN", secrets.hostsToken);
    await configure(path.join(projects, "ViproomerChatbotBackend"), "HOSTS_RESERVATION_SEARCH_TOKEN", secrets.hostsToken);
    await configure(path.join(projects, "ViproomerChatbotBackend"), "HOSTS_RESERVATION_SEARCH_URL", hostsUrl);
    await configure(path.join(projects, "ViproomerChatbotBackend"), "RESERVATION_IDENTIFICATION_TOKEN", secrets.identificationToken);
    await configure(studio, "RESERVATION_IDENTIFICATION_TOKEN", secrets.identificationToken);
  } else if (mode === "--verify") {
    const secrets = JSON.parse(await fs.readFile(statePath, "utf8"));
    await verify(secrets);
  } else throw new Error("Usá --configure, --verify o --cleanup.");
} catch (error) {
  // Errors must never include request headers, environment variable values or raw CLI output.
  console.error(error instanceof Error && !/token|secret|authorization|private_key/iu.test(error.message) ? error.message : "No se pudo completar la configuración o la prueba de integración.");
  process.exitCode = 1;
}
