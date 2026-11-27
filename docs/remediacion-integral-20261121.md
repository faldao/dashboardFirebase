# Correcciones y pruebas de contraste — 21/11/2026

Este seguimiento conserva el resultado histórico de la [campaña de cuatro horas](campana-pruebas-4h-20261121.md). Sus 475 registros y 22 hallazgos al cierre no se recalculan como si estas correcciones hubieran existido durante la campaña. Las verificaciones posteriores se registran por separado.

Las correcciones están publicadas en Backend, Hosts y Agent Studio. Se conservaron los ensayos que fallaron y se repitieron sus mensajes después de corregir, con contrastes que comprueban los límites. La causa original del error transitorio C10 permanece sin demostrarse; su observabilidad sí se corrigió.

## Qué cambia

Se mantiene una llamada silenciosa y otra conversacional por handler. La IA interpreta el lenguaje del huésped; el código conserva la sesión, comprueba la identidad de la reserva y exige consentimiento visible para una solicitud de cambio. No se agregan etapas `resume` o `knowledge_resume`.

| Área | Corrección | Contraste que debe mantenerse |
| --- | --- | --- |
| Inicio y datos | «Tengo una reserva» alcanza para ir a identificarla. Nombre y fecha permiten buscar antes de pedir correo. Los contactos se revisan después del detalle. | Una consulta general o una reserva nueva conserva su ruta. No se da por confirmada una reserva sólo por confirmar contactos. |
| Fechas | Día incompleto propone la fecha válida más cercana de Buenos Aires. Se acepta una vez la propuesta vigente; se recupera el ingreso original de un rango o mensaje compuesto. | Salida, fecha nueva de un cambio, nacimiento, código y unidad no se convierten en ingreso. Las fechas imposibles requieren aclaración. |
| Confirmaciones | Una aceptación seguida de pregunta confirma el dato y conserva la nueva consulta. Una objeción sobre el resumen se puede retirar expresamente. | Un «sí» a otra pregunta, una negativa o una corrección no validan el resumen anterior. |
| Propiedad | «Buscá en todos» elimina el filtro y evita que una extracción histórica lo reponga. Urbana 440/460 muestra ambas opciones públicas. | Un cambio posterior explícito puede volver a seleccionar una propiedad; no se revelan contactos de candidatos. |
| Idioma | Preferencia de idioma persistente y respaldos coherentes; comprobación de fechas y personas en español e inglés. | Un texto contradictorio no se acepta sólo porque incluya metadatos correctos. |
| Otra reserva | Reserva futura deriva a Buscar para identificar el nuevo referente. Archiva el contexto anterior y limpia criterios de la reserva activa. | Preguntar por otra propiedad o por la salida de la reserva actual no cambia automáticamente el referente. No se mezclan Casa 6/6 personas con Studio 105/2 personas. |
| Consultas | Los hechos canónicos de reserva siguen disponibles; la referencia a una respuesta privada autorizada puede retomarla sin abrir otra consulta. | La excepción de un anfitrión no se comparte con otra reserva ni se convierte en información general. |
| Conocimiento | Recuperación temática independiente del nombre de propiedad/unidad. «Horno microondas» recupera el mismo tema. Publicación reusable exige evidencia de estabilidad. | Una excepción de esta estadía permanece privada. Una respuesta que nombra otra unidad requiere aclaración. |
| Cola y concurrencia | Capacidad del lote comprobada antes del envío. Asociaciones guardadas antes de despachar; operaciones idempotentes y seguimiento de preguntas por retomar. | Si la revisión de sesión falla, no se envía una consulta huérfana. Un reintento explícito no duplica el envío. |
| Retorno del anfitrión | Texto con unidad y referencia. Sin cita se admite sólo una correlación autorizada inequívoca; ante varias pendientes se pide aclaración. | No se usa simplemente la última consulta. Un número ajeno o una unidad incompatible no entrega ni publica la respuesta. |
| Entrega tardía | Identidad autorizada separada de la ventana de texto. Una plantilla requiere configuración y autorización explícita. | No se inventa una plantilla ni se usa un teléfono libre del contexto. No se afirma entrega si quedó pendiente. |
| Modificar o cancelar | Nuevo módulo con dos llamadas: comprende el pedido, muestra una confirmación específica, registra una solicitud para revisión y permite consultar su estado. | **No modifica ni cancela comercialmente WuBook.** Rechazo, corrección o «no reintentes» no registran una solicitud anterior. El código de operación estable evita duplicados. |
| Diagnóstico | Código seguro y correlación de errores conservados internamente. | No se muestran contactos, credenciales ni detalles técnicos al huésped. La causa original del fallo transitorio C10 sigue sin demostrarse. |

## Resguardos y publicación

Se conservaron fuentes anteriores con hashes, historial de prompts y el resguardo privado `remediacion-integral-20261121-8ca57b80d4a52436`. Las revisiones de prompts publicadas inicialmente son Inicio 4/6, Datos 6/7, Buscar 9/9, Reserva futura silencioso 4, Consultas 4/6 y Modificar 1/1. Reserva futura conversacional conserva su revisión anterior.

Publicación inicial verificada contra los paquetes preparados:

| Componente | Deployment | Fuentes comprobadas |
| --- | --- | ---: |
| Hosts | `dpl_3kTLPgSMvsNoVHiBCdcWXHaFdcE7` | 125 |
| Backend | `dpl_CZhX3Dw23D9L9pqrgKLxS8ZMskxb` | 100 |
| Studio | `dpl_EDMVrjSnynJ4Ztu2RUHjtsGu82Cx` | 81 |

Los snapshots móviles conocidos se adaptan en memoria. Las versiones guardadas no se sobrescriben. Los diseños personalizados se conservan con aviso; el editor ofrece actualizar los diseños reconocidos mediante el mecanismo de resguardo existente.

## Evidencia local y aceptación real

La primera tanda pasó 666 pruebas de Backend, 240 de Hosts y 343 de Studio. Son pruebas automatizadas, muchas con servicios simulados; no son conversaciones reales adicionales ni se suman a la campaña histórica.

La aceptación usa el mismo motor de Studio y sus APIs de producción, sesiones nuevas aisladas y las reservas reales de Ale y Diana en modo lectura. Las respuestas del anfitrión y las solicitudes de cambio se simulan. No se envían WhatsApp reales ni se modifican reservas.

Los primeros ensayos reales detectaron regresiones adicionales que se conservaron como evidencia:

- Elección anticipada de teléfono ignorada cuando la pregunta previa pedía correo.
- «Sí» acompañado de pregunta volvía a mostrar el resumen de reserva.
- Fecha completa en inglés no avanzaba pese a reconocerla en el texto visible.
- Snapshot antiguo sin `exampleKey` mantenía el destino provisional de modificación.
- Una respuesta de espera podía ofrecer continuar dos veces dentro de la misma burbuja.

Las correcciones y repeticiones de estos ensayos se detallan debajo. El bloqueo de una acción para recuperar una credencial de diagnóstico no es un fallo del producto: esa acción no se ejecutó. Las pruebas siguieron por el ejecutor autorizado de Studio, que mantiene las credenciales en el backend.

## Correcciones adicionales encontradas al repetir

| Caso observado con IA/API real | Causa comprobada o mecanismo reproducido | Corrección y contraste |
| --- | --- | --- |
| Elegir teléfono y dar correo en la misma respuesta repetía el teléfono. | El código admitía la selección sólo cuando la pregunta inmediatamente anterior era la elección de ese campo. | Selección específica con evidencia actual y detalle verificado, aunque esté respondiendo correo; «sí» o evidencia de otro campo no seleccionan un número. |
| «Sí, ¿a qué hora es el check-in?» repetía el resumen. | La aceptación mixta no avanzó en la ejecución real; el respaldo no separaba su cláusula afirmativa. No se recuperó el raw de IA, por lo que no se atribuye a un campo concreto del modelo. | Aceptación separada de la pregunta, ligada al resumen realmente mostrado y su huella; la consulta queda pendiente y atraviesa contactos. Negación/corrección no acepta. |
| Fecha completa inglesa reconocida en texto volvía a pedirse. | El parser de fecha literal y sus verificaciones cubrían principalmente meses españoles. | Meses ingleses y roles de ingreso; contraste «November 31» no se normaliza a diciembre y una corrección válida recupera la reserva. |
| El enlace antiguo conservaba el texto de modificaciones pendientes. | El snapshot no tenía `exampleKey`, aunque su paso era exactamente el original del sistema. | Compatibilidad por estructura íntegra de paso y variables, sin sobrescribir el snapshot. Mensaje, ruta, condiciones o color propios impiden esa sustitución automática. |
| Una espera ofrecía continuar dos veces. | El respaldo ya tenía una oferta y la composición añadía otra. | Una oferta en el respaldo; se conserva el texto válido de IA con o sin oferta propia. |
| «Me parece que esa no es mi unidad» repetía el mismo resumen. | Se reconocía principalmente una negación inicial; no se usaba la objeción declarativa con evidencia actual. | Reconocer objeción sobre el resumen vigente; una pregunta informativa sobre otra unidad no rechaza. La retractación conserva la misma reserva. |
| «Urbana 440» era propiedad desconocida. | El alias declarado `urbana440` no coincidía con la separación letra–número. | Normalizar esos límites de alias declarados. «Urbana Suites» sigue ambigua; 609, 44, 1440 e IDs internos no inventan propiedades. |
| Seguimiento del pedido de cancelación rebotaba Futura ↔ Consultas. | Futura no recibía la solicitud registrada; clasificaba seguimiento como consulta de conocimiento y Consultas lo devolvía. | Proyectar sólo el pedido ligado a la reserva activa y enrutar su seguimiento a Modificar. Preguntar políticas/costos sigue siendo consulta informativa. |
| Una aclaración del bot se enviaba al anfitrión. | Una intención genérica de preguntar podía convertirse en un pedido sin una pregunta concreta del huésped. | Decisión explícita de consulta concreta más evidencia de un mensaje del huésped; una aclaración propia no genera pedidos. Se conserva la pregunta concreta anterior a validar contactos. |
| El acuse podía decir que la reserva estaba confirmada. | Una rama sin hechos verificados no reutilizaba la protección de afirmaciones comerciales. | Compartir esa validación con los acuses y aclaraciones; no confundir identidad validada con confirmación comercial. |
| Repetir los mismos datos de un cambio pedía otra confirmación. | La lectura privada entre turnos comprobó datos 27/29/3→4 guardados, pero sin tipo de solicitud ni objetivo pendiente; el conversacional mostraba una propuesta que el código todavía no podía aceptar. La comparación por representación también tenía un contraste local que podía repetir la validación. No se atribuye el campo exacto omitido por la IA sin raw. | Inferir `cambiar` sólo desde campos actuales válidos y con evidencia, crear el objetivo antes de mostrar la propuesta y rechazar confirmaciones conversacionales sin objetivo. Comparar objetivos equivalentes y reconocer la orden actual de registro sin contradicciones. Una corrección efectiva pide otra propuesta; un motivo aislado nunca implica cancelar. |

Se preservó también un falso positivo del ensayo: la aserción inicialmente exigía las palabras «confirmar» o «registrar» y rechazó «¿querés solicitar la cancelación…?», que era una confirmación válida. Se corrigió el criterio de prueba y se repitió; no se contabiliza como fallo del producto.

## Versiones finales y comprobaciones

| Componente | Producción final | Fuentes verificadas |
| --- | --- | ---: |
| Backend | `dpl_3AQnZrpKPtaURA2Tp6xST3KTbjcj` | 100 |
| Hosts | `dpl_4w5nKK7ij1VanQXJqpUAkrfnmjBV` | 125 |
| Studio | `dpl_Fq2JrUkX7t4v1ovXHghfqZ74YK9X` | 81 |

Prompts finales: Inicio 4/6, Datos 6/7, Buscar 11/9, Reserva futura silencioso 5, Consultas 5/7 y Modificar 3/2. Reserva futura conversacional conserva su revisión anterior. Cada actualización verificó la revisión previa y conservó historial más resguardo privado.

Las suites completas de los repositorios integrados pasaron **684 pruebas de Backend, 256 de Hosts y 344 de Studio: 1.284 en total**. Incluyen contrastes de autorización, concurrencia, capacidad, publicación de excepciones, respuesta a otra unidad y entrega tardía con transporte/reloj simulados.

El [simulador móvil](https://dashboard-firebase-wine.vercel.app/simular/7177d8f8-9af8-4a5c-b089-5209ef68b1ca) conserva el mismo enlace. Para probar el comportamiento inicial hay que iniciar una conversación nueva; no se reescriben los mensajes ni el contexto de una sesión anterior.

La evidencia privada completa está en `.integration-staging/remediacion-integral-20261121/` y en los lotes `remediacion-*` de `.integration-staging/auditoria-20-20261121/`. El mapa de las 36 filas de causas conserva la distinción entre defectos, controles correctos, observaciones descartadas y límites de cobertura.

## Límites

- No se acredita entrega real por Meta ni disponibilidad de una plantilla aprobada. Los contrastes de entrega tardía usan reloj y transporte simulados.
- El control de Chrome quedó bloqueado por la herramienta en la campaña anterior. Esta aceptación se hace por motor/APIs; no certifica navegación oculta, recarga o un recorrido visual adicional en iPhone.
- Modificar y cancelar registra solicitudes confirmadas para revisión; una solicitud atendida no demuestra por sí sola una cancelación efectiva.
- El fallo transitorio original C10 no tiene causa concluyente. Mejorar su observabilidad permite diagnosticar una recurrencia; no demuestra retrospectivamente qué pasó.

## Resultado de las repeticiones y contrastes

**11 conversaciones aprobadas, 71 turnos de huésped y 115 ejecuciones HTTP de pasos del flujo, todas HTTP 200.** Se comprobó sesión estable y actualización de user_message en cada turno. Los poll y las respuestas de prueba del anfitrión se conservan aparte en la evidencia; no se cuentan como mensajes del huésped.

| Recorrido | Turnos de huésped | Ejecuciones HTTP | Resultado |
| --- | ---: | ---: | --- |
| Fecha incompleta, sí con pregunta y contactos combinados | 8 | 12 | Aprobado |
| Inglés, fechas y cantidad de huéspedes | 6 | 10 | Aprobado |
| Urbana ambigua y búsqueda en todas | 5 | 8 | Aprobado |
| Objeción sobre la unidad y retractación | 6 | 9 | Aprobado |
| Fecha inglesa imposible y corrección válida | 3 | 5 | Aprobado |
| Ale → Diana con datos distintos | 5 | 9 | Aprobado |
| Otra reserva sin heredar fecha; alias Urbana 440 | 7 | 13 | Aprobado |
| Cancelación: rechazo, solicitud y seguimiento | 9 | 15 | Aprobado |
| Cambio de fecha y 3 → 4 personas; confirmación | 7 | 11 | Aprobado |
| Consulta genérica, espera, host privado y referencia | 8 | 12 | Aprobado |
| Excepción privada aislada entre conversaciones | 7 | 11 | Aprobado |

La selección usa la repetición aprobada de cada fallo. Los intentos anteriores fallidos, las pruebas parciales y el falso positivo del harness permanecen separados y no se cuentan como aprobaciones. Los recorridos de identificación se revisaron también manualmente: una aserción automática había omitido la objeción mal tratada; se marcó como fallo y se repitió después de corregirla.

En los turnos medidos, la mediana fue 6.29 s, el percentil 95 16.89 s y el máximo 17.96 s. Son observaciones de este ensayo, sin garantía de latencia ni comparación válida con un incidente histórico sin diagnóstico.

La prueba final de cambios mostró primero la propuesta 27–29 de noviembre para 3 personas; al corregir a 4 pidió una nueva confirmación. «Sí, registrá esa solicitud con ingreso el 27 de noviembre y 4 personas» registró la solicitud simulada sin otro sí. La reserva oficial siguió en 26–29 de noviembre para 6 personas. La cancelación respetó «no la registres» y, tras la aceptación posterior, su seguimiento respondió en dos llamadas de flujo sin rebotar por Consultas.

## Registro privado e índice

Se guardó el [seguimiento privado de correcciones](https://console.firebase.google.com/project/chatbot-viproomer/firestore/databases/-default-/data/~2Fstudio_resguardos~2Fremediacion-integral-calidad-20261121), con las 36 filas de causas, evidencias y un indice_por_tipo para las 11 incidencias adicionales de aceptación. Los índices existentes de control_ia_hallazgos siguen permitiendo localizar los hallazgos originales por tipo y revisión.

Se actualizaron 17 revisiones verificadas, sin borrar la evidencia original. Estado actual de los 22 hallazgos originales: **19 resueltos, 2 descartados y 1 pendiente**. El pendiente es [C10, fallo transitorio de causa no concluyente](https://console.firebase.google.com/project/chatbot-viproomer/firestore/databases/-default-/data/~2Fcontrol_ia_hallazgos~2Fhallazgo_a4631ddea852036b72d228b0c581a1b593582aeef326b06e). El seguimiento distingue pruebas locales con IA/transporte simulados de los recorridos con IA/APIs reales.

Las cifras históricas de la campaña quedaron verificadas sin cambios: 475 pruebas y 22 hallazgos. La auditoría automática por IA de chats de producción continúa siendo una funcionalidad separada; este registro corresponde a la revisión y pruebas realizadas.
