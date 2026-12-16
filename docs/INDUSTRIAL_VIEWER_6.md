# Industrial Viewer 6.0 · Primera entrega local

[Seguimiento](WORKBENCH_TRACKER.md) · [Catálogo visual](VISUAL_CATALOG.md) · [Pruebas](../web/tests/handwheel.test.mjs)

## Reproducir una interferencia del volante

El ejemplo usa dimensiones ficticias en la red de dos bombas. La asignación visual de la válvula E11 conserva la función hidráulica del elemento y sus dos conexiones.

1. Abrir el ejemplo de dos bombas. Cargar [valve-rim.json](examples/valve-rim.json) desde **Views → Visual catalog → Load JSON**.
2. En **Structure**, abrir [valve-rack.txt](examples/valve-rack.txt) como referencia con giro y traslación en cero.
3. Pulsar **Check clearances…**. Con **Pipes only** y un margen de 50 mm, **Scan** encuentra cero pares. Cambiar a **Handwheel rims only** y volver a ejecutar **Scan**.
4. Seleccionar **Rim · E11 / M5**. El inspector identifica la válvula, el explorador indica M5 y la cámara encuadra el punto de interés. El aro llega a X = 6,200 m y la cara de la barra está en X = 6,195 m. La separación estimada es de −5,00 mm.
5. En el origen de la referencia, cambiar X a −0,005 m. La ubicación sigue la convención de exportación de cargas. El perfil se desplaza 5 mm hacia X positivo en el dibujo. Repetir la revisión. La tangencia se marca **Review**.
6. Seleccionar E11, abrir **Catalog**, cambiar **Roll** a 90° y aplicar. El resultado anterior se descarta al cambiar el catálogo. El nuevo barrido de aros encuentra cero pares.

## Qué se compara

La revisión usa la geometría original, aunque se oculten elementos o se aplique un corte. Los perfiles se sitúan con la transformación de la referencia estructural. Los tramos siguen usando el diámetro exterior y el aislamiento opcional. La casilla de aislamiento queda deshabilitada al elegir solo aros.

Un volante participa únicamente si tiene un aro de sección circular con las tres dimensiones declaradas. La posición y el giro coinciden con el dibujo. El recuento de válvulas con datos permite detectar omisiones. Una válvula dibujada con proporciones esquemáticas queda fuera del barrido de aros.

La línea central del aro se aproxima con 128 cuerdas. Para el radio de la línea central R, el desvío máximo respecto del arco es R × (1 − cos(π/128)). En el ejemplo es de unos 0,0572 mm. El filtro espacial y la distancia de revisión incluyen este margen. Las separaciones cuyo valor absoluto no supera ese desvío más 0,001 mm se marcan **Review**. La indicación de error geométrico se refiere solo a las cuerdas. No incorpora tolerancias de fabricación, errores de montaje ni incertidumbre de la referencia.

**Límites.** La separación se estima entre el aro y las caras trianguladas del perfil. Una cifra negativa indica un solape estimado. El indicador gráfico une el eje de la sección del aro y la cara próxima. Este control excluye los radios del volante, el vástago, el cuerpo, las bridas y los demás accesorios. Tampoco evalúa el espacio necesario para operar el volante. Cero pares dentro del margen no certifica que la instalación esté libre de interferencias. El cálculo de esfuerzos y la red guardada no cambian.
