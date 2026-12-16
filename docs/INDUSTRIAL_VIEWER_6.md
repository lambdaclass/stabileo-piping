# Industrial Viewer 6.0 · Separaciones frente al rack

[Seguimiento](WORKBENCH_TRACKER.md) · [Catálogo visual](VISUAL_CATALOG.md) · [Aros](../web/tests/handwheel.test.mjs) · [Envolventes](../web/tests/envelopes.test.mjs) · [Capturas](../web/tests/component-screens.mjs)

## Comparar una válvula, un soporte y un instrumento

Abrir el ejemplo de dos bombas y usar **Views → Visual catalog → Load JSON** para cargar el catálogo correspondiente. Desde **Structure → Open Stabileo…**, cargar el archivo de barras de la misma fila, con origen y giro en cero. Los datos son ficticios.

| Catálogo y referencia | Qué se comprueba con un margen de 50 mm |
|---|---|
| [Válvula](examples/component-check.json) y [barras M5 y M6](examples/component-rack.txt) | En E11, la envolvente del actuador intersecta M5. La brida de entrada queda a 12,50 mm de M6 y el cuerpo a 35,00 mm. La brida de salida y el vástago quedan fuera del margen. |
| [Accesorios](examples/accessory-check.json) y [barras M8 y M9](examples/accessory-rack.txt) | La caja girada 15° del soporte de N12 intersecta M8. La cara plana del cilindro del instrumento de N11 queda a 25,00 mm de M9. |

1. Abrir **Check clearances…**, elegir **Component envelopes** y pulsar **Scan**. **Show envelopes** dibuja en celeste los volúmenes usados en el barrido.
2. Elegir un par para seleccionar el nodo o tramo, resaltar la barra y ver la envolvente activa en ámbar. El dibujo deja lugar para la lista. **Compact** permite avanzar y retroceder con dos flechas. **List** vuelve a la fila activa.
3. Activar **Overlap, contact & review** para ocultar las separaciones positivas fuera de la tolerancia geométrica. La navegación recorre las filas filtradas.
4. En la fila **Inlet flange · E11 / M6**, abrir **Edit dimensions…** y cambiar el diámetro de 315 a 360 mm. Aplicar y volver a revisar. La misma brida ahora intersecta M6. La brida opuesta conserva su diámetro.
5. Usar **Export JSON** para descargar el barrido completo, incluidas las filas que oculte el filtro. Los cambios de modelo, ubicación, unidades, catálogo o parámetros invalidan el resultado anterior. La descarga se habilita al terminar un nuevo barrido con geometría comparable.

## Cómo interpretar los resultados

La búsqueda incluye los elementos ocultos y utiliza las posiciones originales. En el modo combinado participan los caños, los aros declarados y las envolventes explícitas. El aislamiento se aplica solo a los caños. Una pieza esquemática sin dimensiones de revisión queda fuera, aunque sea visible. Las envolventes de una misma válvula se revisan por separado frente a la estructura. No se prueban entre sí.

| Estado | Interpretación |
|---|---|
| **Overlap** | Hay solape estimado del caño o aro, o la envolvente entra en el perfil. En este último caso se muestra un guion y se exporta `gapM: null`, porque no se calcula profundidad de penetración. |
| **Contact** | Separación en torno a cero dentro de la tolerancia numérica de 0,001 mm para geometría sin corrección de arco. |
| **Review** | El desvío de discretización más la tolerancia numérica alcanza el cero. Confirmar la geometría antes de interpretar el contacto. |
| **Clear** | Separación positiva dentro del radio de búsqueda. El programa no decide si ese espacio cumple el mínimo del proyecto. |

El barrido compara cajas orientadas y cilindros de tapas planas contra las caras trianguladas de los perfiles. Las cajas de contorno globales solo descartan candidatos alejados. La comprobación final recorta cada triángulo contra el volumen, verifica contención y calcula distancias entre vértices, aristas y caras. En perfiles huecos se distingue la cavidad del material. Para un cilindro de radio R se usan 64 lados y se amplía la búsqueda en R × (1 − cos(π/64)). En perfiles circulares huecos (CHS), el contorno se aproxima con 20 lados. Al margen de búsqueda y al error del elemento se suma R exterior × (1 − cos(π/20)). Esta cota también cubre el polígono interior. La medición conserva en doble precisión la transformación de cada barra antes de aplicar la ubicación del rack.

En la [regresión de CHS](../web/tests/rack-profile.test.mjs), el diámetro de 508 mm implica un desvío máximo de 3,13 mm. En el centro de una faceta se miden 1,13 mm libres para un solape real de 2 mm. El resultado se mantiene en **Review** incluso con margen cero. Se informa la distancia a la superficie triangulada. Para decidir el contacto hay que verificar el perfil circular real.

El informe `stabileo-rack-review/1` guarda longitudes en metros. `profileArcDeviationM` corresponde al CHS y `arcDeviationM` suma ese desvío y el del aro o la envolvente. Cuando se revisan aros, `settings.valvesWithoutRimData` identifica las válvulas sin aro dimensionado. Seleccionar una fila de aro habilita **Edit handwheel…** en la pestaña de válvulas. Incluye la firma del modelo, las dimensiones declaradas y su procedencia, la firma del rack y su matriz al sistema del dibujo, los parámetros, las omisiones y los pares con sus puntos de referencia. Las firmas permiten comparar contenidos, sin autenticar la fuente. Los puntos del caño o aro están sobre su línea central. Para dos superficies separadas se exportan sus puntos próximos. Para un solape de volumen se registra un punto compartido.

## Reproducir una interferencia del volante

El ejemplo usa dimensiones ficticias en la red de dos bombas. La asignación visual de la válvula E11 conserva la función hidráulica del elemento y sus dos conexiones.

1. Abrir el ejemplo de dos bombas. Cargar [valve-rim.json](examples/valve-rim.json) desde **Views → Visual catalog → Load JSON**.
2. En **Structure**, abrir [valve-rack.txt](examples/valve-rack.txt) como referencia con giro y traslación en cero.
3. Pulsar **Check clearances…**. Con **Pipes only** y un margen de 50 mm, **Scan** encuentra cero pares. Cambiar a **Handwheel rims only** y volver a ejecutar **Scan**.
4. Seleccionar **Rim · E11 / M5**. El inspector identifica la válvula, el explorador indica M5 y la cámara encuadra el punto de interés. El aro llega a X = 6,200 m y la cara de la barra está en X = 6,195 m. La separación estimada es de −5,00 mm.
5. En el origen de la referencia, cambiar X a −0,005 m. La ubicación sigue la convención de exportación de cargas. El perfil se desplaza 5 mm hacia X positivo en el dibujo. Repetir la revisión. La tangencia se marca **Review**.
6. Seleccionar E11, abrir **Catalog**, cambiar **Roll** a 90° y aplicar. El resultado anterior se descarta al cambiar el catálogo. El nuevo barrido de aros encuentra cero pares.

## Geometría del aro

La revisión usa la geometría original, aunque se oculten elementos o se aplique un corte. Los perfiles se sitúan con la transformación de la referencia estructural. Los tramos siguen usando el diámetro exterior y el aislamiento opcional. La casilla de aislamiento queda deshabilitada al elegir solo aros.

Un volante participa únicamente si tiene un aro de sección circular con las tres dimensiones declaradas. La posición y el giro coinciden con el dibujo. El recuento de válvulas con datos permite detectar omisiones. Una válvula dibujada con proporciones esquemáticas queda fuera del barrido de aros.

La línea central del aro se aproxima con 128 cuerdas. Para el radio de la línea central R, el desvío máximo respecto del arco es R × (1 − cos(π/128)). En el ejemplo es de unos 0,0572 mm. El filtro espacial y la distancia de revisión incluyen este margen. Las separaciones cuyo valor absoluto no supera ese desvío más 0,001 mm se marcan **Review**. La indicación de error geométrico se refiere solo a las cuerdas. No incorpora tolerancias de fabricación, errores de montaje ni incertidumbre de la referencia.

**Límites.** La separación se estima entre el aro y las caras trianguladas del perfil. Una cifra negativa indica un solape estimado. El indicador gráfico une el eje de la sección del aro y la cara próxima. El aro por sí solo excluye radios, vástago, cuerpo y bridas. Las demás piezas requieren envolventes propias. Tampoco evalúa el espacio necesario para operar el volante. Cero pares dentro del margen no certifica que la instalación esté libre de interferencias. El cálculo de esfuerzos y la red guardada no cambian.

## Alcance y reproducción

Las cajas y los cilindros son envolventes declaradas a partir de medidas de proyecto. Pueden incluir espacio vacío. No se importan superficies CAD del fabricante. No hay comprobación automática entre componentes, barrido de montaje o análisis de movimientos de operación. La referencia del rack sigue siendo visual. El motor no deduce rigideces de los perfiles.

Para repetir las comprobaciones desde `web/` con el módulo WASM compilado y Chromium de Playwright disponible, ejecutar

```sh
npm run build
node --test --test-concurrency=2 tests/*.test.mjs
node --test tests/component-screens.mjs tests/viewer6-screens.mjs
```

## Alcance de las pruebas estructurales

Los [tres casos de rack](../crates/piping-stress/src/lib.rs) se ejecutan desde la raíz con `cargo test --release --locked -p piping-stress --lib rack_`. Al caso axial se suman dos referencias analíticas lineales.

- **Voladizo de 3 m con seis resortes distintos.** En dos inclinaciones se calcula la respuesta libre `q` a fuerzas y momentos en los seis ejes. Al agregar los resortes y aplicar además la carga `Kq`, debe recuperarse esa respuesta. Se resta la corrida sin carga puntual para cancelar el peso propio.
- **Unión de un caño de 4 m y una barra inclinada de 3 m.** Se vinculan los dos extremos coincidentes y se calculan las cargas necesarias para cada traslación o giro independiente mediante la rigidez analítica de ambas barras. Se comparan los movimientos a ambos lados de la unión y las fuerzas y momentos en los dos anclajes.

Estos ensayos usan modelos construidos en las pruebas. Falta contrastar un rack de varios apoyos con una referencia estructural externa antes de automatizar la transferencia de rigideces desde la estructura.
