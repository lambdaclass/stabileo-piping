# Industrial Viewer 7.0 · Separaciones entre componentes

[Seguimiento](WORKBENCH_TRACKER.md) · [Catálogo](VISUAL_CATALOG.md) · [Pruebas](../web/tests/piping-scan.test.mjs) · [Recorrido visual](../web/tests/viewer7-screens.mjs)

## Recorrido con el ejemplo de dos bombas

1. Abrir **Views → Visual catalog → Load JSON** y elegir [piping-check.json](examples/piping-check.json). Las dimensiones y los desplazamientos del ejemplo son ficticios.
2. Usar **Views → Scan piping…**. Se puede trabajar sin una estructura cargada. Con **All declared geometry**, aislamiento activo, 50 mm de búsqueda y las uniones excluidas, aparecen dos pares.
3. Elegir el primer par. El actuador de E11 en ámbar se superpone con la envolvente del instrumento de N11 en rosa. **Edit A…** y **Edit B…** abren las dimensiones de cada pieza. El anclaje y el desplazamiento del catálogo determinan la posición de la envolvente.
4. Activar **Compact** y avanzar al par siguiente. La separación del soporte de N11 a E12 es de 75,85 mm al acero y 25,85 mm al aislamiento. Volver con **List**, desactivar el aislamiento y pulsar **Scan**. Este par sale del margen de 50 mm.
5. Cambiar **Within** o el alcance y repetir **Scan**. El filtro de incidencias solo modifica la navegación. **Export JSON** incluye todos los pares del último barrido válido, incluso si están filtrados.

## Qué se compara

- **Tramos y aros.** Se busca la distancia entre los ejes discretizados y se descuentan los radios de ambos recorridos. Se agrega el espesor de aislamiento de cada caño si está habilitado. Los extremos son redondeados. Los codos adyacentes se reparten por mitades y las reducciones declaradas se omiten como tramos de diámetro constante.
- **Recorrido y envolvente.** Se recorta cada segmento contra los planos de la caja o cilindro de tapas planas. Fuera del volumen se comparan proyecciones de extremos y distancias a las aristas. Al entrar el eje en una envolvente, su distancia al volumen es cero. El valor negativo que resulte al descontar el radio es solo una estimación.
- **Dos envolventes.** El recorte en ambos sentidos permite identificar contención y separar contacto de solape. Entre superficies separadas se incluyen los mínimos entre aristas. Para sólidos superpuestos el informe da `gapM: null`. El punto de enfoque se toma de la intersección, sin calcular la profundidad de penetración.

Se incluyen las piezas ocultas en su posición original. El árbol de cajas descarta pares lejanos y cada par candidato se procesa una vez. La búsqueda suma el error de las cuerdas de ambos elementos y una tolerancia de 0,001 mm. Se marca **Review** cuando el error de discretización puede cambiar el signo de la separación. **Clear** indica separación positiva. El usuario debe comprobar el mínimo de proyecto.

## Exclusiones y trazabilidad

Por defecto se excluyen los pares de caños que comparten un nodo y las piezas ancladas al mismo tramo o al mismo nodo. Esta decisión afecta a la pareja completa, incluso lejos de la unión. Activar **Include connected pipes and same-anchor parts** para revisarlas. Un nodo y un tramo con el mismo ID son anclajes distintos. Otros contactos intencionales, por ejemplo un apoyo y el caño sobre el que actúa, pueden aparecer en la lista.

El informe `stabileo-piping-review/1` usa metros. Cada par remite por los índices `i` y `j` a dos entradas de `items`, desde cero. Se incluyen la firma de la red y del catálogo cargado, los recorridos o dimensiones declarados, los ajustes, las exclusiones de candidatos por motivo y los tramos sin geometría en el alcance. Una válvula con una sola envolvente cuenta como tramo representado. Verificar en `items` qué partes se declararon.

El barrido es una ayuda para inspeccionar el diseño. Las formas esquemáticas sin datos de revisión quedan fuera. No se evalúan movimientos térmicos, espacio de mantenimiento ni sólidos CAD de fabricante. El cálculo de tensiones y la red guardada permanecen intactos. Para revisar perfiles de una estructura sigue disponible [Structure → Check clearances…](INDUSTRIAL_VIEWER_6.md).

## Alcance en uniones y caras compartidas

El chequeo entre caños, la medición y la revisión del rack prolongan el diámetro nominal de cada tramo hasta el nodo de una tee o transición. El recorte de dibujo deja lugar para la pieza en pantalla. Para medir se conserva el recorrido completo, salvo en curvas, donde se sigue la geometría del codo. Esto evita un hueco en la unión. Una protuberancia, un refuerzo o un cuerpo más ancho que esa aproximación requiere una envolvente adicional.

Las caras coincidentes se recortan con una tolerancia local de 10⁻¹⁰ m para evitar perder aristas por redondeo. Dos volúmenes idénticos superpuestos cuentan como solape. Dos caras que apenas se tocan cuentan como contacto.

Cuando el par contiene dos piezas editables, **Edit A…** y **Edit B…** abren cada envolvente o volante en su sección del catálogo. Un caño y un volante ofrecen la edición del volante.
