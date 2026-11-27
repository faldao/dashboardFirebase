// Reconstructs the active Hosts source snapshot and adds only the new reservation-search endpoint.
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hosts = path.join(path.dirname(workspace), "dashboard-hosts");
const target = path.join(workspace, ".vercel", "isolated-reservation-hosts");
const deployment = "dpl_2SMzkwmVwx9prSLwcK8kBKxbxsno";
const team = "team_qf3gZN6oPIhmaN124D4JBLUa";
const cli = path.join(process.env.APPDATA, "npm", "node_modules", "vercel", "dist", "index.js");
const additions = ["api/integrations/reservation-search.js", "lib/integrations/reservation-search.js", "lib/integrations/reservation-search-handler.js"];
const sha1 = (bytes) => createHash("sha1").update(bytes).digest("hex");

async function api(route) {
  const child = spawn(process.execPath, [cli, "api", route, "--raw"], { cwd: hosts, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const output = []; child.stdout.on("data", (chunk) => output.push(chunk)); child.stderr.resume();
  const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  if (code !== 0) throw new Error("No se pudo consultar el inventario de archivos de Hosts.");
  return JSON.parse(Buffer.concat(output).toString("utf8"));
}
function files(nodes, prefix = "") {
  return (nodes || []).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.type === "directory") return files(entry.children, relative);
    if (entry.type !== "file" || !/^[a-f0-9]{40}$/u.test(entry.uid)) throw new Error("Inventario inesperado.");
    if (relative.includes("..") || path.isAbsolute(relative) || /(?:^|\/)\.env(?:\.|$)/u.test(relative)) throw new Error("Ruta no permitida en el inventario.");
    return [{ relative, uid: entry.uid }];
  });
}
async function write(relative, bytes) {
  const destination = path.resolve(target, relative);
  if (!destination.startsWith(target + path.sep)) throw new Error("Destino inválido.");
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, bytes, { flag: "wx" });
}

try {
  if (process.argv[2] !== "--prepare") throw new Error("Usá --prepare para crear el paquete aislado.");
  try { await fs.access(target); throw new Error("El paquete ya existe; no se sobrescribe."); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const inventory = await api(`/v6/deployments/${deployment}/files?teamId=${team}`);
  const baseline = files(inventory.find((entry) => entry.name === "src")?.children);
  if (baseline.length < 30) throw new Error("El inventario está incompleto.");
  const manifest = [];
  // Validate every local source file against production BEFORE creating the package.
  for (const entry of baseline) {
    let bytes = await fs.readFile(path.resolve(hosts, entry.relative));
    if (sha1(bytes) !== entry.uid) {
      if (entry.relative !== ".vercelignore") throw new Error(`El archivo local difiere de producción: ${entry.relative}`);
      const original = await api(`/v7/deployments/${deployment}/files/${entry.uid}?teamId=${team}`);
      bytes = Buffer.from(original.data, "base64");
      if (sha1(bytes) !== entry.uid) throw new Error("No se pudo verificar el archivo de exclusiones original.");
    }
    manifest.push({ ...entry, bytes });
  }
  for (const file of manifest) await write(file.relative, file.bytes);
  for (const relative of additions) {
    if (baseline.some((file) => file.relative === relative)) throw new Error("Una adición reemplazaría un archivo existente.");
    await write(relative, await fs.readFile(path.resolve(hosts, relative)));
  }
  await write(".vercel/project.json", await fs.readFile(path.join(hosts, ".vercel", "project.json")));
  const report = { baselineDeployment: deployment, verifiedProductionFiles: baseline.length, replacements: [], additions,
    hashes: [...manifest.map(({ relative, uid }) => ({ path: relative, sha1: uid })), ...await Promise.all(additions.map(async (relative) => ({ path: relative, sha1: sha1(await fs.readFile(path.join(target, relative))) })))] };
  await fs.writeFile(path.join(workspace, ".vercel", "reservation-hosts-deployment-manifest.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ package: target, baselineDeployment: deployment, verifiedProductionFiles: baseline.length, replacements: [], additions }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
