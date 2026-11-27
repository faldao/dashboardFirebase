import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, cert, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const origin = process.argv[2] || 'https://viproomertest5.vercel.app';
if (!/^https:\/\/(?:viproomertest5\.vercel\.app|viproomer-chatbot-backend-[a-z0-9]+-faldaos-projects\.vercel\.app)$/u.test(origin)) throw new Error('Destino inesperado para la prueba.');
let app, session;
async function post(body) {
  if (process.argv[3] !== '--vercel-cli') {
    return fetch(`${origin}/api/chatExtractWithRespuestaIAHandler1`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(30000), body: JSON.stringify(body),
    });
  }
  // Vercel CLI supplies authenticated deployment protection bypass internally.
  // Neither its authentication state nor bypass headers enter the output.
  const cli = path.join(process.env.APPDATA, 'npm/node_modules/vercel/dist/index.js');
  const cwd = fileURLToPath(new URL('../.vercel/connected-reservation-handler1-chatbot-firestore-v1/', import.meta.url));
  const child = spawn(process.execPath, [cli, 'curl', '/api/chatExtractWithRespuestaIAHandler1', '--deployment', origin, '--', '--request', 'POST', '--header', 'Content-Type: application/json', '--data-binary', '@-', '--silent', '--show-error', '--max-time', '30', '--write-out', '\n__HANDLER1_STATUS__:%{http_code}'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const chunks = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  child.stderr.resume();
  child.stdin.end(JSON.stringify(body));
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  const output = Buffer.concat(chunks).toString('utf8');
  const match = /\n__HANDLER1_STATUS__:(\d{3})\s*$/u.exec(output);
  if (code !== 0 || !match) throw new Error('Falló la prueba autenticada de Vercel.');
  return { status: Number(match[1]), json: async () => JSON.parse(output.slice(0, match.index)) };
}
try {
  const account = JSON.parse(await readFile(new URL('../../Firebase/chatbot-viproomer-firebase-adminsdk-fbsvc-e1b69ab2a8.json', import.meta.url), 'utf8'));
  app = initializeApp({ credential: cert(account) }, 'smoke-handler1-prompts');
  const db = getFirestore(app);
  db.settings({ preferRest: true });
  const id = `handler1_prompt_smoke_${randomUUID()}`;
  session = db.collection('sesiones_temp').doc(id);
  await session.create({ idioma: 'es', simulation: true, timestamp_inicio: new Date() });
  const response = await post({ session_id: id, user_message: 'Estoy averiguando para alojarme; aún no tengo fechas, zona ni cantidad de personas.', respuesta_ia: '¿Qué necesitás para tu próxima estadía?', datos: {} });
  if (response.status !== 200) throw new Error(`HANDLER1 respondió HTTP ${response.status}.`);
  const body = await response.json();
  if (body.completo !== 0 || body.confirmado !== 0 || body.propiedades?.length !== 0 || typeof body.respuesta_ia !== 'string' || !body.respuesta_ia.trim() || body.respuesta !== body.respuesta_ia || Object.values(body.datos || {}).some(value => value != null)) throw new Error('La respuesta de prueba no cumple el contrato de recopilación.');
  const snapshot = await session.get();
  if (snapshot.data()?.modificar_ultimo_mensaje) throw new Error('La prueba activó una transición inesperada.');
  console.log(JSON.stringify({ check: 'handler1-live-prompts', http: response.status, completo: body.completo, confirmado: body.confirmado, respuesta: body.respuesta_ia, availability_not_queried: true }));
} catch (error) {
  console.error(/^HANDLER1 respondió HTTP|^La respuesta de prueba|^La prueba activó/u.test(error.message) ? error.message : 'No se pudo completar la prueba de HANDLER1.');
  process.exitCode = 1;
} finally {
  try { if (session) await session.delete(); }
  finally { if (app) await deleteApp(app); }
}
