# ViproomerAIAgentStudio

Panel React y Vite para cargar, importar y editar prompts de IA en Firestore. La biblioteca se abre en `/prompts`. Los enlaces históricos `/IAConfiguration?id=HANDLER0` siguen abriendo el prompt por ID.

Los prompts se guardan en `configuracion_prompts_IA`. El editor conserva los campos existentes, sincroniza `contexto` con `texto` para el backend y mantiene el historial y la papelera recuperable.

[Prompts de extracción, intención y conversación de HANDLER1](docs/handler1-prompts.md)

## Desarrollo local

```sh
npm install
npm run dev
npm test
npm run build
```

El proyecto de Vercel se llama `viproomer-ai-agent-studio` y conserva el dominio `dashboard-firebase-wine.vercel.app`.

## Solicitudes HTTP en Flujos

En un paso **Ejecutar API**, elegí **Solicitud HTTP** y vinculá una API existente o configurá una nueva. Las solicitudes genéricas están en **APIs** y las exclusivas en **APIs del flujo**. El editor y el simulador usan el backend para las pruebas reales. Los secretos se guardan en Firebase y el diseñador conserva la referencia a la credencial.

[Configuración del backend de solicitudes HTTP](docs/studio-http-backend.md)

## Prueba con tu WhatsApp personal

ViproomerChatbotBackend recibe los mensajes de Meta, lee los prompts de Firestore y llama a OpenAI. El callback del backend es `https://viproomertest5.vercel.app/api/whatsappWebhook.mjs`. Los secretos se configuran en el proyecto de Vercel `viproomer-chatbot-backend`.

La ruta `/api/whatsappWebhook` del panel reenvía las peticiones al backend. Permite consultar el estado desde el navegador y conserva la compatibilidad con el callback anterior.

Desde el número personal registrado en Meta, mandá `prueba` al número de prueba para comprobar la conexión. Después abrí un prompt, guardá los cambios y elegí **Probar en WhatsApp**. Mandá `prompt ID_DEL_PROMPT ¿Cómo me podés ayudar?` para probar la última versión guardada.

[Guía de WhatsApp Cloud API de Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started/)

## Conversaciones de WhatsApp

En `/conversaciones`, los operadores habilitados pueden consultar el historial del número empresarial, pausar o reanudar el bot y responder manualmente. El archivo comienza al activar la captura en el backend; los adjuntos conservan su referencia y no se descargan como archivos.

[Uso, almacenamiento y configuración de Conversaciones](docs/conversaciones-whatsapp.md)

## Desarrollo desde Agent Studio

En `/desarrollo`, los operadores habilitados pueden trabajar sobre tareas de código con IA, inspeccionar cambios, editar archivos, ejecutar verificaciones, abrir previews y guardar commits. La publicación exige una versión Git verificada y una acción explícita del operador.

[Configuración y uso de Desarrollo](docs/desarrollo.md) · [Variables necesarias](.env.example) · [Optimización de fotos del catálogo](docs/catalog-image-optimization.md)

