# Seguimiento de Workbench e Industrial Viewer

[Plan y referencias](WORKBENCH_3.md) · [Catálogo visual](VISUAL_CATALOG.md) · [Pruebas del visor](../web/tests/) · [Limitaciones conocidas](KNOWN_ISSUES.md)

Actualizado el 16 de diciembre de 2026. LambdaClass integró el [PR 64](https://github.com/lambdaclass/stabileo-piping/pull/64) en `dbe76af` tras la segunda revisión de `bb2ea9c` y 77 pruebas web locales aprobadas. Las versiones anteriores conservan sus referencias de desarrollo.

## Estado del listado en LambdaClass

- [PR 62](https://github.com/lambdaclass/stabileo-piping/pull/62) · Integrado en `876cb62`. Incluye 28 entregas de Workbench 3.0 y seis de Viewer 4.0. STR-05 cubre solo el ensayo axial. El trabajo restante se sigue en IV4-08.
- [PR 64](https://github.com/lambdaclass/stabileo-piping/pull/64) · Integrado en `dbe76af`. Incluye nueve entregas de Workbench 4.0 y once de Viewer 5.0.
- [PR 65](https://github.com/lambdaclass/stabileo-piping/pull/65) · Integrado en `6bc7b62`. Incluye las seis entregas de Viewer 6.0, WB4-10 y dos ensayos de IV4-08.
- IV4-07 tiene dos etapas posteriores al PR 65. Viewer 7.0 compara componentes de piping entre sí. Para Viewer 8.0 queda el contraste con geometría de fabricante. IV4-08 y STR-05 comparten un objetivo independiente, validar la interacción con un rack de varios apoyos.

## Local industrial import review

- [Six CAESAR II inputs](CAESAR_COMPARISON.md#workbench-review) opened in Chromium. A, B and D returned results with issues. C, E and F retained geometry without results. Follow-up work covers matrix conditioning, missing hydraulic references and bilinear restraint behavior.
- Reducer review uses directed source node pairs. Split members share a continuous taper where the connected pipe geometry supports it. The display menu separates collision rings and minimum line width from the model data.
- [Regression checks](../web/tests/caesar-review.test.mjs) cover cancellation, selection, geometry-only save and reload, pressure references, minimum strokes and matching faces.

## Industrial Viewer 7.0

[PR 66](https://github.com/lambdaclass/stabileo-piping/pull/66) merged into main at `50cae41`. [Guía y datos del ejemplo](INDUSTRIAL_VIEWER_7.md) · [Pruebas](../web/tests/piping-scan.test.mjs) · [Capturas](../web/tests/viewer7-screens.mjs)

| ID | Estado | Entrega | Verificación |
|---|---|---|---|
| IV7-01 | En rama · `ac8b5f7` | Barrido entre caños y aros, con aislamiento opcional y sin requerir un rack | Índice espacial con 40 piezas y 39 vecinos únicos, distancias con y sin aislamiento y tangencia de un aro. |
| IV7-02 | En rama · `ac8b5f7` | Recorrido frente a volumen y pares de envolventes | Tapas planas, caras giradas, contención, contacto y cruces. Coincidencia en 1.000 pares de cajas rotadas con el ensayo de ejes separadores de Three.js, incluidos 307 solapes. |
| IV7-03 | En rama · `ac8b5f7` | Lista y revisión compacta con dos piezas identificadas y edición por lado | Chromium a 1356 × 691. Selección de la segunda envolvente, recuperación de la lista y cambio a revisión de rack. |
| IV7-04 | En rama · `ac8b5f7` | Exclusiones reversibles e informe JSON | Comprobación de uniones, elementos omitidos, filtros, posiciones y descarga invalidada por cambios de parámetros. |

En la primera compilación de IV7 pasaron las 93 pruebas web. Tras agregar la edición de ambas piezas y traer la corrección del PR 65, pasaron la compilación y las 36 pruebas dirigidas, incluido el recorrido de capturas.

El ejemplo sintético muestra un solape entre el actuador de E11 y el instrumento de N11. El soporte de N11 queda a 75,85 mm del acero de E12 y a 25,85 mm del aislamiento. Las comprobaciones usan la posición original y solo los elementos con geometría de revisión. Una separación positiva no acredita el cumplimiento de las distancias de proyecto.

## Industrial Viewer 6.0

Integrado en el [PR 65](https://github.com/lambdaclass/stabileo-piping/pull/65). Dentro de un perfil CHS, el polígono de la pared interior puede indicar un solape para una pieza con separación real menor que la desviación de arco. Verificar la cavidad circular antes de confirmar una interferencia.

Rama `feat/industrial-viewer-6-clearances` sobre `dbe76af`. [Guía y ejemplo reproducible](INDUSTRIAL_VIEWER_6.md) · [Pruebas de aros](../web/tests/handwheel.test.mjs) · [Recorrido visual](../web/tests/viewer6-screens.mjs)

| ID | Estado | Entrega | Verificación |
|---|---|---|---|
| IV6-01 | Integrado · `4d30db0` | Aro de volante manual con diámetro exterior, altura al centro, sección circular y giro | Validación, exportación, piezas verticales e inclinadas y coincidencia con el dibujo. |
| IV6-02 | Integrado · `4d30db0` | Selección de caños, aros o ambos contra el rack | Traslación y giro, cambio de aislamiento, solape de 5 mm, tangencia entre muestras y cambio de catálogo. |
| IV6-03 | Integrado · `e502659` | Editor de envolventes por pieza, tramo o nodo | Se pueden modificar por separado las dos bridas, su posición y sus dimensiones. |
| IV6-04 | Integrado · `e502659` | Cajas orientadas y cilindros con tapas planas frente a los perfiles del rack | Contacto, contención, cavidades, giro y error de discretización. El visor distingue la envolvente activa en ámbar. |
| IV6-05 | Integrado · `e502659` | Revisión compacta con foco y filtro de pares | Avance y retroceso sobre la lista filtrada y vuelta a la fila activa a 1356 × 691. |
| IV6-06 | Integrado · `e502659` | Informe JSON con geometría, unidades, ubicación, exclusiones y resultados | Conserva los pares filtrados e invalida el informe al editar los datos. Los solapes de envolventes se exportan sin profundidad. |
| WB4-10 | Integrado · `87b71c8` | Contraste del grupo y de la lista de separaciones en tema oscuro | Capturas a 1356 × 691 y reapertura del informe antes de cada PDF en la prueba de impresión. |

Verificación local de IV6 en `e502659`. Compilaron TypeScript y Vite, con un aviso de paquete superior a 500 kB. Pasaron las 87 pruebas web y tres recorridos adicionales en Chromium. Los [casos geométricos](../web/tests/envelopes.test.mjs) y las [capturas de componentes](../web/tests/component-screens.mjs) usan ejemplos ficticios. IV4-07 cubre los volúmenes declarados contra el rack. Las comparaciones entre componentes se incorporan en IV7. Falta contrastar las envolventes con sólidos de fabricante.

Para IV4-08 se agregaron dos referencias analíticas en Rust, sin cambios en el motor. La suite de todo el workspace en release pasó 625 pruebas con 7 omitidas tras `b104fa1`. Tras agregar la unión de dos barras en `b00c524`, pasaron los tres casos dirigidos de rack y Clippy de `piping-stress` con pruebas y advertencias como errores. Queda contrastar un rack de varios apoyos con un modelo estructural externo.

## Workbench 4.0 e Industrial Viewer 5.0

[Recorrido y alcance](INDUSTRIAL_VIEWER_5.md) · [Pruebas de interfaz](../web/tests/viewer5.test.mjs) · [Capturas reproducibles](../web/tests/viewer5-screens.mjs)

| ID | Estado | Entrega | Verificación |
|---|---|---|---|
| WB4-01 | Integrado · `8c04b41` | Anchos ajustables, Default, Drawing, Review, guardar y recuperar una distribución | Arrastre, teclado, recarga, cambio de tamaño, altura de la tabla y selección con inspector cerrado. |
| IV5-01 | Integrado · `8c04b41` | Studio, CAD, Paper, aislamiento y etiquetas de equipos | Vistas guardadas, comparación en el rack de ejemplo y revisión visual del acople de la bomba. |
| IV5-02 | Integrado · `8c04b41` | Leyenda interactiva por propiedad, sistema y línea | Dos sistemas con el mismo código de línea, tramos sin asignar, aislamiento y red intacta al guardar. |
| IV5-03 | Integrado · `8c04b41` | Ocultar la estructura y limpiar mediciones durante una ubicación incompleta | Archivo de referencia y modelo vinculado a la exportación de cargas. |
| WB4-02 | Integrado · `db1fb02` | Recuperación del catálogo de sesión | Cambio de DN incompatible, deshacer, rehacer, deshacer y abrir otro proyecto. |
| WB4-03 | Integrado · `db1fb02` | Cinta e iconografía | Comandos de modelo y resultados sin desborde a 1356 × 691. |
| WB4-04 | Integrado · `db1fb02` | Árbol de elementos | Jerarquía, cantidades y símbolos de bomba, válvula y tubo. |
| WB4-05 | Integrado · `db1fb02` | Inspector compacto | Cabecera de selección, geometría y resultados en el ejemplo de dos bombas. |
| WB4-06 | Integrado · `db1fb02` | Identificación del aislamiento | Línea o grupo visible, volver al modelo completo con un clic. |
| WB4-07 | Integrado · `db1fb02` | Menú contextual | Acciones por componente desde el modelo y desde el explorador. |
| WB4-08 | Integrado · `db1fb02` | Buscador de comandos | Ctrl o ⌘ + K, filtrar, ejecutar y cancelar con Escape. |
| WB4-09 | Integrado · `db1fb02` | Tema oscuro | Persistencia al recargar y revisión de tablas, editor y catálogo. |
| IV5-04 | Integrado · `db1fb02` | Densidad de etiquetas y navegación | [Prueba con 640 elementos](../web/tests/viewer-scale.mjs), 4 bombas y 8 válvulas. |
| IV5-05 | Integrado · `db1fb02` | Materiales y sombras | Acabado Studio y sombras sobre componentes. |
| IV5-06 | Integrado · `db1fb02` | Detalle de equipos | Bonete, bridas, soldaduras, espárragos y base de los soportes. |
| IV5-07 | Integrado · `db1fb02` | Contraste de la estructura | Diferenciación por acabado cálido del rack. |
| IV5-08 | Integrado · `db1fb02` | Resaltado al apuntar | Índice de piezas por elemento. Se distingue del color de selección. |
| IV5-09 | Integrado · `db1fb02` | Coloración en vistas guardadas | Recupera Input, la propiedad y el grupo aislado. |
| IV5-10 | Integrado · `db1fb02` | Dirección de flujo | Caudal firmado, giro de cámara, aislamiento y ocultamiento de flechas vistas de punta. |
| IV5-11 | Integrado · `db1fb02` | PNG para informe | Renderizado a doble resolución, leyenda de varias filas y recuperación del tamaño de pantalla. |

[Pruebas de escritorio](../web/tests/desk.test.mjs) · [Recorrido con capturas y exportación](../web/tests/desk-screens.mjs)

Revisión del [PR 64](https://github.com/lambdaclass/stabileo-piping/pull/64). Las acciones del menú operan sobre la pieza indicada y mantienen el grupo. La paleta identifica los comandos inactivos. Los diálogos interceptan F5 y los atajos de archivo. La impresión mantiene la misma paleta en ambos temas y el pie del PNG admite varias líneas. Se agregaron tres pruebas en Chromium que cubren la selección, la impresión con y sin fondos y los atajos con una edición pendiente. La recuperación del catálogo sigue limitada a la sesión y se cancela al sustituir o retirar explícitamente el catálogo.

Verificación local de `db1fb02` el 16 de diciembre de 2026. Compilación de producción de la web y 74 pruebas aprobadas, sin omisiones. Pasaron también los dos recorridos de escritorio y la prueba sintética del visor con 640 elementos. La comprobación adicional de resaltado confirmó que solo se modificó el rango solicitado entre 640 piezas y que recuperó su color inicial. El motor Rust no cambió y no se ejecutó su suite.

Verificación local de `8c04b41` el 16 de diciembre de 2026. Compilaron WASM y la aplicación web. Pasaron las 70 pruebas web y el recorrido de 11 capturas en Chromium a 1356 × 691. No se ejecutó la suite de Rust.

Los avances posteriores de IV4-07 e IV4-08 se registran en [Industrial Viewer 6.0](#industrial-viewer-60).

## Cómo mantener el registro

Cada fila representa una entrega comprobable. Conservar su ID en los commits y actualizar la fila al cambiar de estado. Registrar en la bitácora qué se probó y qué queda limitado. Usar **Pendiente**, **En curso**, **Bloqueado** con motivo, **En rama** con commit y pruebas, o **Integrado** con PR o commit en `main`. Al integrar, actualizar la fila con el enlace del PR. El orden indica prioridad propuesta.

## Base disponible

| Estado | Entrega | Evidencia |
|---|---|---|
| Integrado | Guardado, recuperación y procedencia de advertencias | [Pruebas de guardado](../web/tests/saves.test.mjs) y [de importación](../web/tests/imports.test.mjs) |
| Integrado | Workbench 2.0, 3D / Split / Table, cinta plegable, selección y revisión de bombas y soportes | [PR 20](https://github.com/jotabulacios/stabileo-piping-dev/pull/20) |
| Integrado | Perfiles Stabileo de referencia, encuadre por red o conjunto, válvulas, bridas y motores esquemáticos | [PR 20](https://github.com/jotabulacios/stabileo-piping-dev/pull/20) y [pruebas de estructura](../web/tests/structure.test.mjs) |

## Industrial Viewer 4.0

[Recorrido, pruebas y límites](INDUSTRIAL_VIEWER_4.md) · [Capturas reproducibles](../web/tests/industrial-screens.mjs)

| ID | Estado | Entrega | Verificación |
|---|---|---|---|
| IV4-01 | Integrado · `8544f2e` | Área de dibujo e inspector de cargas | 1108 × 480 al abrir y 1356 × 571 en Focus sobre una ventana de 1356 × 691. Los valores del inspector cambian con el caso y las unidades. |
| IV4-02 | Integrado · `8544f2e` | Vista del accionamiento y conexiones | Se conservan el origen analítico y los dos centros de cara. Las tangentes coinciden con los ejes de boquilla. |
| IV4-03 | Integrado · `f81ad88` | Barrido de separaciones entre tubos y perfiles | Revisión de 14 recorridos y 17 perfiles en el ejemplo, con y sin aislación. Alcance limitado al diámetro barrido de los tramos. |
| IV4-04 | Integrado · `40209fd` | Cotas locales recuperables | Recarga, recálculo, borrado y rechazo sin la referencia estructural correspondiente. |
| IV4-05 | Integrado · `e9ed6a4` | Editor de catálogo y árbol de sistemas | Edición de válvula, instrumento y línea, rechazo de una longitud excesiva, exportación de consulta nativa y conservación de la red. |
| IV4-06 | Integrado · `8694e9f` | Desplazamientos nodales de rack por caso | Comparación con ingreso manual y rechazo de filas repetidas o archivos de otra revisión, condición, unidad o ubicación. |
| IV4-07 | Parcial · IV6 e IV7 | Interferencias con componentes completos | IV6 compara las envolventes con el rack e IV7 las compara entre sí. Falta validar sólidos de fabricante. |
| IV4-08 | En curso · `b104fa1`, `b00c524` | Interacción estructural multiaxial | Voladizo con seis resortes y unión con barra inclinada verificados. Falta la comparación externa de varios apoyos. |

## Entregas de Workbench 3.0

| ID | Estado | Entrega | Criterio para cerrar |
|---|---|---|---|
| WB-01 | Integrado · `5bef087` | Focus reversible | Superar 70 % del área a 1356 × 691. Restaurar la distribución, el caso y la red sin cambios por alternar la vista. |
| WB-02 | Integrado · `720483b` | Barras por contexto | A 1356 × 691, acceder a cámara, medición, capas, selección y caso sin recortes. Verificar Model y Results con ambos paneles abiertos. |
| WB-03 | Integrado · `720483b` | Inspector por pestañas | Ver tag, caso y resultado sin desplazar el editor. Conservar cambios al navegar entre propiedades, geometría y cargas. |
| WB-04 | Integrado · `720483b` + `a51d17d` | Árbol por sistema y línea | Localizar por tag, ID y DN y aislar un grupo. Mantener accesibles objetos sin línea. |
| CAD-01 | Integrado · `d455ab5` | Caja de corte alrededor de selección | Encuadrar una bomba y recortar también el rack. Ningún objeto cortado intercepta clics ni deja etiquetas huérfanas. Restablecer todo. |
| CAD-02 | Integrado · `d455ab5` | Control de corte | Editar posición, rotación y dimensiones en unidades activas. Verificar ambas proyecciones. |
| CAD-03 | Integrado · `728b1c5` + `a51d17d` | Órbita, cubo e historial | Elegir pivote y volver a una cámara previa sin alterar el historial de edición. |
| CAD-04 | Integrado · `728b1c5` | Visibilidad y selección | Seleccionar por ventana, ocultar, aislar y atenuar con menú contextual. Recuperar todos los elementos con una acción. |
| CAD-05 | Integrado · `d455ab5` | Vistas guardadas | Reabrir cámara, proyección, corte y capas por nombre. Informar referencias externas faltantes. |
| EQ-01 | Integrado · `adde4d1` | Centro y eje de bomba | Seguir los datos de Rust a la web y de vuelta al archivo. Identificar origen declarado o inferido en un ejemplo girado. |
| EQ-02 | Integrado · `adde4d1` + `a51d17d` | Boquillas y conexiones | Comprobar caras superior, lateral y axial contra los datos de revisión. Conservar las coordenadas de las conexiones. |
| EQ-03 | Integrado · `adde4d1` | Conjunto de bomba | Revisar voluta, motor, guarda, pedestal y base en vista general y detalle. Identificar proporciones estimadas. |
| SUP-01 | Integrado · `21a644b` + `a51d17d` | Herrajes de soporte | Distinguir apoyo, guía, tope, colgante y anclaje sin confundir herraje con restricción calculada. |
| SUP-02 | Integrado · `21a644b` | Contacto y juego | Comparar símbolos y valores con las hojas de carga en dos condiciones. Indicar falta de datos o de convergencia. |
| SUP-03 | Integrado · `21a644b` + `a51d17d` | Resortes y amortiguadores | Revisar orientación y tipo contra la definición de cada dispositivo. |
| VIS-01 | Integrado · `21a644b` | Utilización interactiva | Filtrar por intervalo y navegar máximos. Verificar que tabla, leyenda y selección coincidan en caso y envolvente. |
| VIS-02 | Integrado · `21a644b` | Comparación de deformadas | Mostrar original, dos condiciones, unidades y amplificación explícita con cámara común. |
| VIS-03 | Integrado · `21a644b` + `380af3b` | Vectores en boquillas | Verificar seis componentes, ejes, signos y condición gobernante contra la tabla API 610 de una bomba girada. Depende de EQ-02. |
| CAT-01 | Integrado · `a51d17d` | Especificaciones y catálogo | Registrar tamaño, clase, fuente y revisión dimensional. Marcar geometría aproximada si faltan datos. |
| CAT-02 | Integrado · `a51d17d` | Válvulas, actuadores y uniones | Validar familias y dimensiones contra muestras del catálogo, incluidos cambios de DN. |
| CAT-03 | Integrado · `a51d17d` | Curvas, derivaciones y reducciones | Probar radios, segmentos y orientación excéntrica con puntos de conexión conocidos. |
| CAT-04 | Integrado · `a51d17d` | Equipos e instrumentación | Identificar instrumentos, tanques, recipientes e intercambiadores por tag y origen de datos. |
| MED-01 | Integrado · `c650ddc` | Distancias entre superficies | Distinguir distancia entre ejes, acero y aislación en un caso de separación conocida. |
| MED-02 | Integrado · `c650ddc` | Cotas y recorrido | Verificar elevación inferior y longitud desarrollada de un codo. Invalidar cotas al borrar referencias. |
| STR-01 | Integrado · `c650ddc` | Inspección del rack | Seleccionar una barra, consultar perfil y material y mostrar datos ausentes. |
| STR-02 | Integrado · `c650ddc` | Transferencia de cargas | Vincular apoyo a nodo o barra y comparar dirección, tolerancia y unidades contra la exportación. |
| STR-03 | Integrado · `c650ddc` | Interferencias con acero | Distinguir penetración, contacto y separación con y sin aislación. Informar objetos omitidos. Depende de MED-01 y STR-01. |
| STR-04 | Integrado · `c650ddc` | Desplazamientos relativos | Comparar condiciones compatibles con transformación y unidades explícitas. |
| STR-05 | Parcial · `c650ddc` | Flexibilidad del rack | El caso axial está integrado. IV4-08 agrega dos pruebas analíticas. Falta validar varios apoyos antes de habilitar la interacción automática. |

## Bitácora

### 16 de diciembre de 2026 · WB-01

**Focus** o **Z** oculta los paneles de trabajo. **Restore workspace** o **Z** recupera la distribución previa. El atajo respeta los campos de texto. La búsqueda abre el explorador y la revisión de soportes flota sobre el dibujo. La preferencia es temporal y la aplicación inicia con la interfaz habitual.

Área de `#viewport-stage` dividida por el área de la ventana en Chromium, ejemplo de dos bombas, pestaña Model y paneles iniciales. Las medidas se redondearon al píxel. El porcentaje mide el espacio del lienzo, no la superficie ocupada por los tubos.

| Ventana | Lienzo inicial | Área inicial | Lienzo Focus | Área Focus |
|---|---|---|---|---|
| 1356 × 691 | 865 × 460 | 42,5 % | 1356 × 565 | 81,8 % |
| 1920 × 1080 | 1290 × 831 | 51,7 % | 1920 × 954 | 88,3 % |
| 1024 × 768 | 824 × 537 | 56,3 % | 1024 × 642 | 83,6 % |

[Pruebas de WB-01](../web/tests/drawing-focus.test.mjs). Desde `web/`, con WASM y Chromium disponibles, ejecutar `npm run build` y `node --test tests/drawing-focus.test.mjs`. Para verificar la suite completa, ejecutar `npm test`.

Verificación local de `5bef087` con `npm run build` y `node --test --test-concurrency=2 tests/*.test.mjs`. Pasaron las 38 pruebas, incluidas las dos de enfoque.

### 16 de diciembre · Navegación, equipos y resultados

- WB y CAD. Barras compactas, inspector por sección, grupos por prefijo de tag, caja orientada, selección por ventana, menú contextual, visibilidad e historial. Sin catálogo explícito se usa el prefijo de tag como ayuda de navegación. Las vistas se guardan en este navegador y avisan si falta la referencia. [Pruebas](../web/tests/workbench3.test.mjs).
- EQ. Centro, eje y direcciones del informe API 610 alimentan las caras de conexión. El inspector indica valores inferidos. Voluta, motor y fundación esquemáticos. [Prueba de giro](../web/tests/pump-frame.test.mjs) y nueve pruebas de API 610 en Rust.
- SUP y VIS. Herrajes, resortes y amortiguadores según datos disponibles. Contacto de hojas OPE y SUS, advertencia de falta de convergencia, filtro de utilización, segunda deformada y componentes locales en la bomba. La longitud de las flechas es ilustrativa. La comprobación posterior con una red girada se registra más abajo.

### 16 de diciembre · Medición y estructura

1. Abrir Structure y elegir una barra. Consultar perfil, material y longitud, usar Fit member. En Views elegir un caño y opcionalmente otro caño o la barra. Measure & pin muestra la longitud desarrollada, el fondo de la envolvente de acero y las separaciones estimadas. La cota se elimina al reemplazar la red, las unidades o la referencia.
2. Se trabaja sobre la red original. Los codos se comparten por mitades entre tramos. El desarrollo usa ángulo por radio y las distancias usan cuerdas, extremos redondeados y caras trianguladas. El umbral gráfico de contacto es 0,001 mm. El solape estimado no mide profundidad dentro de sólidos. La consulta compara el par elegido, excluye accesorios y no certifica ausencia de interferencias.
3. Para transferir cargas cargar el destino de exportación en Reports. En Supports se muestra la vinculación de la hoja y la carga de caño sobre apoyo rotada a XYZ de estructura en casos OPE y SUS convergidos. En coincidencias nodales se admite ingresar a mano el movimiento del mismo caso en mm. Se resta el vector transformado, sin traslación del origen. El dato es temporal y el usuario debe asegurar equivalencia de condiciones.
4. STR-05 verifica el modelo lineal de una barra axial y un resorte de rack en paralelo para tres rigideces. Se contrastan desplazamiento y reacción contra equilibrio independiente con tolerancia relativa 1e-6. El cálculo no toma rigideces de una referencia gráfica. Los dos casos multiaxiales de IV4-08 amplían esta prueba. La interacción automática sigue desactivada.

[Pruebas de medición y transferencia](../web/tests/spatial.test.mjs) · [Referencia estructural](../web/tests/structure.test.mjs) · [Equilibrio axial](../crates/piping-stress/src/lib.rs). Pasaron las siete pruebas de exportación de Rust y Clippy para piping-stress y piping-wasm.

### 16 de diciembre · Catálogo, accesorios y verificación de orientación

- CAT y WB-04. [Guía de archivo y ejemplo](VISUAL_CATALOG.md). Plantilla generada desde la red, asignaciones por sistema y línea, procedencia y revisión. La longitud entre caras puede venir del JSON o de la consulta nativa. Se comprobó la carga, el rechazo de datos incompatibles, la conservación de entradas y el cambio de proyecto.
- SUP. Herrajes adicionales, colgantes de tipo declarado e instrumentos con tag. Los símbolos identifican la configuración visual. La pantalla conserva por separado el tipo de restricción y los resultados de contacto.
- CAT-03. Los codos segmentados usan tangentes al radio efectivo y las reducciones conservan ambos centros de conexión. Se comprobaron dos radios, cuatro cantidades de juntas, reducción concéntrica y dos orientaciones excéntricas. [Pruebas geométricas](../web/tests/fittings.test.mjs).
- CAD. El cubo permite orientar por cara, arista y esquina. Los elementos ocultos dejan de intervenir en la medición por nodos. El indicador de visibilidad sigue a la vista restaurada y las flechas vuelven a dibujarse al reconstruir la escena.
- VIS-03 y EQ. En una red girada 90° se contrastaron las seis componentes de cada boquilla con la tabla API 610. En una prueba geométrica separada se verificaron signos de fuerza y sentido de momentos alrededor de cada eje local. [Pruebas de boquillas](../web/tests/pump-frame.test.mjs).

### Verificación local en la rama

Clippy de todo el workspace en release sin advertencias con `-D warnings`. En Rust pasaron 624 pruebas y quedaron siete ignoradas por configuración del repositorio. Una regenera referencias EPANET, tres requieren archivos externos y tres registran diferencias frente a los ejemplos de CAESAR II o EPIPE. Estas últimas afectan la comparación de tensiones de expansión, factores de intensificación y flexión. El cambio de visor no resuelve esas diferencias. La revisión visual no sustituye la validación de ingeniería.

Para reproducir la verificación desde la raíz del repositorio con Rust, wasm-pack, Node y Chromium de Playwright instalados, usar los comandos siguientes.

```sh
cargo clippy --workspace --release --all-targets --locked -- -D warnings
cargo test --workspace --release --locked --no-fail-fast
cd web
npm run build:wasm
npm run build
node --test --test-concurrency=2 tests/*.test.mjs
```

El build de WASM y el de Vite terminaron correctamente. Pasaron las 57 pruebas web de la ejecución completa y, por separado, la prueba adicional de la red girada de `380af3b`. Se revisaron capturas a 1356 × 691 del conjunto en Focus, de la descarga con momentos y del corte sobre la bomba. Vite advierte por el tamaño del paquete principal. `cargo fmt --all -- --check` informa diferencias en el workspace, incluidas fuentes ajenas a esta entrega. Se evitó reformatear el repositorio entero.

### 16 de diciembre · Verificación de Industrial Viewer 4.0

El build web terminó con la advertencia de Vite por tamaño del paquete principal. Pasaron las 64 pruebas web, sin omisiones. Se verificaron además las capturas en Chromium a 1356 × 691. La rama no modifica el motor de cálculo. Siguen vigentes las limitaciones de validación numérica documentadas en Workbench 3.0.

[Área de trabajo, bombas y mediciones](../web/tests/industrial.test.mjs) · [Catálogo y sistemas](../web/tests/catalog.test.mjs) · [Comparación estructural](../web/tests/spatial.test.mjs)

### 16 de diciembre · Revisión del [PR 21](https://github.com/jotabulacios/stabileo-piping-dev/pull/21)

- STR-02 e IV4-01 · `c926e6f`. La descarga de cargas de Stabileo queda bloqueada mientras se lee el archivo o se actualiza el destino, con parámetros inválidos y después de un error de exportación. La prueba intenta descargar en el mismo instante del cambio, verifica la traslación escrita y comprueba la recuperación al quitar un archivo inválido. El inspector separa la carga base y la entrada de la condición OPE. Se distinguen la reacción corregida y la carga de hoja sin ajuste.
- CAD-05 · `076ef23`. La vista guardada advierte cuando se mueve el rack o se modifican dimensiones del catálogo aunque coincidan los nombres y revisiones. Las vistas previas que guardaban solo rótulos pueden mostrar una advertencia la primera vez que se comparan con una referencia. Volver a guardar la vista tras comprobar el conjunto permite registrar las nuevas firmas.

Pasaron las tres regresiones dirigidas, 17 pruebas de Rust sobre API 610, equilibrio axial y exportación estructural y el control de Clippy para todos los destinos del workspace.

### 16 de diciembre · Revisión del PR 65

El barrido incluye la desviación del perfil CHS en las cajas de búsqueda, los pares, el filtro y el JSON. En la prueba de Ø508 mm a 9°, un solape real de 2 mm que se veía como 1,13 mm de separación queda en **Review** para caño, aro y envolvente, incluso con margen cero. El perfil se mide con la matriz original en doble precisión. También se comprobó la apertura del editor de volantes desde su fila y la lista de válvulas sin datos de aro en el informe. Pasaron la compilación y las 28 pruebas dirigidas de perfiles, catálogo, aros, estructura, visor industrial y medición.
