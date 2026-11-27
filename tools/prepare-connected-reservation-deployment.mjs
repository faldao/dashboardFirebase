// Prepare a source snapshot of the active release plus an explicit, reviewed set of changes.
// No environment values or credential files are downloaded.
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const projects = path.dirname(workspace);
const plans = {
  'whatsapp-inbox-chatbot': { root: path.join(projects, 'ViproomerChatbotBackend'), alias: 'viproomertest5.vercel.app', files: [
    'api/whatsappWebhook.mjs', 'api/whatsappConversations.mjs',
    'lib/whatsapp-inbox/store.mjs', 'lib/whatsapp-inbox/service.mjs', 'lib/whatsapp-inbox/runtime.mjs', 'lib/whatsapp-inbox/endpoint.mjs',
    'lib/knowledge/runtime.mjs', 'lib/knowledge/whatsapp-delivery.mjs', 'lib/knowledge/host-clarification.mjs', 'lib/knowledge/outbox.mjs',
  ] },
  'whatsapp-inbox-studio': { root: workspace, alias: 'dashboard-firebase-wine.vercel.app', files: [
    'api/conversations.mjs', 'src/main.jsx', 'src/studio/StudioShell.jsx',
    'src/studio/ConversationsPage.jsx', 'src/studio/conversations.css', 'vercel.json',
    'lib/studio/simulation-conversations.mjs',
  ] },
  'consultas-final-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-consultas-diagnostico-chatbot-20261122-v3'),
    changeManifest:path.join(workspace,'.integration-staging/temas-consultas-20261122/publicacion-backend-final.json'),filesFromManifest:true},
  'consultas-final-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-consultas-manual-hosts-20261122-v3'),
    changeManifest:path.join(workspace,'.integration-staging/temas-consultas-20261122/hosts/publicacion-hosts-delta4.json'),filesFromManifest:true},
  'consultas-manual-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-consultas-temas-hosts-20261122-v1'),
    changeManifest:path.join(workspace,'.integration-staging/temas-consultas-20261122/hosts/publicacion-hosts-delta3.json'),filesFromManifest:true},
  'consultas-diagnostico-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-consultas-pendientes-chatbot-20261122-v2'),
    changeManifest:path.join(workspace,'.integration-staging/temas-consultas-20261122/publicacion-backend-v3-diagnostico.json'),filesFromManifest:true},
  'consultas-pendientes-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-consultas-temas-chatbot-20261122-v1'),
    changeManifest:path.join(workspace,'.integration-staging/temas-consultas-20261122/publicacion-backend-v2.json'),filesFromManifest:true},
  'consultas-temas-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-conocimiento-herencia-hosts-20261122-v2'),
    changeManifest:path.join(workspace,'.integration-staging/temas-consultas-20261122/publicacion-hosts.json'),filesFromManifest:true},
  'consultas-temas-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-modificar-cierre-chatbot-20261121-v6'),
    changeManifest:path.join(workspace,'.integration-staging/temas-consultas-20261122/publicacion-backend.json'),filesFromManifest:true},
  'consultas-temas-studio': {root:workspace,alias:'dashboard-firebase-wine.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-ajustes-studio-20261121-v2'),
    changeManifest:path.join(workspace,'.integration-staging/temas-consultas-20261122/publicacion-studio.json'),filesFromManifest:true},
  'conocimiento-herencia-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-conocimiento-unificacion-hosts-20261122-v1'),
    changeManifest:path.join(workspace,'.integration-staging/areluquen-unificacion-20261122/catalog-ancestor-fix/publicacion-hosts.json'),filesFromManifest:true},
  'conocimiento-unificacion-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-conocimiento-nueva-respuesta-hosts-20261122-v1'),
    changeManifest:path.join(workspace,'.integration-staging/areluquen-unificacion-20261122/catalog-alias-fix/publicacion-hosts.json'),filesFromManifest:true},
  'conocimiento-nueva-respuesta-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-conocimiento-paginas-hosts-20261121-v6'),
    changeManifest:path.join(workspace,'.integration-staging/nueva-respuesta-null-20261122/publicacion-hosts.json'),filesFromManifest:true},
  'conocimiento-paginas-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-conocimiento-asociaciones-hosts-20261121-v5'),
    changeManifest:path.join(workspace,'.integration-staging/hosts-conocimiento-ui-20261121/publicacion-paginas-hosts.json'),filesFromManifest:true},
  'conocimiento-asociaciones-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-conocimiento-faq-filtro-hosts-20261121-v4'),
    changeManifest:path.join(workspace,'.integration-staging/hosts-conocimiento-ui-20261121/publicacion-asociaciones-hosts.json'),filesFromManifest:true},
  'conocimiento-faq-filtro-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-conocimiento-modal-hosts-20261121-v3'),
    changeManifest:path.join(workspace,'.integration-staging/hosts-conocimiento-ui-20261121/publicacion-filtro-hosts.json'),filesFromManifest:true},
  'conocimiento-modal-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-conocimiento-carga-hosts-20261121-v2'),
    changeManifest:path.join(workspace,'.integration-staging/hosts-conocimiento-ui-20261121/publicacion-modal-hosts.json'),filesFromManifest:true},
  'conocimiento-carga-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-conocimiento-ui-hosts-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/hosts-conocimiento-ui-20261121/publicacion-carga-hosts.json'),filesFromManifest:true},
  'conocimiento-ui-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-ajustes-hosts-20261121-v2'),
    changeManifest:path.join(workspace,'.integration-staging/hosts-conocimiento-ui-20261121/publicacion-hosts.json'),filesFromManifest:true},
  'remediacion-modificar-cierre-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-modificar-chatbot-20261121-v5'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-modificar-v6.json'),filesFromManifest:true},
  'remediacion-modificar-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-final-chatbot-20261121-v4'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-modificar-final.json'),filesFromManifest:true},
  'remediacion-ajustes-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-hosts-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-hosts-v2.json'),filesFromManifest:true},
  'remediacion-final-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-ajustes-chatbot-20261121-v2'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-backend-final.json'),filesFromManifest:true},
  'remediacion-cierre-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-ajustes-chatbot-20261121-v2'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-backend-v3.json'),filesFromManifest:true},
  'remediacion-ajustes-studio': {root:workspace,alias:'dashboard-firebase-wine.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-studio-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-studio-v2.json'),filesFromManifest:true},
  'remediacion-ajustes-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-remediacion-chatbot-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-backend-v2.json'),filesFromManifest:true},
  'remediacion-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-fechas-propuesta-chatbot-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-ViproomerChatbotBackend.json'),filesFromManifest:true},
  'remediacion-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-ota-unidades-hosts-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-dashboard-hosts.json'),filesFromManifest:true},
  'remediacion-studio': {root:workspace,alias:'dashboard-firebase-wine.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-simulador-temporal-studio-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/remediacion-integral-20261121/publicacion-studio.json'),filesFromManifest:true},
  'simulador-temporal-studio': {root:workspace,alias:'dashboard-firebase-wine.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-alojado-studio-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/simulador-acceso-temporal-20261121/manifest-publicacion.json'),files:[
      'api/studio-http.mjs','lib/studio/simulator-test-access.mjs',
    ]},
  'fechas-propuesta-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-ota-unidades-chatbot-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/fechas-propuesta-20261121/manifest-integracion.json'),files:[
      'lib/conversacion-simple/buscar-service.mjs','lib/conversacion-simple/buscar-prompts.mjs','lib/reservation-identification/weekday-date.mjs',
    ]},
  'ota-unidades-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-alojado-chatbot-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/control-ia/correccion-alojado/ota-unidades/manifest-publicacion-backend.json'),files:[
      'lib/conversacion-simple/service.mjs','lib/conversacion-simple/buscar-service.mjs',
    ]},
  'ota-unidades-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-consultas-ajuste-hosts-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/control-ia/correccion-alojado/ota-unidades/manifest-publicacion-hosts.json'),files:[
      'lib/integrations/reservation-guest.js','lib/integrations/reservation-ota.js',
    ]},
  'alojado-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-discrecion-chatbot-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/control-ia/correccion-alojado/manifest-publicacion-chatbot.json'),files:[
      'lib/conversacion-simple/service.mjs','lib/conversacion-simple/prompts.mjs','lib/conversacion-simple/buscar-prompts.mjs',
    ]},
  'alojado-studio': {root:workspace,alias:'dashboard-firebase-wine.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-correcciones-studio-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/control-ia/correccion-alojado/manifest-publicacion-studio.json'),files:[
      'lib/studio/simple-conversation-flows.mjs','lib/studio/mobile-runtime-compatibility.mjs',
    ]},
  'discrecion-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-consultas-continuidad-chatbot-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/discrecion-20261121/manifest-publicacion.json'),files:[
      'lib/conversacion-simple/prompts.mjs','lib/conversacion-simple/buscar-prompts.mjs','lib/conversacion-simple/futuro-prompts.mjs','lib/conversacion-simple/consultas-prompts.mjs',
    ]},
  'consultas-continuidad-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-consultas-ajuste-chatbot-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/correcciones-consultas-20261121/manifest-publicacion-chatbot.json'),files:[
      'lib/conversacion-simple/consultas-service.mjs',
    ]},
  'consultas-ajuste-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-libertad-chatbot-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/correcciones-consultas-20261121/manifest-publicacion-chatbot.json'),files:[
      'lib/conversacion-simple/consultas-service.mjs','lib/conversacion-simple/consultas-prompts.mjs',
      'lib/conversacion-simple/prompts.mjs','lib/conversacion-simple/buscar-prompts.mjs',
    ]},
  'consultas-ajuste-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',
    baselineCopies:path.join(workspace,'.vercel/connected-reservation-libertad-hosts-20261121-v1'),
    changeManifest:path.join(workspace,'.integration-staging/correcciones-consultas-20261121/manifest-publicacion-hosts.json'),files:[
      'lib/integrations/knowledge-language.js',
    ]},
  'libertad-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',files:[
    'lib/conversacion-simple/service.mjs','lib/conversacion-simple/prompts.mjs',
    'lib/conversacion-simple/buscar-service.mjs','lib/conversacion-simple/buscar-prompts.mjs','lib/conversacion-simple/buscar-runtime.mjs',
    'lib/conversacion-simple/futuro-service.mjs','lib/conversacion-simple/futuro-prompts.mjs','lib/conversacion-simple/futuro-runtime.mjs',
    'lib/conversacion-simple/consultas-service.mjs','lib/conversacion-simple/consultas-prompts.mjs','lib/conversacion-simple/consultas-runtime.mjs',
    'lib/conversacion-simple/respuesta-verificada.mjs','lib/conversacion-simple/runtime.mjs','lib/conversacion-simple/memoria-conversacion.mjs',
  ]},
  'libertad-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',files:[
    'lib/integrations/guest-knowledge.js','lib/integrations/guest-knowledge-model.js','lib/integrations/knowledge-language.js',
  ]},
  'correcciones-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',files:[
    'lib/conversacion-simple/consultas-service.mjs','lib/conversacion-simple/consultas-prompts.mjs','lib/conversacion-simple/respuesta-verificada.mjs',
    'lib/conversacion-simple/buscar-service.mjs','lib/conversacion-simple/buscar-prompts.mjs',
    'lib/conversacion-simple/service.mjs','lib/conversacion-simple/prompts.mjs',
  ]},
  'correcciones-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',files:[
    'lib/integrations/guest-knowledge.js','lib/integrations/compound-knowledge-question.js',
  ]},
  'correcciones-studio': {root:workspace,alias:'dashboard-firebase-wine.vercel.app',files:[
    'lib/studio/simple-conversation-flows.mjs','lib/studio/mobile-runtime-compatibility.mjs',
  ]},
  'consultas-simple-hosts': {root:path.join(projects,'dashboard-hosts'),alias:'dashboard-hosts.vercel.app',files:[
    'lib/integrations/guest-knowledge.js',
  ]},
  'consultas-simple-chatbot': {root:path.join(projects,'ViproomerChatbotBackend'),alias:'viproomertest5.vercel.app',files:[
    'api/consultas.js','api/consultasNovedades.js','api/consultasRespuestaPrueba.js','api/whatsappWebhook.mjs',
    'lib/conversacion-simple/consultas-service.mjs','lib/conversacion-simple/consultas-prompts.mjs','lib/conversacion-simple/consultas-runtime.mjs',
    'lib/conversacion-simple/service.mjs','lib/conversacion-simple/runtime.mjs','lib/conversacion-simple/futuro-service.mjs','lib/conversacion-simple/futuro-prompts.mjs',
    'lib/knowledge/outbox.mjs','lib/knowledge/runtime.mjs','lib/knowledge/test-answer.mjs','lib/knowledge/whatsapp-delivery.mjs','lib/knowledge/whatsapp-session-binding.mjs',
    'lib/whatsapp-reservations/reservation-turn.mjs',
  ]},
  'consultas-simple-studio': {root:workspace,alias:'dashboard-firebase-wine.vercel.app',files:[
    'api/studio-http.mjs','lib/studio/mobile-consultas-request.mjs','lib/studio/simple-conversation-flows.mjs','lib/studio/mobile-tests.mjs','lib/studio/mobile-test-payload.mjs',
    'lib/studio/mobile-runtime-compatibility.mjs','lib/studio/flow-preview.mjs','src/studio/HttpBackend.jsx',
    'src/studio/MobileSimulator.jsx','src/studio/useFlowSimulation.js','src/studio/FlowsPage.jsx',
  ]},
  'resumen-reserva-hosts': { root: path.join(projects, 'dashboard-hosts'), alias: 'dashboard-hosts.vercel.app', files: [
    'lib/integrations/reservation-guest.js',
  ] },
  'resumen-reserva-chatbot': { root: path.join(projects, 'ViproomerChatbotBackend'), alias: 'viproomertest5.vercel.app', files: [
    'lib/conversacion-simple/buscar-service.mjs', 'lib/conversacion-simple/buscar-prompts.mjs',
    'lib/conversacion-simple/service.mjs', 'lib/reservation-identification/weekday-date.mjs',
  ] },
  'reserva-futura-chatbot': { root: path.join(projects, 'ViproomerChatbotBackend'), alias: 'viproomertest5.vercel.app', files: [
    'api/reservaFutura.js', 'lib/conversacion-simple/futuro-service.mjs', 'lib/conversacion-simple/futuro-prompts.mjs',
    'lib/conversacion-simple/futuro-runtime.mjs', 'lib/conversacion-simple/buscar-service.mjs',
    'lib/conversacion-simple/buscar-prompts.mjs', 'lib/conversacion-simple/service.mjs', 'lib/conversacion-simple/runtime.mjs',
    'lib/conversacion-simple/prompts.mjs',
  ] },
  'reserva-futura-studio': { root: workspace, alias: 'dashboard-firebase-wine.vercel.app', files: [
    'lib/studio/simple-conversation-flows.mjs', 'lib/studio/mobile-tests.mjs', 'lib/studio/visible-conversation-history.mjs',
    'src/studio/MobileSimulator.jsx', 'src/studio/FlowsPage.jsx', 'src/studio/store.js', 'api/studio-http.mjs',
  ] },
  'busqueda-simple-chatbot': { root: path.join(projects, 'ViproomerChatbotBackend'), alias: 'viproomertest5.vercel.app', files: [
    'api/buscarReserva.js', 'lib/conversacion-simple/buscar-service.mjs', 'lib/conversacion-simple/buscar-prompts.mjs',
    'lib/conversacion-simple/buscar-runtime.mjs', 'lib/conversacion-simple/service.mjs',
    'lib/conversacion-simple/prompts.mjs', 'lib/conversacion-simple/runtime.mjs', 'vercel.json',
  ] },
  'busqueda-simple-hosts': { root: path.join(projects, 'dashboard-hosts'), alias: 'dashboard-hosts.vercel.app', files: [
    'lib/integrations/reservation-guest.js',
  ] },
  'busqueda-simple-studio': { root: workspace, alias: 'dashboard-firebase-wine.vercel.app', files: [
    'lib/studio/simple-conversation-flows.mjs', 'lib/studio/mobile-tests.mjs', 'lib/studio/http-api.mjs', 'lib/studio/flow-preview.mjs',
    'src/studio/MobileSimulator.jsx', 'src/studio/useFlowSimulation.js', 'src/studio/FlowsPage.jsx',
    'src/studio/store.js', 'api/studio-http.mjs', 'vercel.json',
  ] },
  'telefono-prueba-studio': { root: workspace, alias: 'dashboard-firebase-wine.vercel.app', files: [
    'lib/studio/simulation-context.mjs', 'lib/studio/flow-preview.mjs',
    'src/studio/MobileSimulator.jsx', 'src/studio/useFlowSimulation.js',
  ] },
  'contacto-heredado-chatbot': { root: path.join(projects, 'ViproomerChatbotBackend'), alias: 'viproomertest5.vercel.app', files: [
    'lib/conversacion-simple/service.mjs', 'lib/conversacion-simple/prompts.mjs',
  ] },
  'reinicio-simple-chatbot': { root: path.join(projects, 'ViproomerChatbotBackend'), alias: 'viproomertest5.vercel.app', files: [
    'api/inicioConversacion.js', 'api/datosUsuario.js', 'lib/conversacion-simple/service.mjs',
    'lib/conversacion-simple/runtime.mjs', 'lib/conversacion-simple/prompts.mjs', 'lib/conversacion-simple/endpoint.mjs', 'vercel.json',
  ] },
  'reinicio-simple-studio': { root: workspace, alias: 'dashboard-firebase-wine.vercel.app', files: [
    '.vercelignore', 'api/studio-http.mjs', 'lib/studio/resguardos.mjs', 'lib/studio/simple-conversation-flows.mjs',
    'lib/studio/conversation-baseline.mjs', 'lib/studio/mobile-tests.mjs', 'src/studio/flow-storage.js',
    'src/studio/HttpBackend.jsx', 'src/studio/FlowsPage.jsx', 'src/studio/MobileSimulator.jsx',
    'src/studio/ResguardosPanel.jsx', 'src/studio/resguardos.css', 'src/studio/store.js',
  ] },
  "resguardo-chatbot-base": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [] },
  "resguardo-studio-base": { root: workspace, alias: "dashboard-firebase-wine.vercel.app", files: [] },
  "resguardo-hosts-base": { root: path.join(projects, "dashboard-hosts"), alias: "dashboard-hosts.vercel.app", files: [] },
  "browser-checkin-contact-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/reservation-identification/contact-preferences.mjs", "lib/reservation-identification/guest-service.mjs",
    "lib/guest-assistance/catalog-checkin.mjs", "lib/guest-assistance/service.mjs",
  ] },
  "reservation-near-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/reservation-identification/weekday-date.mjs", "lib/reservation-identification/name-confirmation.mjs",
    "lib/reservation-identification/service.mjs", "lib/guest-assistance/service.mjs",
  ] },
  "reservation-near-hosts": { root: path.join(projects, "dashboard-hosts"), alias: "dashboard-hosts.vercel.app", files: [
    "lib/integrations/reservation-name-match.js", "lib/integrations/reservation-search.js", "lib/integrations/wubook-reservation-read.js",
  ] },
  "guest-profile-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "api/chatExtractWithRespuestaIAHandler0.js", "lib/openaiUtils.js", "lib/conversation/guest-profile.mjs", "lib/conversation/variable-snapshot.mjs",
    "lib/guest-assistance/conversation.mjs", "lib/guest-assistance/reservation-context.mjs", "lib/guest-assistance/service.mjs", "lib/guest-assistance/runtime.mjs",
    "lib/reservation-identification/service.mjs", "lib/reservation-identification/runtime.mjs", "lib/reservation-identification/guest-service.mjs",
    "lib/reservation-identification/guest-runtime.mjs", "lib/reservation-identification/contact-preferences.mjs",
  ] },
  "guest-profile-hosts": { root: path.join(projects, "dashboard-hosts"), alias: "dashboard-hosts.vercel.app", files: [
    "lib/integrations/reservation-guest.js", "lib/integrations/guest-contact.js",
  ] },
  "guest-profile-studio": { root: workspace, alias: "dashboard-firebase-wine.vercel.app", files: [
    "lib/studio/guest-profile-flow.mjs", "lib/studio/workspace-migrations.mjs", "lib/studio/mobile-default.mjs", "lib/studio/mobile-tests.mjs",
  ] },
  "handler1-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app",
    baselineCopies: path.join(workspace, ".integration-staging/handler1-firestore-v1/originals"),
    changeManifest: path.join(workspace, ".integration-staging/handler1-firestore-v1/manifest.json"), files: [
      "api/chatExtractWithRespuestaIAHandler1.js", "lib/firestoreUtils.js",
      "lib/handler1/contract.mjs", "lib/handler1/runtime.mjs", "lib/handler1/endpoint.mjs",
    ] },
  "conversation-scope-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/guest-assistance/model.mjs", "lib/guest-assistance/service.mjs",
    "lib/guest-assistance/reservation-context.mjs", "lib/guest-assistance/catalog-checkin.mjs",
  ] },
  "department-faq-hosts": { root: path.join(projects, "dashboard-hosts"), alias: "dashboard-hosts.vercel.app", files: [
    "lib/integrations/guest-assistance-public.js",
  ] },
  "department-faq-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/guest-assistance/model.mjs",
  ] },
  "manuals-hosts": { root: path.join(projects, "dashboard-hosts"), alias: "dashboard-hosts.vercel.app", files: [
    "lib/integrations/guest-manual-documents.js", "lib/integrations/guest-assistance.js",
    "lib/integrations/guest-knowledge-model.js", "lib/integrations/guest-knowledge.js", "lib/integrations/manual-question-match.js", "src/pages/GuestKnowledgePage.jsx",
  ] },
  "manuals-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/guest-assistance/manual-documents.mjs", "lib/guest-assistance/service.mjs",
  ] },
  "reservation-bare-day-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/reservation-identification/weekday-date.mjs",
  ] },
  "identification-handoff-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/guest-assistance/service.mjs", "lib/guest-assistance/prompts.mjs",
  ] },
  "identification-handoff-studio": { root: workspace, alias: "dashboard-firebase-wine.vercel.app", files: [
    "lib/guest-assistance/prompts.mjs",
  ] },
  "prompt-completeness-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/guest-assistance/names.mjs", "lib/guest-assistance/conversation.mjs", "lib/guest-assistance/conversation-contract.mjs",
    "lib/guest-assistance/prompts.mjs", "lib/guest-assistance/service.mjs",
    "lib/reservation-identification/weekday-date.mjs", "lib/reservation-identification/service.mjs", "lib/reservation-identification/prompt.mjs", "lib/reservation-identification/runtime.mjs",
  ] },
  "prompt-completeness-studio": { root: workspace, alias: "dashboard-firebase-wine.vercel.app", files: [
    "lib/guest-assistance/conversation-contract.mjs", "lib/guest-assistance/prompts.mjs",
  ] },
  "weekday-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/reservation-identification/weekday-date.mjs", "lib/reservation-identification/service.mjs",
    "lib/reservation-identification/runtime.mjs", "lib/reservation-identification/prompt.mjs", "lib/guest-assistance/service.mjs", "lib/guest-assistance/model.mjs",
  ] },
  "auxiliary-hosts": { root: path.join(projects, "dashboard-hosts"), alias: "dashboard-hosts.vercel.app", files: [
    "lib/integrations/wubook-room-inventory.js", "lib/integrations/wubook-reservation-read.js", "lib/integrations/reservation-search.js",
  ] },
  "continuity-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "api/chatExtractWithRespuestaIAHandler0.js", "lib/openaiUtils.js",
    "lib/guest-assistance/conversation-contract.mjs", "lib/guest-assistance/conversation.mjs",
    "lib/guest-assistance/service.mjs", "lib/guest-assistance/prompts.mjs", "lib/guest-assistance/endpoint.mjs", "lib/guest-assistance/model.mjs",
    "lib/reservation-identification/service.mjs",
  ] },
  "continuity-studio": { root: workspace, alias: "dashboard-firebase-wine.vercel.app", files: [
    "api/studio-http.mjs", "lib/studio/conversation-http.mjs", "lib/studio/mobile-tests.mjs",
    "lib/studio/flow-preview.mjs", "lib/studio/flow-http.mjs", "src/studio/FlowResources.jsx",
    "lib/guest-assistance/prompts.mjs", "lib/guest-assistance/conversation-contract.mjs",
  ] },
  "knowledge-hosts": { root: path.join(projects, "dashboard-hosts"), alias: "dashboard-hosts.vercel.app", files: [
    "api/admin/guest-knowledge.js", "api/integrations/knowledge.js", "lib/integrations/guest-knowledge.js",
    "lib/integrations/guest-knowledge-model.js", "lib/integrations/guest-knowledge-handler.js", "lib/integrations/guest-assistance.js",
    "src/App.jsx", "src/pages/DashboardPage.jsx", "src/pages/GuestKnowledgePage.jsx", "src/pages/GuestKnowledgePage.css",
  ] },
  "knowledge-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "api/whatsappWebhook.mjs", "lib/guest-assistance/constants.mjs", "lib/guest-assistance/model.mjs", "lib/guest-assistance/prompts.mjs",
    "lib/guest-assistance/service.mjs", "lib/guest-assistance/runtime.mjs", "lib/knowledge/client.mjs", "lib/knowledge/outbox.mjs",
    "lib/knowledge/host-turn.mjs", "lib/knowledge/runtime.mjs", "lib/knowledge/whatsapp-delivery.mjs",
  ] },
  "knowledge-studio": { root: workspace, alias: "dashboard-firebase-wine.vercel.app", files: [
    "lib/studio/mobile-tests.mjs", "lib/guest-assistance/constants.mjs", "lib/guest-assistance/prompts.mjs",
  ] },
  "simulation-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "lib/guest-assistance/endpoint.mjs", "lib/guest-assistance/runtime.mjs", "lib/guest-assistance/service.mjs",
    "lib/reservation-identification/endpoint.mjs", "lib/reservation-identification/runtime.mjs", "lib/reservation-identification/guest-service.mjs",
  ] },
  "mobile-studio": { root: workspace, alias: "dashboard-firebase-wine.vercel.app", files: [
    "api/studio-http.mjs", "lib/studio/mobile-tests.mjs", "lib/studio/mobile-default.mjs", "lib/studio/mobile-test-payload.mjs",
    "index.html", "src/main.jsx", "src/studio/HttpBackend.jsx", "src/studio/FlowPreview.jsx", "src/studio/useFlowSimulation.js",
    "src/studio/MobileSimulator.jsx", "src/studio/mobile-simulator.css", "src/studio/FlowsPage.jsx",
  ] },
  "assistance-hosts": { root: path.join(projects, "dashboard-hosts"), alias: "dashboard-hosts.vercel.app", files: [
    "api/integrations/guest-assistance.js", "api/admin/guest-assistance-requests.js",
    "lib/integrations/guest-assistance-auth.js", "lib/integrations/guest-assistance-handler.js",
    "lib/integrations/guest-assistance-public.js", "lib/integrations/guest-assistance-requests-admin.js", "lib/integrations/guest-assistance.js",
    "src/App.jsx", "src/pages/DashboardPage.jsx", "src/pages/GuestAssistanceRequestsPage.jsx", "src/pages/GuestAssistanceRequestsPage.css",
  ] },
  "assistance-chatbot": { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "api/guestAssistance.js", "api/chatExtractWithRespuestaIAHandler0.js",
    "lib/guest-assistance/constants.mjs", "lib/guest-assistance/model.mjs", "lib/guest-assistance/prompts.mjs",
    "lib/guest-assistance/service.mjs", "lib/guest-assistance/runtime.mjs", "lib/guest-assistance/endpoint.mjs",
    "lib/reservation-identification/prompt.mjs", "lib/reservation-identification/runtime.mjs", "lib/reservation-identification/service.mjs",
  ] },
  "assistance-studio": { root: workspace, alias: "dashboard-firebase-wine.vercel.app", files: [
    "api/studio-http.mjs", "lib/guest-assistance/constants.mjs", "lib/guest-assistance/prompts.mjs",
    "lib/studio/guest-assistance-catalog.mjs", "lib/studio/guest-assistance-flows.mjs", "lib/studio/workspace-migrations.mjs",
    "lib/studio/flow-preview.mjs", "lib/studio/flow-http.mjs", "src/studio/FlowPreview.jsx", "src/studio/FlowStepEditor.jsx",
    "src/studio/FlowsPage.jsx", "src/studio/HttpBackend.jsx", "src/studio/store.js",
  ] },
  handler0: { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "api/chatExtractWithRespuestaIAHandler0.js",
  ] },
  hosts: { root: path.join(projects, "dashboard-hosts"), alias: "dashboard-hosts.vercel.app", files: [
    "api/integrations/reservation-guest.js", "lib/integrations/guest-contact.js", "lib/integrations/reservation-guest.js",
    "lib/integrations/reservation-guest-handler.js", "lib/integrations/reservation-search.js", "lib/importProcessShared.js", "api/enrichWubookData.js",
  ] },
  chatbot: { root: path.join(projects, "ViproomerChatbotBackend"), alias: "viproomertest5.vercel.app", files: [
    "api/reservationGuest.js", "lib/reservation-identification/contacts.mjs", "lib/reservation-identification/endpoint.mjs",
    "lib/reservation-identification/guest-runtime.mjs", "lib/reservation-identification/guest-service.mjs",
    "lib/reservation-identification/prompt.mjs", "lib/reservation-identification/runtime.mjs", "lib/reservation-identification/service.mjs",
  ] },
  studio: { root: workspace, alias: "dashboard-firebase-wine.vercel.app", files: [
    "lib/studio/osvaldobot-reservations.mjs", "lib/studio/workspace-migrations.mjs", "lib/studio/reservation-identification-flow.mjs",
    "lib/studio/flow-http.mjs", "lib/studio/flow-model.mjs", "lib/studio/flow-preview.mjs",
    "src/studio/FlowStepEditor.jsx", "src/studio/FlowResources.jsx", "src/studio/flow-storage.js", "src/studio/FlowsPage.jsx",
  ] },
};
const name = process.argv[2];
const plan = plans[name];
const release = process.argv[3] || "";
if (release && !/^[a-z0-9][a-z0-9-]{0,60}$/u.test(release)) throw new Error("Identificador de paquete inválido.");
const packageName = `connected-reservation-${name}${release ? `-${release}` : ""}`;
const cli = path.join(process.env.APPDATA, "npm/node_modules/vercel/dist/index.js");
const sha1 = (bytes) => createHash("sha1").update(bytes).digest("hex");
function safe(relative) {
  if (!relative || relative.includes("..") || relative.includes("\\") || relative.includes(":") || path.isAbsolute(relative) ||
      /(?:^|\/)\.env(?:\.|$)|(?:^|\/)(?:credentials?|secrets?|service[-_]?account(?:key)?|firebase[-_]?adminsdk[^/]*)\.(?:json|txt|ya?ml)$|\.(?:pem|key|p12|pfx)$/iu.test(relative)) throw new Error("Ruta no permitida en el paquete.");
  return relative;
}
async function api(route) {
  if (!/^\/(?:v4\/aliases\/|v6\/deployments\/|v7\/deployments\/)/u.test(route)) throw new Error("Ruta de API no permitida.");
  const child = spawn(process.execPath, [cli, "api", route, "--raw"], { cwd: plan.root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const chunks = []; child.stdout.on("data", (chunk) => chunks.push(chunk)); child.stderr.resume();
  const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  if (code !== 0) throw new Error("No se pudo verificar el inventario de producción.");
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function flatten(nodes, prefix = "") {
  return (nodes || []).flatMap((node) => {
    const relative = safe(prefix ? `${prefix}/${node.name}` : node.name);
    if (node.type === "directory") return flatten(node.children, relative);
    if (node.type !== "file" || !/^[a-f0-9]{40}$/u.test(node.uid)) throw new Error("Inventario inesperado.");
    return [{ path: relative, sha1: node.uid }];
  });
}
try {
  if (!plan) throw new Error(`Elegí ${Object.keys(plans).join(", ")}.`);
  const target = path.join(workspace, ".vercel", packageName);
  try { await fs.access(target); throw new Error("El paquete ya existe; no se sobrescribe."); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const metadata = JSON.parse(await fs.readFile(path.join(plan.root, ".vercel/project.json"), "utf8"));
  const alias = await api(`/v4/aliases/${plan.alias}?teamId=${metadata.orgId}`);
  if (alias.projectId !== metadata.projectId || !/^dpl_[A-Za-z0-9]+$/u.test(alias.deployment?.id || "")) throw new Error("La producción no coincide con el proyecto esperado.");
  const deployment = alias.deployment.id;
  const tree = await api(`/v6/deployments/${deployment}/files?teamId=${metadata.orgId}`);
  const baseline = flatten(tree.find((node) => node.name === "src")?.children);
  if (baseline.length < 20) throw new Error("Inventario de producción incompleto.");
  const expectedChanges = plan.changeManifest ? JSON.parse(await fs.readFile(plan.changeManifest, "utf8")).entries : null;
  const overrides = new Set(plan.filesFromManifest ? expectedChanges.map(entry=>entry.path) : plan.files);
  const collected = [], replacements = [], additions = [], recovered = [];
  for (const file of baseline) {
    let bytes;
    try { bytes = await fs.readFile(path.join(plan.root, file.path)); } catch (error) { if (error.code !== "ENOENT") throw error; }
    if (overrides.has(file.path)) {
      if (plan.baselineCopies) {
        const original = await fs.readFile(path.join(plan.baselineCopies, file.path));
        if (sha1(original) !== file.sha1) throw new Error(`La producción cambió respecto del respaldo de ${file.path}; prepará un nuevo paquete.`);
      }
      if (!bytes) throw new Error(`Falta el archivo autorizado ${file.path}.`);
      if (expectedChanges && createHash("sha256").update(bytes).digest("hex") !== expectedChanges.find(entry => entry.path === file.path)?.after_hash) throw new Error(`Otra sesión cambió ${file.path}; no se incluye en el paquete.`);
      if (sha1(bytes) !== file.sha1) replacements.push({ path: file.path, before: file.sha1, after: sha1(bytes) });
    } else if (!bytes || sha1(bytes) !== file.sha1) {
      const source = await api(`/v7/deployments/${deployment}/files/${file.sha1}?teamId=${metadata.orgId}`);
      bytes = Buffer.from(source.data, "base64");
      if (sha1(bytes) !== file.sha1) throw new Error(`No se pudo verificar ${file.path}.`);
      recovered.push(file.path);
    }
    collected.push({ path: file.path, bytes }); overrides.delete(file.path);
  }
  for (const relative of overrides) {
    safe(relative);
    const bytes = await fs.readFile(path.join(plan.root, relative));
    if (expectedChanges && createHash("sha256").update(bytes).digest("hex") !== expectedChanges.find(entry => entry.path === relative)?.after_hash) throw new Error(`Otra sesión cambió ${relative}; no se incluye en el paquete.`);
    collected.push({ path: relative, bytes }); additions.push(relative);
  }
  for (const file of collected) {
    const destination = path.resolve(target, file.path);
    if (!destination.startsWith(target + path.sep)) throw new Error("Destino inválido.");
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, file.bytes, { flag: "wx" });
  }
  await fs.mkdir(path.join(target, ".vercel"), { recursive: true });
  await fs.writeFile(path.join(target, ".vercel/project.json"), JSON.stringify(metadata), { flag: "wx" });
  const report = { project: name, baselineDeployment: deployment, verifiedProductionFiles: baseline.length, replacements, additions, recovered,
    hashes: collected.map((file) => ({ path: file.path, sha1: sha1(file.bytes) })) };
  await fs.writeFile(path.join(workspace, ".vercel", `${packageName}-manifest.json`), JSON.stringify(report, null, 2), { flag: "wx" });
  console.log(JSON.stringify({ project: name, package: target, verifiedProductionFiles: baseline.length, replacements: replacements.map(({ path }) => path), additions, recovered }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
