# Industrial Viewer 4.0

Esta etapa continúa [Workbench 3.0](WORKBENCH_3.md). El [registro de entregas](WORKBENCH_TRACKER.md) identifica los commits y las pruebas. Las opciones del visor no modifican las entradas del cálculo.

## Recorrido con el ejemplo de dos bombas

1. Abrir **Model** sin selección. Los equipos, la búsqueda y los chequeos fallidos quedan en el explorador. **Line data** despliega el resumen. Al seleccionar un elemento aparece su inspector. **Z** alterna entre el dibujo y el espacio de trabajo anterior.
2. Seleccionar **PUMP_A**, pulsar **Zoom** y abrir **Loads**. Cambiar a un caso de operación para consultar los dos nodos, las cargas aplicadas, las reacciones y las traslaciones disponibles. Comprobar los rótulos de ejes y unidades. El inspector distingue la carga base del aporte exclusivo de la condición OPE. En operación, la reacción sobre el caño incluye la corrección de la parte térmica. La hoja de transferencia usa la reacción sin ese ajuste y expresa la carga del caño sobre la estructura en los ejes del rack. Las magnitudes pueden diferir incluso con rotación cero.
3. En **Results → Pump loads**, probar **Drive** para ver el motor, acoplamiento, voluta y bancada. Las boquillas conservan las posiciones del modelo. Cuando el centro es inferido, se desplaza el cuerpo del dibujo para liberar la cara de aspiración. El origen de momentos se mantiene. Las proporciones del conjunto son esquemáticas.
4. Pulsar **Catalog** al pie del explorador. Elegir una válvula o un nodo para un accesorio. Completar especificación, fuente y revisión del catálogo, cargar medidas en mm y aplicar. En **Line** asignar sistema y línea a cada tramo. El árbol admite búsqueda por nombre, aislamiento y selección. Los elementos sin asignar siguen accesibles. Ver [formatos, familias y restricciones](VISUAL_CATALOG.md).
5. En **Structure → Demo rack → Check clearances…**, elegir un margen y pulsar **Scan**. Abrir una fila para ubicar el tramo y la barra. Cambiar la aislación exige repetir el barrido. En el ejemplo, E12 y M7 tienen 35,85 mm entre acero y perfil. Con 50 mm de aislación el valor estimado pasa a −14,15 mm.
6. En **Views**, medir un tramo, un par de tramos o un tramo contra una barra seleccionada. Al recuperar una cota se vuelve a medir. El navegador guarda las referencias por nombre y geometría de la red. Al cambiar coordenadas o conectividad se usa otra colección. Para recuperar una cota a una barra, cargar el mismo perfil con su ubicación original y mostrar la estructura. Borrar los datos locales del navegador elimina las cotas.

### Espacio de dibujo

En Chromium, con el ejemplo inicial y una ventana de 1356 × 691 píxeles CSS, el área de dibujo mide 1108 × 480 sin selección. Al abrir el inspector de cargas mide 865 × 480 y con Focus mide 1356 × 571. Son medidas del visor, excluidas las barras. El tamaño depende de la ventana, los paneles y la distribución activa.

### Alcance del barrido

Se indexan las cajas de los perfiles colocados y se consultan los candidatos de cada recorrido original, incluidos los tramos ocultos. El barrido aproxima el tubo por su diámetro exterior y las curvas por segmentos. El resultado ordena las separaciones estimadas de menor a mayor. Las barras sin perfil y los recorridos no disponibles se informan como omitidos. Quedan fuera los volúmenes reales de accesorios, equipos y herrajes. Una distancia negativa indica solape estimado y no mide penetración dentro de un sólido. Una lista vacía no certifica ausencia de interferencias.

## Comparar desplazamientos con la estructura

1. En **Reports**, cargar el modelo de destino de las cargas. El rack de referencia de **Structure** no define ese destino.
2. Elegir un caso OPE o SUS resuelto y un apoyo vinculado a un nodo de destino. Abrir **Supports → Relative motion**. Se requieren una hoja convergida y una traslación disponible. No se interpolan resultados sobre barras.
3. Ingresar desplazamientos manualmente o descargar **Template**. Para cada nodo con movimiento conocido completar los tres valores de `xyz` en milímetros y ejes globales del rack. Eliminar filas sin datos. No reemplazar resultados ausentes por ceros.
4. Importar con **Load JSON**. Se comprueban caso, modelo, revisión, ejes, unidades, nodos, duplicados y valores numéricos. La revisión depende del archivo estructural, ubicación, tolerancia, vinculaciones y fragmento exportado. Ayuda a detectar mezclas de archivos. No autentica el cálculo de origen. Una importación rechazada mantiene la anterior. **Clear** vuelve al ingreso manual.
5. El resultado es la traslación del caño menos el desplazamiento estructural rotado a ejes del caño. La traslación del origen no interviene en la transformación de vectores. La entrada importada se asocia a la exportación activa y al caso. Repetir la carga al regenerar la exportación.

La plantilla es un intercambio de datos para revisión. El usuario debe verificar la correspondencia entre condiciones de carga. El visor no resuelve la estructura ni incorpora su rigidez a la red.

## Verificación reproducible

Desde `web`, con WASM, dependencias y Chromium de Playwright disponibles, ejecutar los siguientes comandos.

```sh
npm run build
node --test --test-concurrency=2 tests/*.test.mjs
node --test tests/industrial-screens.mjs
```

Las [capturas reproducibles](../web/tests/industrial-screens.mjs) se guardan en `thoughts/industrial-viewer-4/` localmente. El ejemplo del catálogo usa una válvula de 350 mm para ilustrar la edición. Esa medida no proviene de una ficha de fabricante.

## Pendientes de ingeniería

- Contrastar dimensiones de planta con fichas de fabricantes y revisiones identificables antes de usarlas como geometría de fabricación.
- Extender el barrido a volúmenes de equipos, válvulas, bridas y soportes con geometría y tolerancias verificables.
- Validar el acoplamiento multiaxial con un modelo independiente y contrastar la transferencia con resultados estructurales de referencia. La prueba axial de STR-05 cubre un caso lineal limitado.
- Mantener visibles las [diferencias conocidas de validación](KNOWN_ISSUES.md) hasta resolverlas en el motor de cálculo.
