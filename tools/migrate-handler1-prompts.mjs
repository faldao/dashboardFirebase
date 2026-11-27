import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  HANDLER1_MIGRATION_POLICY, HANDLER1_MIGRATION_IDS, prepareHandler1PromptEntry,
  validateHandler1Plan, applyHandler1PromptEntry, verifyHandler1PromptEntry,
} from "../lib/studio/handler1-migration.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [action, release] = process.argv.slice(2);
if (!["--prepare", "--apply", "--verify"].includes(action) || !/^[a-z0-9][a-z0-9-]{1,60}$/u.test(release || "")) throw new Error("Usá --prepare|--apply|--verify y un ID de revisión.");
const planFile = path.join(root, ".integration-staging", `handler1-prompts-${release}.json`);
let app;
const timer = setTimeout(() => { console.error("La migración de prompts excedió 45 segundos."); process.exit(2); }, 45000);
try {
  const account = JSON.parse(await fs.readFile(path.resolve(root, "../Firebase/chatbot-viproomer-firebase-adminsdk-fbsvc-e1b69ab2a8.json"), "utf8"));
  app = initializeApp({ credential: cert(account) }, "migrate-handler1-prompts");
  const db = getFirestore(app);
  db.settings({ preferRest: true });
  const refs = HANDLER1_MIGRATION_IDS.map(id => db.collection("configuracion_prompts_IA").doc(id));
  if (action === "--prepare") {
    const snapshots = await db.getAll(...refs);
    const entries = snapshots.map((snapshot, index) => prepareHandler1PromptEntry(HANDLER1_MIGRATION_IDS[index], snapshot.exists ? snapshot.data() : null));
    const plan = validateHandler1Plan({ policy: HANDLER1_MIGRATION_POLICY, prepared_at: new Date().toISOString(), entries });
    await fs.mkdir(path.dirname(planFile), { recursive: true });
    await fs.writeFile(planFile, JSON.stringify(plan, null, 2) + "\n", { flag: "wx" });
    console.log(JSON.stringify({ action: "prepared", file: planFile, changes: entries.map(entry => ({ id: entry.id, created: !entry.before, from_revision: entry.expected_revision, to_revision: entry.expected_revision + 1 })) }));
  } else {
    const plan = validateHandler1Plan(JSON.parse(await fs.readFile(planFile, "utf8")));
    if (action === "--apply") {
      const updated = await db.runTransaction(async transaction => {
        const snapshots = await transaction.getAll(...refs);
        const changes = snapshots.map((snapshot, index) => applyHandler1PromptEntry(plan.entries[index], snapshot.exists ? snapshot.data() : null));
        changes.forEach((item, index) => { if (item.next) transaction.set(refs[index], item.next); });
        return changes.map(({ id, revision, unchanged }) => ({ id, revision, unchanged }));
      });
      console.log(JSON.stringify({ action: "applied", policy: HANDLER1_MIGRATION_POLICY, updated }));
    } else {
      const snapshots = await db.getAll(...refs);
      const verified = snapshots.map((snapshot, index) => verifyHandler1PromptEntry(plan.entries[index], snapshot.exists ? snapshot.data() : null));
      console.log(JSON.stringify({ action: "verified", verified }));
    }
  }
} catch (error) {
  // Firestore/auth errors can contain request details; surface only our bounded messages.
  const ownError = error?.message && /^(?:No se puede migrar |Plan de migración |Se eliminó |Otra sesión cambió |El documento |No coincide |Falta el respaldo |Historial inesperado )/u.test(error.message);
  console.error(ownError ? error.message : "No se pudo completar la migración de prompts de HANDLER1.");
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  if (app) await deleteApp(app);
}
