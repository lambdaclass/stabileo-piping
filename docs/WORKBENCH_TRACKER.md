# Seguimiento de Workbench 3.0

[Plan y referencias](WORKBENCH_3.md) · [Pruebas del visor](../web/tests/) · [Limitaciones conocidas](KNOWN_ISSUES.md)

Actualizado el 16 de diciembre de 2026. La rama de trabajo es `feat/workbench-3-focus`. El siguiente paso recomendado es **WB-02**, seguido de **CAD-01**. Para la primera tarea de equipos, resolver **EQ-01** antes de dibujar boquillas.

## Cómo mantener el registro

Cada fila representa una entrega comprobable. Conservar su ID en los commits y actualizar la fila al cambiar de estado. Registrar en la bitácora qué se probó y qué queda limitado. Usar **Pendiente**, **En curso**, **Bloqueado** con motivo, **En rama** con commit y pruebas, o **Integrado** con PR o commit en `main`. Al integrar, actualizar la fila con el enlace del PR. El orden indica prioridad propuesta.

## Base disponible

| Estado | Entrega | Evidencia |
|---|---|---|
| Integrado | Guardado, recuperación y procedencia de advertencias | [Pruebas de guardado](../web/tests/saves.test.mjs) y [de importación](../web/tests/imports.test.mjs) |
| Integrado | Workbench 2.0, 3D / Split / Table, cinta plegable, selección y revisión de bombas y soportes | [PR 20](https://github.com/jotabulacios/stabileo-piping-dev/pull/20) |
| Integrado | Perfiles Stabileo de referencia, encuadre por red o conjunto, válvulas, bridas y motores esquemáticos | [PR 20](https://github.com/jotabulacios/stabileo-piping-dev/pull/20) y [pruebas de estructura](../web/tests/structure.test.mjs) |

## Entregas de la nueva etapa

| ID | Estado | Entrega | Criterio para cerrar |
|---|---|---|---|
| WB-01 | En rama · `5bef087` | Focus reversible | Superar 70 % del área a 1356 × 691. Restaurar la distribución, el caso y la red sin cambios por alternar la vista. |
| WB-02 | Pendiente | Barras por contexto | A 1356 × 691, acceder a cámara, medición, capas, selección y caso sin recortes. Verificar Model y Results con ambos paneles abiertos. |
| WB-03 | Pendiente | Inspector por pestañas | Ver tag, caso y resultado sin desplazar el editor. Conservar cambios al navegar entre propiedades, geometría y cargas. |
| WB-04 | Pendiente | Árbol por sistema y línea | Localizar por tag, ID y DN y aislar un grupo. Mantener accesibles objetos sin línea. |
| CAD-01 | Pendiente | Caja de corte alrededor de selección | Encuadrar una bomba y recortar también el rack. Ningún objeto cortado intercepta clics ni deja etiquetas huérfanas. Restablecer todo. |
| CAD-02 | Pendiente | Control de corte | Editar posición, rotación y dimensiones en unidades activas. Verificar ambas proyecciones. |
| CAD-03 | Pendiente | Órbita, cubo e historial | Elegir pivote y volver a una cámara previa sin alterar el historial de edición. |
| CAD-04 | Pendiente | Visibilidad y selección | Seleccionar por ventana, ocultar, aislar y atenuar con menú contextual. Recuperar todos los elementos con una acción. |
| CAD-05 | Pendiente | Vistas guardadas | Reabrir cámara, proyección, corte y capas por nombre. Informar referencias externas faltantes. |
| EQ-01 | Pendiente | Centro y eje de bomba | Seguir los datos de Rust a la web y de vuelta al archivo. Identificar origen declarado o inferido en un ejemplo girado. |
| EQ-02 | Pendiente | Boquillas y conexiones | Comprobar caras superior, lateral y axial contra los datos de revisión. Conservar las coordenadas de las conexiones. |
| EQ-03 | Pendiente | Conjunto de bomba | Revisar voluta, motor, guarda, pedestal y base en vista general y detalle. Identificar proporciones estimadas. |
| SUP-01 | Pendiente | Herrajes de soporte | Distinguir apoyo, guía, tope, colgante y anclaje sin confundir herraje con restricción calculada. |
| SUP-02 | Pendiente | Contacto y juego | Comparar símbolos y valores con las hojas de carga en dos condiciones. Indicar falta de datos o de convergencia. |
| SUP-03 | Pendiente | Resortes y amortiguadores | Revisar orientación y tipo contra la definición de cada dispositivo. |
| VIS-01 | Pendiente | Utilización interactiva | Filtrar por intervalo y navegar máximos. Verificar que tabla, leyenda y selección coincidan en caso y envolvente. |
| VIS-02 | Pendiente | Comparación de deformadas | Mostrar original, dos condiciones, unidades y amplificación explícita con cámara común. |
| VIS-03 | Pendiente | Vectores en boquillas | Verificar seis componentes, ejes, signos y condición gobernante contra la tabla API 610 de una bomba girada. Depende de EQ-02. |
| CAT-01 | Pendiente | Especificaciones y catálogo | Registrar tamaño, clase, fuente y revisión dimensional. Marcar geometría aproximada si faltan datos. |
| CAT-02 | Pendiente | Válvulas, actuadores y uniones | Validar familias y dimensiones contra muestras del catálogo, incluidos cambios de DN. |
| CAT-03 | Pendiente | Curvas, derivaciones y reducciones | Probar radios, segmentos y orientación excéntrica con puntos de conexión conocidos. |
| CAT-04 | Pendiente | Equipos e instrumentación | Identificar instrumentos, tanques, recipientes e intercambiadores por tag y origen de datos. |
| MED-01 | Pendiente | Distancias entre superficies | Distinguir distancia entre ejes, acero y aislación en un caso de separación conocida. |
| MED-02 | Pendiente | Cotas y recorrido | Verificar elevación inferior y longitud desarrollada de un codo. Invalidar cotas al borrar referencias. |
| STR-01 | Pendiente | Inspección del rack | Seleccionar una barra, consultar perfil y material y mostrar datos ausentes. |
| STR-02 | Pendiente | Transferencia de cargas | Vincular apoyo a nodo o barra y comparar dirección, tolerancia y unidades contra la exportación. |
| STR-03 | Pendiente | Interferencias con acero | Distinguir penetración, contacto y separación con y sin aislación. Informar objetos omitidos. Depende de MED-01 y STR-01. |
| STR-04 | Pendiente | Desplazamientos relativos | Comparar condiciones compatibles con transformación y unidades explícitas. |
| STR-05 | Pendiente | Flexibilidad del rack | Definir y validar un caso de referencia numérico independiente antes de habilitar la interacción en el cálculo. |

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
