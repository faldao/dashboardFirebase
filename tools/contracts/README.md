# Contratos públicos de importación

Los importadores de este repositorio poseen sus validadores públicos. No cargan
un checkout de Hosts para preparar ni probar datos. La fuente inicial, su hash y
las transformaciones están en `provenance.json`.

- `catalog-amenities.mjs`: adaptador original de formas históricas del catálogo.
- `guest-assistance-public.mjs`: proyección pública original; cambia únicamente
  la ruta del adaptador anterior.
- `guest-knowledge-model.mjs`: nueve definiciones originales usadas por los
  importadores, con sus dependencias puras. Excluye servicios, consultas a bases,
  documentos privados y lógica ajena a la validación.

Los SHA se calculan con LF canónico para Windows y Linux. La prueba de integridad
falla al modificar una copia sin revisar su manifiesto. La comprobación opcional
`npm run test:contracts:drift -- --hosts-root RUTA --backend-root RUTA` contrasta
las fuentes actuales sin importarlas ni llamar a APIs. Un origen ausente informa
**No configurada**, código 2; un cambio informa fallo. Ninguna copia demuestra el
estado de producción ni reemplaza las integraciones de `test:workspace`.
