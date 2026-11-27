// Temporary read-only inspection: the only document read is the HANDLER0 prompt.
import { readFileSync } from "node:fs";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const timeout = setTimeout(() => {
  console.error(JSON.stringify({ error: "La lectura del prompt excedió 20 segundos." }));
  process.exit(2);
}, 20_000);

let app;
try {
  const credentialPath = new URL("../../Firebase/chatbot-viproomer-firebase-adminsdk-fbsvc-e1b69ab2a8.json", import.meta.url);
  const account = JSON.parse(readFileSync(credentialPath, "utf8"));
  app = initializeApp({ credential: cert(account) }, "read-only-handler0-prompt");
  const store = getFirestore(app);
  store.settings({ preferRest: true });
  const snapshot = await store.collection("configuracion_prompts_IA").doc("HANDLER0").get();
  const data = snapshot.data();
  const prompt = Object.fromEntries([
    "tipo_prompt", "rol_principal", "texto", "reglas_particulares", "reglas_salida", "manejo_excepciones",
  ].filter((key) => data && Object.hasOwn(data, key)).map((key) => [key, data[key]]));
  console.log(JSON.stringify({ document: "configuracion_prompts_IA/HANDLER0", exists: snapshot.exists, prompt }, null, 2));
} catch (error) {
  // Never print error payloads or credential contents.
  console.error(JSON.stringify({ error: "No se pudo leer el prompt HANDLER0.", code: error.code, causeCode: error.cause?.code }));
  process.exitCode = 1;
} finally {
  if (app) await deleteApp(app);
  clearTimeout(timeout);
}
