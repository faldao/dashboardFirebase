# Desarrollo en Agent Studio

El módulo `/desarrollo` usa la aplicación React/Vite existente, endpoints Node de Vercel, el operador Firebase habilitado y Firestore. No requiere abrir otro editor. Los prompts y endpoints de reservas existentes conservan sus contratos.

## Arquitectura

- `openai@7.65.0`: Agents API beta encapsulada en `lib/development/providers`. Sesión self_hosted, directorio `/vercel/sandbox/project`, executor oficial `codex exec-server`, URL de conexión exacta devuelta por OpenAI. No Codex SDK ni App Server.
- `@vercel/sandbox@5.0.0`: un sandbox persistente con nombre estable por tarea. `get({resume:false})` inspecciona; `get({resume:true})` reanuda. `stop()` conserva archivos y detiene procesos. Al reanudar se comprueban/reinician executor y preview.
- `@vercel/queue@0.11.0`: operaciones durables y consumidor privado `api/development-worker.mjs`, trigger queue/v2beta. Cada fase se confirma en Firestore antes de avanzar. Sin promesas abandonadas al cerrar una petición. Los reintentos usan operación UUID, cursor y mutex persistente por tarea.
- Firestore: tareas cifradas AES-256-GCM en partes, operaciones cifradas y eventos persistentes en colecciones `studio_development_*`. Reglas excluyen acceso desde SDK cliente, incluso con autenticación anónima. Sólo el backend comprueba propietario y allowlist en cada acceso.
- CodeMirror 6 se carga únicamente al abrir Código. Editor e IA usan los mismos archivos. Las ediciones manuales requieren revisión de tarea y hash de archivo, y se bloquean durante operaciones incompatibles.
- GitHub API conserva commits en la rama propia `codex/desarrollo-<id>` sin instalar credenciales Git en el sandbox. El repositorio público actual se descarga sin credenciales y fijando el SHA inicial. No se reinicia desde main al continuar.
- Vercel REST API crea despliegues por el SHA elegido. Se comparan árbol Git, revisión verificada y versión guardada. Producción exige `confirm:true` desde Publicar; la IA no recibe el token de despliegue.

## Preparación

1. Usar Node **22.19 o posterior de la rama 22**. Instalar `npm ci` con el lockfile incluido.
2. Guardar primero el código actual revisado en el repositorio. El remoto original es anterior a parte de los cambios locales; no usarlo como si contuviera esta implementación. Seleccionar `DEVELOPMENT_BASE_BRANCH` con el código real del módulo, su launcher y sus pruebas. Una rama de base preparada se registra en los artefactos de entrega, si la conexión Git lo permite.
3. Configurar en Vercel las variables de `.env.example` con credenciales **de desarrollo** para validar. Mantener los secretos exclusivamente en el backend. Reutilizar el operador Firebase y la clave de cifrado existentes. La allowlist de operadores es la autorización administrativa actual.
   Para probar el panel alojado en Vercel, `VITE_STUDIO_FIREBASE_CONFIG` acepta un JSON público con exactamente `apiKey`, `projectId`, `authDomain`, `appId` y `storageBucket` de un proyecto Firebase de pruebas distinto del productivo. La cuenta privada del backend debe corresponder a ese proyecto y su operador estar habilitado. Aplicar también `rules/chatbot.firestore.rules` a ese proyecto de prueba para proteger las colecciones privadas. El build rechaza JSON secreto o una identidad Firebase productiva. Sin ese JSON, el preview permanece en modo emuladores y muestra el faltante para ingresar; no conecta por defecto con producción. Los previews de tareas dentro de Sandbox siguen usando siempre sus emuladores. Después de configurar variables en Vercel, crear un nuevo despliegue para aplicarlas.
4. Habilitar Vercel Queues en el proyecto y publicar la configuración de trigger privada. OIDC autentica el SDK de Queues. No hay ejecución falsa si falta acceso a Queues.
5. Aprovisionar una **environment key separada** de Agents API, mismo proyecto/organización/usuario o service account de la sesión. El aprovisionador la entrega únicamente al proceso executor como `CODEX_API_KEY`; la clave principal queda fuera de la VM. Configurar un modelo disponible para esa cuenta.
6. El executor alpha documentado al 27/11/2026 resuelve a `0.174.0-alpha.8`. Se fija explícitamente; comprobar acceso/compatibilidad de `codex exec-server` antes de habilitar cuentas reales.
7. El preview usa **Java 21** para Auth, Firestore y Storage emulados. Si no está instalado, prepara automáticamente el JRE oficial Eclipse Temurin fijado en `tools/development-java.mjs`, verifica SHA256 y lo instala en la caché privada del sandbox, sin sudo ni cambios del sistema. `firebase-tools@15.37.0` está fijado en devDependencies. El launcher informa el faltante y no muestra listo si el proceso falla. Se recomienda un snapshot probado con Java21 y los paquetes preinstalados para reducir el tiempo de inicio.

El diagnóstico distingue configuración presente de conexión verificada. Los nombres faltantes aparecen sin valores. No se extraen claves de archivos de autenticación de CLI ni se entregan claves productivas al agente.

## Uso

1. Abrir Agentes → **Desarrollo** e ingresar como operador habilitado.
2. Crear una tarea con título e instrucción. Se fijan repositorio, rama base y commit inicial; la rama y los archivos se conservan al continuar.
3. Conversar con la IA. Ver progreso y mensajes; abrir Cambios para el diff real. Detener solicita la cancelación al proveedor y espera su reconciliación antes de liberar el código.
4. Revisar Código o editar manualmente cuando la IA esté detenida. Un cambio invalida las verificaciones anteriores.
5. Ejecutar Verificar. Se detectan scripts reales del checkout. Este proyecto tiene `npm test` y `npm run build`; **Tipos y Lint: No configurada** hasta que el repositorio incorpore esos scripts. Los logs indican comando, salida, código de terminación y árbol verificado.
6. Iniciar preview. Ejecuta Vite y endpoints reales junto con emuladores en `demo-agent-studio`; nunca carga una cuenta Firebase productiva. Usuario de prueba: `desarrollo@agent-studio.test`, contraseña `StudioPreview123!`, válida sólo en ese emulador. La URL usa acceso efímero de hasta30min. Si el navegador bloquea cookies particionadas del iframe, abrir en otra pestaña.
7. Guardar versión Git, crear despliegue de prueba y revisar su URL y estado Vercel. Sólo se informa listo con `READY` del proveedor. Publicar requiere elegir el commit guardado y verificado y escribir PUBLICAR. Cambios concurrentes en la base deben estar integrados antes de publicar.

## Recuperación y límites

Una recarga recupera la tarea privada, cursor, sesión, turnos, elementos persistidos y operaciones pendientes. SSE transporta eventos guardados en ventanas finitas; la interfaz vuelve a consultar el estado y no supone que el stream repita eventos perdidos. Terminar el turno no equivale a aprobar build/tests. Una respuesta incierta al crear sesión se reconcilia por metadata y **no crea otra sesión a ciegas**.

Cada operación tiene duración máxima configurable (20min por defecto). La inactividad (5min) crea un resguardo Git si hay cambios pendientes y suspende el sandbox, conservando su sistema de archivos. La persistencia del sandbox no conserva procesos y tiene retención limitada; las versiones Git sobreviven independientemente. La cuota del plan limita cada sesión (máximo45min en Hobby en esta configuración). Un fallo al consultar el proveedor mantiene el bloqueo mientras el agente puede seguir modificando archivos.

Los comandos se ejecutan en el sandbox; recibos bajo `.git/studio-jobs` evitan duplicar un comando al reintentar. Logs limitados muestran explícitamente truncamiento. Archivos reservados, secretos, rutas fuera del workspace y enlaces simbólicos se rechazan. El export de cambios admite hasta12MB y archivos de hasta4MB; el editor manual admite1MB.

No se usan webhooks para la coordinación inicial: el consumidor durable consulta las sesiones y turnos, evitando configuración adicional de firmas. `studio_development_webhooks` queda reservado y privado para una futura integración.

## Validación

Pruebas automatizadas: contratos de SDK oficiales, propietario de tareas, deduplicación, cancelación real emitida desde worker, reconexión con mutex, árbol Git, SHA y destino correctos, errores de proveedores, edición posterior a verificación, cliente SSE/CAS, UI renderizada en escritorio/celular y medios con Sharp real. Los mocks se usan sólo en pruebas automatizadas.

El recorrido externo completo requiere OpenAI Agents habilitado, environment key, modelo, Sandbox, GitHub Contents:write y Vercel/Queues configurados. Una compilación y pruebas locales no prueban esos permisos. Los artefactos de entrega registran exactamente las sondas y despliegues de preview efectuados y los pasos externos pendientes.

Validación real de esta entrega (27/11/2026): aprovisionamiento mediante el SDK oficial de Sandbox, checkout del repositorio, `npm ci`, arranque de Java21 y Firebase emulado, ingreso del operador, escritura/lectura cifrada de un agente y `/desarrollo` con HTTP200. Al detener el servidor, suspender/reanudar el mismo sandbox y arrancarlo nuevamente, se recuperaron la identidad y los datos. Los recursos temporales se eliminaron después de comprobarlos. El host permitido por Vite es el dominio exacto devuelto por Sandbox; los datos de los emuladores y su clave local se conservan fuera del checkout. Git y los despliegues de preview se probaron con las conexiones CLI autorizadas. No se ejecutó un turno real de OpenAI: faltan la clave principal, la environment key separada y un modelo habilitado. Tampoco se probó el circuito completo desde el panel alojado con sus credenciales de backend; el diagnóstico mantiene esos faltantes visibles.

Referencias contrastadas: [Agents API](https://developers.openai.com/api/docs/guides/agents-api/overview), [self_hosted](https://developers.openai.com/api/docs/guides/agents-api/environments/self-hosted), [Vercel](https://developers.openai.com/api/docs/guides/agents-api/environments/providers/vercel), [sesiones](https://developers.openai.com/api/docs/guides/agents-api/sessions), [eventos](https://developers.openai.com/api/docs/guides/agents-api/sessions/events), [ciclo de vida](https://developers.openai.com/api/docs/guides/agents-api/environments/lifecycle), [Sandbox SDK](https://vercel.com/docs/sandbox/sdk/javascript), [Queues SDK](https://vercel.com/docs/queues/sdk), [Vercel deployments](https://vercel.com/docs/rest-api/deployments/create-a-new-deployment), [CodeMirror](https://codemirror.net/).
