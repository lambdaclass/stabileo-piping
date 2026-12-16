# Workbench 4.0 e Industrial Viewer 5.0

Primera entrega local sobre `876cb62` de LambdaClass. [Registro de entregas](WORKBENCH_TRACKER.md) · [Catálogo visual](VISUAL_CATALOG.md) · [Versión anterior](INDUSTRIAL_VIEWER_4.md).

## Espacio de trabajo

Abrir el ejemplo de dos bombas. Usar **Layout** en la barra superior para probar estas distribuciones. Las medidas corresponden al rectángulo del visor en Chromium con una ventana de 1356 × 691 píxeles CSS.

| Distribución | Área 3D | Uso |
|---|---|---|
| Default | 1108 × 480 | Vista inicial en Model, sin selección. **Line data** despliega los datos de la línea. |
| Drawing | 1139 × 512 | Explorador y dibujo. Seleccionar una bomba mantiene el selector en el explorador y el inspector cerrado. |
| Review | 1082 × 377 | En Results → Pump loads, con la tabla inferior y las propiedades de la bomba a la derecha. |
| Focus, tecla Z | 1356 × 571 | Inspección temporal. Repetir Z recupera los paneles anteriores. |

- En escritorio, arrastrar el borde interior de cada lateral. También se puede enfocar el separador y usar las flechas horizontales, Mayús para pasos de 32 píxeles e Inicio o Fin para los extremos. El doble clic recupera el ancho original.
- Los anchos se recuerdan en el navegador. **Save layout** guarda una distribución personal, con la cinta, paneles, datos de línea fijados, modo de tabla y altura manual. **Restore saved** permite recuperarla después de cambiar de distribución o recargar. Si el almacenamiento está bloqueado, dura hasta recargar.
- Por debajo de 1140 píxeles, Propiedades pasa a ser un panel flotante. Por debajo de 1000 ocurre lo mismo con el explorador. Los paneles flotantes se mantienen cerrados al aplicar una distribución.
- Al abrir **Pump loads** en escritorio se muestran los controles de boquillas, incluso si la bomba ya estaba seleccionada. **Views** sigue siendo el lugar para guardar cámara, capas y recortes.

## Revisión del modelo

1. En **Display**, comparar **Studio** (inicial, acabado satinado), **CAD** (contraste alto) y **Paper** (fondo blanco). Para resaltar las aristas, combinar Paper con **Edges**. Se conserva el acabado en las vistas guardadas. Las vistas anteriores recuperan el acabado CAD.
2. Elegir **PUMP_A** y acercar con **Zoom sel.**. El visor procura ubicar los rótulos fuera del contorno proyectado de la bomba y la válvula cuando hay espacio suficiente.
3. Cargar un catálogo con asignaciones de líneas. En **Input → System** o **Line**, cada entrada de la leyenda muestra su cantidad de elementos. Pulsar una para encuadrarla y atenuar el resto. Usar **Isolate** para volver a mostrar todo. Los tramos sin asignación quedan en gris. Dos sistemas con el mismo código de línea se distinguen por el nombre del sistema.
4. Cargar una referencia de estructura y borrar temporalmente una coordenada o el giro. Se limpia la medición y se oculta el rack hasta completar la ubicación. El control respeta la visibilidad elegida antes de editar. Se aplica también al rack vinculado a las cargas de soporte.

## Alcance

Los acabados y los flejes del aislamiento son esquemáticos. El espesor de aislamiento proviene del modelo. Hay un máximo de 16 flejes por tramo recto y 1200 por escena. El detalle visual queda fuera del cálculo de separaciones. Los colores por línea y sistema provienen de asignaciones explícitas del catálogo y la paleta se repite en modelos con muchos grupos. La selección y las leyendas permiten comprobar los grupos que comparten color. No se modifican el motor de cálculo, las conexiones ni el archivo de red.

## Comprobación local

Desde `web/`, con las dependencias y Chromium instalados, ejecutar

```sh
npm run build:wasm
npm run build
node --test --test-concurrency=2 tests/*.test.mjs
node --test tests/viewer5-screens.mjs
```

[Pruebas de interfaz](../web/tests/viewer5.test.mjs) · [Pruebas de referencias](../web/tests/structure.test.mjs) · [Capturas](../web/tests/viewer5-screens.mjs). El recorrido de capturas registra los tamaños del visor y escribe imágenes locales en `thoughts/industrial-viewer-5/`. Usa el rack de demostración y asignaciones ilustrativas CW 101, 102 y 103.

## Segunda entrega local · navegación y presentación

**Comandos y tema.** Pulsar Ctrl + K o ⌘ + K, escribir una parte del nombre o la categoría, elegir con las flechas y ejecutar con Enter. Escape cierra la búsqueda. El botón de luna cambia el tema del escritorio y recuerda la elección en el navegador. El fondo de la escena y el pie del PNG se controlan por separado.

**Inspección.** El resaltado al pasar el puntero usa los rangos de vértices del elemento. Probar el clic derecho sobre una bomba, una válvula o un tramo del árbol o del dibujo. En el modelo también se puede elegir un nodo para ver sus cargas. El botón superior con el nombre del aislamiento permite volver al conjunto. El historial recupera un catálogo retirado por incompatibilidad al deshacer hasta el estado donde era válido. No se escribe el catálogo en el archivo de la red.

**Vista y flujo.** Una vista guardada en Input recuerda la propiedad elegida. El catálogo y el rack se siguen cargando por separado. En Display activar **Flow direction on model**. Las flechas usan el signo del caudal hidráulico de cada tubo y se ocultan durante una edición pendiente, en la deformada, con caudal prácticamente nulo o si la vista no permite distinguir el sentido. Los equipos y el rack se muestran con acabados ilustrativos. Para reducir la carga gráfica, el detalle adicional del bonete y de las bridas se activa en redes de hasta 250 elementos.

**Exportación.** Buscar **Export view PNG**. El visor vuelve a renderizar a dos píxeles por píxel CSS, con un límite de 4096 píxeles en el lado mayor del dibujo. La leyenda se distribuye en filas y se añade al pie junto con el contexto, la medición y el aislamiento, cuando corresponden. En la captura de prueba, la ventana de 1356 × 691 con Drawing produjo un PNG de 2278 × 1232 con 15 entradas en tres filas. Si el resultado supera el límite de 32 megapíxeles o 16384 píxeles de altura, se informa el problema.

**Rendimiento.** La prueba sintética dibuja 640 elementos, entre ellos cuatro bombas y ocho válvulas, sin ejecutar un cálculo de la red. En una corrida local de Chromium con SwiftShader, la mediana de 18 intervalos de cuadro fue de 58,5 ms al cambiar entre tres vistas. Es una medición de renderizado por software y varía según el equipo. Queda pendiente contrastar la navegación interactiva en una GPU de escritorio. En redes de más de 250 elementos hay un límite de etiquetas automáticas según el área del visor. Los elementos seleccionados y apuntados mantienen la prioridad.

Para repetir las comprobaciones después de compilar, desde `web/` ejecutar

```sh
node --test tests/desk.test.mjs
node --test tests/desk-screens.mjs
node --test tests/viewer-scale.mjs
```
