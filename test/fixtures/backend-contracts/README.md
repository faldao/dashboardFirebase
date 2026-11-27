# Contratos del backend

Estos siete archivos son instantáneas reales del backend usadas por las pruebas
aisladas de gateway firmado, aislamiento de prompts y conversaciones. No son un
backend de demostración ni acreditan el estado de un despliegue actual.

`provenance.json` registra el origen y SHA-256. Sólo se normalizan CRLF a LF para
que Git, Windows y Linux produzcan el mismo hash. No se modifican las sentencias
de las fuentes. Los tests existentes inyectan sus servicios en memoria y
transportes; las rutas de carga diferida del backend no se ejecutan. Las fuentes
de API se leen o se invocan con dependencias inyectadas; no se despliegan.

`npm test` comprueba la integridad de las instantáneas. Para contrastarlas con
otros checkouts explícitos, sin leer credenciales ni invocar servicios:

```sh
npm run test:contracts:drift -- --hosts-root ../dashboard-hosts --backend-root ../ViproomerChatbotBackend
```

Una fuente cambiada falla el contraste. Un checkout faltante devuelve
**No configurada** y código 2; ninguna de esas condiciones se declara aprobada.
Una actualización de contratos exige revisar origen, comportamiento y hashes.
