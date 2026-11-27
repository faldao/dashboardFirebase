// Build v2 from the exact v1 package already deployed, overlaying only the reviewed WuBook reader.
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hosts = path.join(path.dirname(workspace), "dashboard-hosts");
const stable = process.argv[2] === "--prepare-stable";
const final = stable || process.argv[2] === "--prepare-final";
const previous = path.join(workspace, ".vercel", stable ? "isolated-reservation-hosts-final" : final ? "isolated-reservation-hosts-live" : "isolated-reservation-hosts");
const target = path.join(workspace, ".vercel", stable ? "isolated-reservation-hosts-stable" : final ? "isolated-reservation-hosts-final" : "isolated-reservation-hosts-live");
const changed = stable ? ["lib/integrations/reservation-search.js"] : final ? ["lib/integrations/reservation-search.js", "lib/integrations/wubook-reservation-read.js"]
  : ["lib/integrations/reservation-search.js", "lib/integrations/reservation-search-handler.js"];
const added = final ? null : "lib/integrations/wubook-reservation-read.js";
const sha1 = (bytes) => createHash("sha1").update(bytes).digest("hex");
async function write(relative, bytes) {
  const destination = path.resolve(target, relative);
  if (!destination.startsWith(target + path.sep)) throw new Error("Destino inválido.");
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, bytes, { flag: "wx" });
}
try {
  if (!["--prepare", "--prepare-final", "--prepare-stable"].includes(process.argv[2])) throw new Error("Usá --prepare, --prepare-final o --prepare-stable.");
  try { await fs.access(target); throw new Error("El paquete ya existe."); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const baseline = JSON.parse(await fs.readFile(path.join(workspace, ".vercel", stable ? "reservation-hosts-final-deployment-manifest.json" : final ? "reservation-hosts-live-deployment-manifest.json" : "reservation-hosts-deployment-manifest.json"), "utf8"));
  if (baseline.hashes.length !== (final ? 98 : 97)) throw new Error("El paquete anterior está incompleto.");
  const verified = [];
  for (const file of baseline.hashes) {
    const bytes = await fs.readFile(path.join(previous, file.path));
    if (sha1(bytes) !== file.sha1) throw new Error(`Cambió el paquete desplegado: ${file.path}`);
    verified.push({ ...file, bytes });
  }
  const hashes = [];
  const replacements = [];
  for (const file of verified) {
    const bytes = changed.includes(file.path) ? await fs.readFile(path.join(hosts, file.path)) : file.bytes;
    await write(file.path, bytes);
    hashes.push({ path: file.path, sha1: sha1(bytes) });
    if (sha1(bytes) !== file.sha1) replacements.push({ path: file.path, previousSha1: file.sha1, sha1: sha1(bytes) });
  }
  if (added) {
    const helper = await fs.readFile(path.join(hosts, added));
    await write(added, helper); hashes.push({ path: added, sha1: sha1(helper) });
  }
  await write(".vercel/project.json", await fs.readFile(path.join(previous, ".vercel/project.json")));
  const manifest = { baselineDeployment: stable ? "dpl_A3kbSUZCPKELjzTbugyvoXTBFmQB" : final ? "dpl_DrFaV8DD3CHwGgcC2cGEhC5HSK2N" : "dpl_9S1UGJvvLpSu26TUDXUb5pms55sf", verifiedProductionFiles: verified.length,
    replacements, additions: added ? [added] : [], hashes };
  await fs.writeFile(path.join(workspace, ".vercel", stable ? "reservation-hosts-stable-deployment-manifest.json" : final ? "reservation-hosts-final-deployment-manifest.json" : "reservation-hosts-live-deployment-manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify({ package: target, verifiedProductionFiles: verified.length, replacements: replacements.map(({ path }) => path), additions: manifest.additions }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
