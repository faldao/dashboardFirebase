// Reconstruct the source of the active Studio deployment and overlay only reservation-search changes.
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(workspace, ".vercel", "isolated-reservation-studio");
const project = "prj_FAyc9o5prviXp5ak8Rtk3Y5Vnrxz";
const team = "team_qf3gZN6oPIhmaN124D4JBLUa";
const productionAlias = "dashboard-firebase-wine.vercel.app";
const cli = path.join(process.env.APPDATA, "npm", "node_modules", "vercel", "dist", "index.js");
const overlays = [
  "api/studio-http.mjs",
  "lib/studio/http-api-secrets.mjs",
  "lib/studio/reservation-identification-flow.mjs",
  "src/studio/FlowsPage.jsx",
  "lib/studio/flow-preview.mjs",
  "src/studio/FlowStepEditor.jsx",
  "src/studio/FlowPreview.jsx",
];
const sha1 = (bytes) => createHash("sha1").update(bytes).digest("hex");

async function api(route) {
  if (!/^\/(?:v4\/aliases\/|v6\/deployments|v7\/deployments\/)/u.test(route)) throw new Error("API route not permitted.");
  const child = spawn(process.execPath, [cli, "api", route, "--raw"], {
    cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  const chunks = [];
  child.stdout.on("data", (chunk) => chunks.push(chunk));
  child.stderr.resume();
  const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  if (code !== 0) throw new Error("No se pudo consultar el inventario de fuentes de Studio.");
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function flatten(nodes, prefix = "") {
  return (nodes || []).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (relative.includes("..") || path.isAbsolute(relative) || /(?:^|\/)\.env(?:\.|$)/u.test(relative)) {
      throw new Error("Ruta no permitida en el inventario de fuentes.");
    }
    if (entry.type === "directory") return flatten(entry.children, relative);
    if (entry.type !== "file" || !/^[a-f0-9]{40}$/u.test(entry.uid)) throw new Error("Inventario inesperado.");
    return [{ relative, uid: entry.uid }];
  });
}

async function write(relative, bytes) {
  const destination = path.resolve(target, relative);
  if (!destination.startsWith(target + path.sep)) throw new Error("Destino fuera del paquete aislado.");
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, bytes, { flag: "wx" });
}

async function local(relative) {
  try { return await fs.readFile(path.resolve(workspace, relative)); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

try {
  if (process.argv[2] !== "--prepare") throw new Error("Usá --prepare para crear el paquete aislado.");
  try { await fs.access(target); throw new Error("El paquete ya existe; no se sobrescribe."); }
  catch (error) { if (error.code !== "ENOENT") throw error; }

  const [alias, recent] = await Promise.all([
    api(`/v4/aliases/${productionAlias}?teamId=${team}`),
    api(`/v6/deployments?projectId=${project}&teamId=${team}&target=production&state=READY&limit=5`),
  ]);
  const deployment = alias.deployment?.id || alias.deploymentId;
  if (typeof deployment !== "string" || !/^dpl_[A-Za-z0-9]+$/u.test(deployment)) throw new Error("No se pudo identificar la producción activa.");
  if (alias.projectId && alias.projectId !== project) throw new Error("El alias de producción pertenece a otro proyecto.");
  const recentIds = (recent.deployments || []).map(({ uid }) => uid);
  if (!recentIds.includes(deployment)) throw new Error("La producción activa no coincide con las últimas publicaciones READY; verificar antes de preparar.");

  const inventory = await api(`/v6/deployments/${deployment}/files?teamId=${team}`);
  const baseline = flatten(inventory.find((entry) => entry.name === "src")?.children);
  if (baseline.length < 25 || !baseline.some(({ relative }) => relative === "package.json")) throw new Error("Inventario de Studio incompleto.");
  const baselinePaths = new Set(baseline.map(({ relative }) => relative));
  const overlayPaths = new Set(overlays);
  const manifest = [];
  const recovered = [];
  const replacements = [];

  // Read every allowed source before creating a package. Never request env files or deployment environment values.
  for (const entry of baseline) {
    let bytes = await local(entry.relative);
    if (overlayPaths.has(entry.relative)) {
      if (!bytes) throw new Error(`Falta el archivo autorizado: ${entry.relative}`);
      const current = sha1(bytes);
      if (current !== entry.uid) replacements.push({ path: entry.relative, productionSha1: entry.uid, sha1: current });
    } else if (!bytes || sha1(bytes) !== entry.uid) {
      const original = await api(`/v7/deployments/${deployment}/files/${entry.uid}?teamId=${team}`);
      const base64 = original.dataB64 ?? original.data;
      if (typeof base64 !== "string") throw new Error(`Fuente original no disponible: ${entry.relative}`);
      bytes = Buffer.from(base64, "base64");
      if (sha1(bytes) !== entry.uid) throw new Error(`Hash de producción inválido: ${entry.relative}`);
      recovered.push(entry.relative);
    }
    if (!overlayPaths.has(entry.relative) && sha1(bytes) !== entry.uid) throw new Error(`Cambió un archivo fuera de alcance: ${entry.relative}`);
    manifest.push({ ...entry, bytes });
  }

  const additions = [];
  for (const relative of overlays.filter((relative) => !baselinePaths.has(relative))) {
    const bytes = await local(relative);
    if (!bytes) throw new Error(`Falta la adición autorizada: ${relative}`);
    additions.push({ path: relative, sha1: sha1(bytes) });
    manifest.push({ relative, bytes });
  }

  for (const file of manifest) await write(file.relative, file.bytes);
  await write(".vercel/project.json", Buffer.from(JSON.stringify({ projectId: project, orgId: team }) + "\n"));
  const report = {
    baselineDeployment: deployment, productionAlias, projectId: project,
    verifiedProductionFiles: baseline.length, recoveredFromProduction: recovered,
    replacements, additions,
    hashes: manifest.map(({ relative, bytes }) => ({ path: relative, sha1: sha1(bytes) })),
  };
  await fs.writeFile(path.join(workspace, ".vercel", "reservation-studio-deployment-manifest.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ package: target, baselineDeployment: deployment, verifiedProductionFiles: baseline.length,
    recoveredFromProduction: recovered, replacements, additions }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
