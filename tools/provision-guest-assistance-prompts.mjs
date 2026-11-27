import { readFileSync } from "node:fs";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { DEFAULT_GUEST_ASSISTANCE_PROMPTS } from "../lib/guest-assistance/prompts.mjs";
import { ensureGuestAssistancePromptCatalog } from "../lib/studio/guest-assistance-catalog.mjs";

let app;
const timeout = setTimeout(() => { console.error("La preparación de prompts excedió el tiempo máximo."); process.exit(2); }, 30000);
try {
  const account = JSON.parse(readFileSync(new URL("../../Firebase/chatbot-viproomer-firebase-adminsdk-fbsvc-e1b69ab2a8.json", import.meta.url), "utf8"));
  app = initializeApp({ credential: cert(account) }, "guest-assistance-prompt-catalog");
  const firestore = getFirestore(app);
  firestore.settings({ preferRest: true });
  const ids = await ensureGuestAssistancePromptCatalog(firestore, DEFAULT_GUEST_ASSISTANCE_PROMPTS);
  console.log(JSON.stringify({ collection: "configuracion_prompts_IA", prompt_ids: ids, policy: "create_only_preserve_edits_and_history" }));
} catch {
  console.error("No se pudo preparar el catálogo de prompts de asistencia.");
  process.exitCode = 1;
} finally {
  if (app) await deleteApp(app);
  clearTimeout(timeout);
}
