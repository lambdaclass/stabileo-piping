# Workbench 9 · Desvíos en una línea existente

## Probar el ejemplo

1. Abrí [Corridor 17](examples/blocked-corridor.json) desde **Model → Open**. Un caño DN 150 de 10 m atraviesa el volumen reservado para un equipo. Los dos extremos están anclados.
2. Seleccioná E1 en el árbol. En **Properties → Reroute…**, conservá los valores de 1 m y 50 mm y la comparación con apoyos. Para una cadena, seleccioná los tramos con Ctrl y abrí **Reroute around obstacles…**.
3. Revisá la proyección **XY**. La línea punteada es el recorrido actual. Los triángulos indican apoyos propuestos. Seleccioná una fila para ver los motivos de falla o los avisos de esa alternativa.
4. **Study JSON** guarda el análisis antes de editar. **Apply & solve** aplica la alternativa seleccionada, vuelve a calcular y permite deshacer el cambio completo con **Undo**.

En la prueba del ejemplo se compararon 12 desvíos y la red original. La alternativa de menor costo estimado que pasó los controles de la red se desplazó 1,564 m hacia −Y. Agregó 3,128 m de recorrido entre nodos, cuatro codos de radio 229 mm y dos apoyos sin fricción. El costo estimado de la red fue de USD 3.410, unos USD 1.238 adicionales. La prueba de navegador exige que el costo y la utilización máxima coincidan al aplicar el cambio, que no queden colisiones con el volumen reservado y que los dos anclajes permanezcan intactos.

## Usar las vigas disponibles

Abrí la misma red y cargá [el rack del corredor](examples/corridor-rack.txt) desde **Structure → Open Stabileo…**. Dejá visible el archivo, con la colocación original. Abrí de nuevo **Reroute…** en E1. El encabezado debe mostrar ocho perfiles y cero omitidos. La estructura de demostración, una referencia oculta o la ausencia de un archivo dejan activa la modalidad de apoyos equidistantes.

Con el rack visible se compararon siete alternativas. Solo el recorrido hacia −Y encontró dos vigas transversales disponibles. El trazado elegido ubicó N7 sobre M7 a 3,4 m y N8 sobre M8 a 6,6 m del origen. El espacio desde la cara superior de cada viga hasta el exterior del caño es de 145,85 mm. Al bajar **Max. gap above beam** de 250 a 100 mm, ambas posiciones dejan de ser elegibles. La búsqueda sigue mostrando los recorridos sin apoyos nuevos. No inventa apoyos en otras posiciones.

El estudio usa vigas horizontales transversales con perfiles H, I, RHS o rectangulares explícitos, sin giros de sección ni ejes locales personalizados. Exige margen para el radio exterior con aislamiento en los extremos y en las tangencias. Por defecto ensaya apoyos simples y pares. El número de apoyos nuevos y la cantidad de posiciones a investigar se eligen por separado. El JSON conserva la geometría de referencia empleada, las estaciones, los ID de viga y la separación medida. Verificá los datos del archivo antes de compartirlo.

La representación del apoyo hasta la cara superior de la viga dura durante la sesión y depende de la colocación. Mover o quitar la referencia descarta esa asociación gráfica. La red guarda los apoyos en sus coordenadas. La asociación gráfica no transfiere fuerzas al rack. Para calcular desplazamientos con un modelo estructural que incluya las propiedades necesarias, usá el [intercambio estructural](STRUCTURE_2.md).

## Comparar recorridos, espesores y montaje

Con el rack del ejemplo, marcá **10S** y **80** junto a **Also try Sch**. Se conserva como alternativa el espesor original de cada tramo. Cada cédula adicional se prueba sobre toda la selección, incluidos los codos y las conexiones hasta los extremos fijos. Si dejás solo el DN original seleccionado, se mantienen el diámetro nominal y el exterior. El estudio descarta secciones que no están en el catálogo. El motor recalcula la red completa para cada combinación.

El modelo ya incluye un costo básico por apoyo. Usá **Extra shoe** y **Extra steel** para sumar únicamente los adicionales de montaje por apoyo nuevo en USD. Ambos comienzan en cero. Los valores se usan para el orden y el total del estudio. El presupuesto de la red guardada sigue usando los costos del motor. En el JSON, `result.cost` es el estimado del motor, `shoes` y `steel` son adicionales para toda la alternativa y `total` es la suma. Los precios unitarios quedan en `pricing`. El campo `schedule` falta si se conservan las cédulas originales, registradas en `originalSchedules` en orden de recorrido.

Con USD 90 y 75 de ejemplo por cada apoyo nuevo se ensayan 21 combinaciones además del modelo original. Tres pasan los controles de la red. Las tres incluyen dos apoyos sobre M7 y M8 y tienen USD 330 adicionales de montaje.

| Cédula | Total estimado USD | Utilización máxima | Velocidad máxima m/s |
|---|---:|---:|---:|
| 10S | 2.887 | 17,80 % | 0,244 |
| 40 | 3.740 | 8,51 % | 0,268 |
| 80 | 4.585 | 5,82 % | 0,297 |

Hay opciones más baratas que fallan los controles. Antes de aplicar otro espesor, revisá la clase de línea, la especificación de material, la presión admisible, las tolerancias y las transiciones en las uniones. El cambio exige confirmación. El ensayo de navegador aplica la opción 80 y contrasta las cédulas, la utilización y el costo base con la fila elegida.

## Aplicar límites del rack durante la búsqueda

Con la geometría del rack visible, elegí **Load rack study…** y cargá [el modelo estructural del corredor](examples/corridor-study.json). Marcá 10S y 80 además del espesor original 40. Ingresá USD 90 por zapata y USD 75 por acero adicional. Volvé a comparar. La columna **Network** conserva el resultado propio de la red. **Rack limit** muestra la máxima utilización de los límites de proyecto en las barras del modelo estructural.

La prueba de navegador calcula 21 desvíos y la red original. En el desvío −Y con los dos apoyos, gobierna el corte local Z de la barra 9 del modelo de cálculo, parte de la viga M7 del modelo geométrico. El límite ilustrativo es 1,85 kN.

| Cédula | Costo estimado con extras | Corte absoluto | Utilización del límite | Selección |
|---|---:|---:|---:|---|
| 10S | USD 2.887 | 1,164 kN | 62,9 % | Menor costo entre las elegibles |
| 40 | USD 3.740 | 1,615 kN | 87,3 % | Elegible |
| 80 | USD 4.585 | 2,090 kN | 113,0 % | Excluida por corte |

El archivo de hasta 4 MiB contiene un estudio de [acoplamiento estructural](STRUCTURAL_COUPLING.md) en coordenadas de planta, sin transformación de colocación. También se admite un pedido que incluya el campo `study`. Se toma siempre la red activa. Prepará el pórtico con sus condiciones de borde, las cargas externas previstas, las conexiones originales y límites explícitos para todas las barras. Incluí el peso propio en las cargas del pórtico cuando corresponda. No dupliques las reacciones del caño. El ejemplo tiene dos columnas adicionales en los anclajes y excluye el peso del rack. Las propiedades torsionales de los perfiles abiertos se aproximan con la fórmula de pared delgada.

Cada viga horizontal elegible de la referencia debe tener sus extremos conectados mediante barras colineales del pórtico. Cada descanso nuevo requiere un único nodo de cálculo en la proyección vertical sobre el eje de esa viga, con tolerancia de 1 µm y continuidad hasta ambos extremos. Se agrega el brazo vertical hasta el eje de la cañería. Revisá también perfiles, materiales, ubicación, orientación de ejes y vínculos. Una coincidencia geométrica por sí sola no garantiza equivalencia entre los modelos.

La búsqueda vuelve a resolver el acoplamiento para cada condición y combinación. Con el estudio activo, la aplicación de una propuesta requiere costo disponible, resultado favorable de la red, límites satisfechos y contacto de todos los asientos verticales, incluidos los existentes, en cada estado final informado. Un cálculo incompleto inhabilita esa fila. **Study JSON** conserva entradas, vínculos, resultados, advertencias y razones de exclusión. **Remove study** descarta esos resultados y permite volver a comparar solo la red. El estudio de rack se usa durante la comparación y queda separado del modelo editable.

El control de barras es una comparación con límites de proyecto. Quedan fuera la estabilidad de segundo orden, las uniones, los estados intermedios de fricción y la verificación normativa de la estructura. La comparación acoplada tampoco modifica el cálculo de tensiones de la red.

### Control del resultado acoplado

La lectura del estudio comprueba las referencias de sección, los nodos y la asignación de un único grupo de límites positivos a cada barra. El nombre Base se reserva para la combinación original.

Antes de ordenar por costo, la aplicación verifica los estados finales declarados, las seis componentes de cada conexión, la apertura firmada, el giro y el momento del brazo, los residuos de fuerza y movimiento y el equilibrio del pórtico condensado. Para este último se acota la diferencia entre el movimiento recuperado y el interno con los residuos comunicados por el cálculo. En apoyos con fricción se distingue la normal del asiento de la fuerza de las caras laterales. Una guía puede levantarse y seguir transmitiendo fuerza. Se comprueban los extremos de cada ciclo de fricción.

En la sección crítica se comprueba el extremo orientado, la posición del corte, el perfil y la utilización a partir de las seis acciones simultáneas. La selección del corte sigue a cargo del motor. Si dos redes diferentes reciben el mismo identificador del cálculo, se retiran ambas filas de la selección. Los identificadores comprueban coherencia interna y carecen de garantía de autenticidad.

El orden de costos corresponde al análisis lineal. El JSON conserva `designVerdict: null`. Verificá la estabilidad y los efectos de segundo orden antes de usar los momentos para diseño.

## Comparar diámetros y hasta cuatro descansos

1. Abrí [Corridor 17](examples/blocked-corridor.json) y cargá [el rack de cuatro vigas transversales](examples/corridor-four.txt). Conservá la posición de origen. Seleccioná E1 y abrí **Reroute…**.
2. Ingresá 1,7 m de desplazamiento mínimo y cuatro en **Max. new rests**. La tubería pasa a Y = −1,7 m en la opción −Y. Las cuatro vigas tienen nodos de cálculo sobre esa línea a X = 2, 4, 6 y 8 m.
3. Agregá DN 100, 125 y 200 al DN 150 original y las cédulas 10S y 80 a la original 40. Ingresá USD 90 en **Extra shoe** y USD 75 en **Extra steel**.
4. Con **Load rack study…** cargá [el pórtico y sus límites ilustrativos](examples/corridor-four-study.json). El ejemplo excluye el peso del rack. Pulsá **Compare routes**. Los filtros permiten ver las propuestas elegibles, con límites excedidos, con despegue o con datos insuficientes. Una fila puede tener despegue y exceso a la vez. Un triángulo naranja con el ID del nodo marca los descansos nuevos que perdieron contacto. El detalle identifica los casos y combinaciones de despegue. El caso que gobierna la barra puede ser diferente. **All** incluye la red actual.
5. Cambiá solo la zapata a USD 525 y pulsá **Update costs**. Se actualizan los precios y la selección sin resolver otra vez la misma geometría. El botón de aplicar vuelve a pedir confirmación. Si cambiás los DN, las cédulas, la geometría, el número de apoyos o el estudio, se descartan los cálculos anteriores.

El ejemplo compara 228 desvíos. En −Y se combinan los cuatro DN, las tres cédulas y los 16 subconjuntos de estaciones. Las otras tres direcciones no ofrecen vigas elegibles. Hay 34 desvíos elegibles con los límites cargados. Al empatar los costos, el orden favorece la menor utilización de las barras entre opciones elegibles.

| Adicional por apoyo | Menor costo estimado | Alternativa | Apoyos |
|---:|---:|---|---:|
| USD 165 | USD 2.859,59 | DN 100, Sch 10S | 3 |
| USD 600 | USD 4.144,06 | DN 200, Sch 10S | 2 |

El punto de cambio se ubica en aproximadamente USD 579,48 por descanso. El intervalo estima el cruce de los costos sin redondear comparando el costo base más el adicional por la cantidad de apoyos nuevos de cada alternativa elegible. La selección compara los totales a centavos, por lo que puede haber empate cerca del cruce. Solo cambia ese adicional común. El JSON incluye los extremos finitos del intervalo en `extraUsdPerRest`, el DN y el radio de codo nuevo de cada propuesta en `rows[].dn` y `rows[].radius`. El radio de nivel superior corresponde al DN original.

Al cambiar el DN se reconstruyen el trazado, los cuatro codos nuevos, la envolvente exterior con aislación, las posiciones de descanso y los cálculos hidráulico, mecánico y estructural solicitados. Los radios existentes se conservan y requieren revisión. La selección no cambia equipos ni incorpora reductores. Una conexión a equipo, a una sección importada o a otro diámetro que requiera una transición descarta ese DN. Verificá las conexiones terminales y la clase de línea antes de aceptar.

## Vigas obligatorias, reservas y alternativas de montaje

1. Abrí [Corridor 17](examples/blocked-corridor.json) y cargá [el rack de seis vigas](examples/corridor-six.txt). Seleccioná E1 y abrí **Reroute…**. Usá **Min. offset** de 1,7 m y hasta cuatro apoyos nuevos. Mantené DN 150, Sch 40, 50 mm de separación y 250 mm de espacio máximo hasta la viga.
2. Agregá USD 90 por zapata y USD 75 por acero. Cargá [el modelo de cálculo](examples/corridor-six-study.json). Los límites son ilustrativos y no se incluyó el peso propio del rack.
3. Con **Station limit** en seis, compará y elegí la vista XY. En −Y se ensayan 57 subconjuntos de cero a cuatro descansos sobre seis posiciones. Las otras tres direcciones agregan un trazado sin nuevos apoyos cada una. Entre los 60 desvíos, 15 cumplen los filtros. El de menor costo usa M24 y M27 a 3 y 7 m, por USD 3.774,29. La utilización máxima del pórtico es 70,4 % en M33.
4. En **Backups in this study**, elegí **Without M24** para ir a la alternativa elegible más económica entre las que ya se calcularon sin ese apoyo. Volvé con **Best**. Cada botón considera una viga por vez y mantiene las demás restricciones. El costo adicional se calcula con los totales redondeados a centavos. Un empate favorece la menor utilización del pórtico cuando se cargaron sus límites.
5. Para reservar la viga durante toda la búsqueda, escribí M24 en **Keep clear of rests** y repetí la comparación. La viga sigue presente en la estructura y en los controles de interferencia. Quedan 34 desvíos y la mejor opción requiere tres apoyos por USD 4.059,29. Probá **Reset beams**, bajá el límite a cuatro posiciones y repetí. El muestreo deja afuera M24 y M27, también con un sobrecosto de USD 285. Si agregás ambas a **Require rests on**, vuelven a estar disponibles y cada propuesta debe usar las dos.

**Station limit** admite de cuatro a ocho posiciones por diámetro y dirección. Las reservas se aplican primero. Si varias vigas coinciden dentro de 1 µm se considera una, priorizando la obligatoria. La búsqueda descarta direcciones sin todas las posiciones obligatorias. Si sobran posiciones opcionales, se toman índices equiespaciados entre los extremos de la lista ordenada, o el del medio si solo queda un lugar. Se prueban todos los subconjuntos permitidos sobre esas posiciones. Ocho posiciones y cuatro apoyos como máximo dan 163 subconjuntos por cédula sin restricciones. **Stop search** descarta el cálculo parcial.

El JSON registra las restricciones en `options.stations`. Cada entrada de `stationSearches` identifica las vigas disponibles, las posiciones distintas después de las reservas, las consideradas, las obligatorias faltantes y los conteos por DN y sentido. Los casos descartados antes de buscar apoyos figuran en `rejected`. `beamSensitivity` vincula cada alternativa de respaldo con el índice de su fila en `rows`, empezando en cero. `noneInStudy` indica que ninguna propuesta elegible de la muestra evita ese apoyo. Repetí con una reserva para permitir un muestreo diferente.

## Cómo se generan las alternativas

- La selección debe ser una cadena orientada y plana de tramos paralelos a los ejes globales, con un único DN y secciones de catálogo. Los extremos conservan su ubicación y dirección de conexión. Solo se trasladan nudos interiores libres, sin carga, derivación, demanda ni movimiento impuesto. Dividí la selección en los apoyos existentes. Las secciones importadas, los accesorios asignados y los datos de tensiones que no pueden reasignarse impiden el cambio.
- Para un tramo recto se ensayan los dos sentidos de cada eje perpendicular. Para una cadena con cambios de dirección se ensayan los dos sentidos de la normal al plano. El desplazamiento mínimo se amplía según los radios de los codos, el aislamiento, el diámetro exterior, el margen del obstáculo y la separación pedida. Cada codo nuevo agrega una pérdida hidráulica. El último tramo de cada división conserva el ID y la pérdida original.
- La búsqueda ensaya de cero a cuatro apoyos nuevos sobre la parte recta del tramo horizontal trasladado más largo. El máximo inicial es dos. Sin vigas de referencia los apoyos se distribuyen uniformemente. Se revisan las cajas de obstáculos y las distancias entre tramos sin nodo compartido. El cálculo acoplado evalúa la red completa para cada propuesta restante.
- El orden por costo solo considera los desvíos con resultado favorable y costo disponible. La alternativa actual se informa aparte. Una propuesta sin convergencia queda inhabilitada. Sin estudio estructural, una falla o un control incompleto exige confirmar expresamente la edición. Cambiar un dato invalida la comparación. Antes de aplicar, se verifica que la red siga vigente y que la geometría propuesta corresponda al cálculo exportado.

## Alcance

La búsqueda compara un conjunto discreto de alternativas. Puede existir una solución más económica con otras posiciones de apoyo, distancias o recorridos. Los codos interiores de 90° se representan con 48 cuerdas cada uno. La distancia a las cajas de obstáculos y a las cajas envolventes de los perfiles se minimiza por segmento y se descuenta la flecha máxima de la cuerda, el radio exterior, el aislamiento y el margen declarado. El uso de cajas puede descartar opciones que entren en el hueco de un perfil. Los elementos sin perfil se cuentan como omitidos. Para comprobar distancias entre tuberías se recortan las rectas hasta la tangencia y se comparan también los arcos de la selección y de los caños vecinos. Se considera el mayor radio exterior aislado de ambos lados del codo y se descuenta la flecha de cada arco. Cada mitad del arco se asigna a su tramo. Los pares de tramos que comparten nodo se excluyen. Hay que revisar las conexiones extremas, los cuerpos de equipos, los accesorios y el espacio de operación. Los apoyos propuestos necesitan verificación de ubicación, capacidad y cargas sobre el rack. El costo es la estimación del modelo. El estudio no cotiza la obra ni autoriza su construcción.

## Comparar perfiles y posiciones de apoyo

Con Corridor 17 abierto, cargá [el pórtico A](examples/corridor-rack.txt) sin desplazarlo ni girarlo. En **Reroute…** sobre E1, marcá 10S y 80 además de la cédula original 40, cargá [el estudio A](examples/corridor-study.json) y ejecutá **Compare routes**. En **Compare rack profiles…**, elegí juntos [el pórtico B](examples/corridor-rack-h180.txt) y [su estudio](examples/corridor-study-h180.json).

El TXT define la geometría de referencia. El JSON define el modelo de cálculo, las cargas y los límites. Ambas variantes deben partir de las mismas definiciones de sección y material, topología, vínculos y combinaciones. Se admiten reasignaciones de perfil en vigas horizontales rectas sin giro. Se comprueba la continuidad de los elementos del pórtico a lo largo de cada viga. Pueden cambiar las cargas del pórtico y los límites de los elementos que cambian de perfil. La pantalla señala los cambios en esos registros.

Cada búsqueda calcula sus propias interferencias, posiciones posibles y alternativas. Con el máximo de 250 mm hay 22 propuestas comunes, incluida la original. **Pipe pass** muestra las tres que pasan el cálculo de red. Las tres son DN 150 hacia −Y, con apoyos en M7 y M8. La distancia libre del tubo a cada viga pasa de 145,85 mm a 175,85 mm. La tabla muestra la máxima relación entre la solicitación y el límite declarado en cada pórtico.

| Cédula | A, canto de 240 mm | B, canto de 180 mm |
| --- | ---: | ---: |
| 10S | 62,95 % | 63,02 % |
| 40 | 87,31 % | 87,42 % |
| 80 | 112,95 % | 113,09 % |

- Probá un máximo de 160 mm y repetí las dos búsquedas. **Only A or B** permite revisar las disposiciones que desaparecen en B. Una raya en la columna de límite indica que esa propuesta falta en ese pórtico.
- La prueba de navegador también aplica −2 kN sobre Z en N9 del pórtico B y cambia el límite de corte a 1,7 kN en los elementos 7, 8, 9 y 10. La relación en cédula 40 sube a 192,53 %. En esta variante intervienen los tres cambios.
- **Comparison JSON** conserva las dos entradas, revisiones y resultados. Los índices de cada par empiezan en cero. Solo se emparejan redes y disposiciones de apoyo idénticas. **Return to A** descarta la comparación sin cambiar el pórtico ni la tubería del proyecto.

Este ejercicio sintético excluye el peso propio del pórtico. Revisá por separado pesos, conexiones, propiedades de sección, límites y estabilidad. El control lineal toma los extremos de los casos de carga y deja pendiente la validación independiente del modelo acoplado. El ítem 100 sigue parcial. La optimización conjunta requiere costos de acero y apoyos, y criterios de proyecto del operador.

## Reproducción

Con el WASM compilado y Chromium de Playwright instalado, desde `web/` ejecutá

```sh
npm run build
node --test --test-concurrency=1 tests/bypass*.test.mjs
```
