# Suites de pruebas

El runner usa Node y las dependencias ya instaladas del proyecto. No expande
globs mediante un shell ni importa los tests antes del preflight.

```sh
node tools/test-suites.mjs project
node tools/test-suites.mjs workspace
node tools/test-suites.mjs all
```

Sin argumento, ejecuta `project`. Un comando desconocido devuelve código 2.

## Project

Descubre todos los archivos `test/*.test.mjs` del primer nivel y excluye
únicamente los nueve contratos de workspace enumerados abajo. Los ejecuta
ordenados con `process.execPath --test`, desde la raíz del repositorio.

Antes de ejecutarlos, inspecciona los imports/re-exports literales, imports
dinámicos literales y referencias `new URL`. Rechaza referencias directas a
repositorios hermanos, `.integration-staging` o archivos fuera del proyecto.
No evalúa JavaScript ni sigue expresiones construidas dinámicamente. Este
control evita introducir otra dependencia local directa en la suite portable;
las pruebas de cada módulo siguen siendo responsables de sus contratos.
También revisa los helpers dentro de `test/` importados estáticamente, sin
importarlos. No recorre el código de aplicación ni herramientas CLI desde esos
helpers, y no ejecuta imports diferidos.

Un resultado aprobado de `project` sólo acredita esta suite. No significa que
los contratos contra los otros dos repositorios hayan sido ejecutados.

## Workspace

Conserva estos nueve archivos completos, sin omitir pruebas ni modificar
sus aserciones:

- `areluquen-manuals-connected.test.mjs`
- `consultas-simple-connected.test.mjs`
- `conversation-property-scope.test.mjs`
- `guest-checkin-without-unit-connected.test.mjs`
- `guest-profile-conversation-connected.test.mjs`
- `reservation-future-connected.test.mjs`
- `reservation-name-date-connected.test.mjs`
- `reservation-simple-connected.test.mjs`
- `simple-conversation-connected.test.mjs`

Requiere `../dashboard-hosts` y `../ViproomerChatbotBackend`. El preflight
comprueba ambos directorios, los nueve tests y los trece archivos de entrada
de esos repositorios declarados en `WORKSPACE_DEPENDENCIES` del runner.
No descarga ni crea dependencias y no consulta credenciales o servicios.

Si falta un directorio, test o archivo de entrada, devuelve JSON con
`status: "not_configured"`, `label: "No configurada"`, los paths faltantes y
código de salida **2**. No importa ni ejecuta esos tests, y no los informa como
omitidos o aprobados. Una falla posterior dentro de un contrato conserva el
código de salida del proceso de pruebas.

## All y resultados

`all` ejecuta `project` y después el preflight/ejecución de `workspace`, incluso
si la primera suite falla. Imprime el resultado de cada suite y un resumen
JSON con el alcance solicitado. Conserva el primer código de salida no cero.
Sólo informa `all` aprobado cuando ambas suites se ejecutaron y aprobaron.

Los códigos son 0 para aprobación, 2 para configuración incompleta o selección
inválida, y el código no cero del proceso Node cuando una suite falla. Un fallo
al iniciar el proceso devuelve 1. La salida de Node se conserva.

Las funciones `buildSuitePlan`, `scanProjectImports`, `preflightWorkspace` y
`runTestSuites` están exportadas para verificar descubrimiento, aislamiento,
preflight y propagación de fallas mediante fixtures sin ejecutar servicios.
