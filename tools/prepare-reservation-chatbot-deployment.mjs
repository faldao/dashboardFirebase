// Reconstruct the last production Chatbot source and add only reservation identification.
// Vercel reads are limited to deployment metadata, file inventory and original source files.
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backend = path.join(path.dirname(workspace), "ViproomerChatbotBackend");
const staging = path.join(workspace, ".integration-staging", "chatbot");
const target = path.join(workspace, ".vercel", "isolated-reservation-chatbot");
const manifestPath = path.join(workspace, ".vercel", "reservation-chatbot-deployment-manifest.json");
const projectId = "prj_jB3HNQQLS5iS3A5vKoNh7mxhNfm0";
const teamId = "team_qf3gZN6oPIhmaN124D4JBLUa";
const cli = path.join(process.env.APPDATA, "npm", "node_modules", "vercel", "dist", "index.js");
const additions = [
  "api/identifyReservation.js",
  "lib/reservation-identification/endpoint.mjs",
  "lib/reservation-identification/prompt.mjs",
  "lib/reservation-identification/runtime.mjs",
  "lib/reservation-identification/service.mjs",
];
const sha1 = (bytes) => createHash("sha1").update(bytes).digest("hex");

function validateSourcePath(relative) {
  if (!relative || relative.includes("\\") || relative.includes(":") || relative.split("/").some((part) => part === ".." || part === "." || !part) || path.isAbsolute(relative)) throw new Error("Ruta inesperada en el inventario de fuentes.");
  if (/(?:^|\/)\.env(?:\.|$)/iu.test(relative) || /(?:^|\/)(?:credentials?|secrets?|service[-_]?account(?:key)?|firebase[-_]?adminsdk[^/]*)\.(?:json|txt|ya?ml)$/iu.test(relative) || /\.(?:pem|key|p12|pfx)$/iu.test(relative)) throw new Error(`Archivo de entorno o credenciales excluido: ${relative}`);
  return relative;
}

async function api(route) {
  // Do not surface CLI stderr or full JSON responses: metadata may contain unrelated details.
  const child = spawn(process.execPath, [cli, "api", route, "--raw"], { cwd: backend, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const chunks = [];
  child.stdout.on("data", (chunk) => chunks.push(chunk));
  child.stderr.resume();
  const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  if (code !== 0) throw new Error("No se pudo leer el inventario o archivo fuente de Vercel.");
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function files(nodes, prefix = "") {
  return (nodes || []).flatMap((entry) => {
    const relative = validateSourcePath(prefix ? `${prefix}/${entry.name}` : entry.name);
    if (entry.type === "directory") return files(entry.children, relative);
    if (entry.type !== "file" || !/^[a-f0-9]{40}$/u.test(entry.uid)) throw new Error("Inventario de archivos inesperado.");
    return [{ relative, uid: entry.uid }];
  });
}

async function requireAbsent(location) {
  try { await fs.access(location); } catch (error) { if (error.code === "ENOENT") return; throw error; }
  throw new Error("El paquete o manifiesto ya existe; no se sobrescribe.");
}

async function write(relative, bytes) {
  const destination = path.resolve(target, validateSourcePath(relative));
  if (!destination.startsWith(target + path.sep)) throw new Error("Destino fuera del paquete aislado.");
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, bytes, { flag: "wx" });
}

try {
  const mode = process.argv[2];
  if (!["--inspect", "--prepare"].includes(mode)) throw new Error("Usá --inspect para listar fuentes o --prepare para crear el paquete aislado.");
  if (mode === "--prepare") { await requireAbsent(target); await requireAbsent(manifestPath); }
  const listing = await api(`/v6/deployments?projectId=${projectId}&target=production&limit=1&teamId=${teamId}`);
  const deployment = listing.deployments?.[0];
  if (!deployment?.uid || !deployment?.url || (deployment.state || deployment.readyState) !== "READY") throw new Error("No se encontró un último deployment de producción listo.");
  const deploymentId = deployment.uid;
  const inventory = await api(`/v6/deployments/${deploymentId}/files?teamId=${teamId}`);
  const baseline = files(inventory.find((entry) => entry.name === "src")?.children);
  if (baseline.length < 10 || new Set(baseline.map((entry) => entry.relative)).size !== baseline.length) throw new Error("Inventario de fuentes incompleto o duplicado.");
  if (mode === "--inspect") {
    console.log(JSON.stringify({ deployment: deploymentId, url: deployment.url, sourceCount: baseline.length, sources: baseline.map((entry) => entry.relative) }, null, 2));
  } else {
    const sourceFiles = [];
    const recoveredFromProduction = [];
    // Verify all source bytes before creating any package files. Never copy changed local files.
    for (const entry of baseline) {
      let bytes;
      try { bytes = await fs.readFile(path.resolve(backend, entry.relative)); } catch (error) { if (error.code !== "ENOENT") throw error; }
      if (!bytes || sha1(bytes) !== entry.uid) {
        const original = await api(`/v7/deployments/${deploymentId}/files/${entry.uid}?teamId=${teamId}`);
        if (typeof original.data !== "string") throw new Error(`No se pudo recuperar la fuente original: ${entry.relative}`);
        bytes = Buffer.from(original.data, "base64");
        if (sha1(bytes) !== entry.uid) throw new Error(`El contenido no coincide con producción: ${entry.relative}`);
        recoveredFromProduction.push(entry.relative);
      }
      sourceFiles.push({ ...entry, bytes });
    }
    if (!baseline.some((entry) => entry.relative === "lib/firebaseAdmin.js")) throw new Error("La dependencia Firebase Admin no existe en producción.");
    const addedFiles = [];
    for (const relative of additions) {
      if (baseline.some((entry) => entry.relative === relative)) throw new Error(`Una adición reemplazaría una fuente existente: ${relative}`);
      addedFiles.push({ relative, bytes: await fs.readFile(path.resolve(staging, relative)) });
    }
    if (!baseline.some((entry) => entry.relative === "lib/openai-model.mjs")) {
      const relative = "lib/openai-model.mjs";
      addedFiles.push({ relative, bytes: await fs.readFile(path.join(backend, relative)) });
    }
    for (const entry of [...sourceFiles, ...addedFiles]) await write(entry.relative, entry.bytes);
    await write(".vercel/project.json", Buffer.from(JSON.stringify({ projectId, orgId: teamId })));
    const hashes = [...sourceFiles.map(({ relative, uid }) => ({ path: relative, sha1: uid })), ...addedFiles.map(({ relative, bytes }) => ({ path: relative, sha1: sha1(bytes) }))];
    for (const entry of hashes) {
      if (sha1(await fs.readFile(path.join(target, entry.path))) !== entry.sha1) throw new Error("La verificación final del paquete no coincide.");
    }
    const report = {
      projectId, teamId, baselineDeployment: deploymentId, baselineUrl: deployment.url,
      verifiedProductionFiles: baseline.length, recoveredFromProduction,
      replacements: [], additions: addedFiles.map((entry) => entry.relative), hashes,
    };
    await fs.writeFile(manifestPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    console.log(JSON.stringify({ package: target, manifest: manifestPath, baselineDeployment: deploymentId, baselineUrl: deployment.url, verifiedProductionFiles: baseline.length, recoveredFromProduction, replacements: [], additions: report.additions }, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
