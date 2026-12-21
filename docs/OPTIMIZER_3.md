# Optimizer 3 · Desvíos en dos ejes

En **Reroute…**, activá **Two-axis detours** para comparar desvíos con seis codos en una cadena recta. La opción arranca desactivada. Una selección que ya dobla en un plano conserva las dos alternativas perpendiculares a ese plano.

## Corredor cerrado

1. Abrí [Offset corridor](examples/offset-corridor.json), seleccioná E1 y elegí **Reroute…**. Mantené 1 m de desplazamiento mínimo, 50 mm de separación, dos apoyos nuevos como máximo, DN 150 y Sch 40. No hace falta cargar un rack.
2. Revisá **Scope and excluded routes**. La columna bloquea el paso a la altura de la línea y el conducto transversal ocupa todo el ancho. Las dos paredes, el piso y el techo cierran las salidas en un solo eje. La tabla inicial contiene únicamente la red original.
3. Activá **Two-axis detours** y pulsá **Compare routes**. Se comparan ocho pares de direcciones con cero, uno y dos apoyos. De los 24 desvíos, pasan los ocho con dos apoyos.
4. Seleccioná `+Y/+Z` con dos apoyos. La línea se desplaza 1,23515 m hacia +Y y sube 1,03515 m. En el extremo opuesto baja y vuelve a la coordenada Y original. Elegí **Sections** en el selector de proyección para ver la columna en X = 4,5 m y el conducto en X = 6 m. El espacio mínimo hasta los obstáculos, descontados los márgenes, es 51 mm.
5. Guardá **Study JSON** si querés conservar las alternativas. **Apply & solve** mantiene las posiciones y condiciones de N1 y N2. En la variante indicada se obtienen nueve tramos, seis codos de radio 229 mm, seis pérdidas de codo, cero colisiones y un costo estimado de USD 3.889,36 sin adicionales. **Undo** recupera E1.

## Lectura de los cortes

**Sections** muestra hasta dos planos transversales en la parte recta desplazada entre las tangencias de los codos. Se priorizan obstáculos que cruzan el eje original y se ordenan desde la entrada. El círculo blanco ubica el centro original. El disco azul incluye el aislamiento y el contorno discontinuo agrega la separación pedida. Cada obstáculo aparece en naranja con su margen. Los rótulos indican los ejes positivos de planta y la coordenada del corte en metros.

Esta vista ilustra solo las cajas de obstáculos en esos planos. Para comprobar la ruta completa, incluidos los codos, otras líneas y el rack visible, revisá los resultados del estudio.

## Cómo se eligen las alternativas

Para cada diámetro, la búsqueda mantiene las cuatro direcciones simples y agrega los dos órdenes de entrada para cada combinación de signos sobre los otros dos ejes. Cambiar el orden cambia la ubicación de los codos junto a los extremos. El tramo central permanece paralelo al original.

Cada desplazamiento mide como mínimo el mayor entre el valor ingresado y dos radios de codo más 100 mm. Se prueban también coordenadas que superan las caras de obstáculos, cajas del rack y extremos proyectados de otros tramos. Se incluyen los radios exteriores con aislamiento, el margen aplicable y la separación pedida, con 1 mm adicional en las coordenadas calculadas. Se comprueban los tramos y el barrido de los codos, incluidas las proximidades con otras tuberías.

La búsqueda toma hasta ocho valores por eje. Si hay más, conserva los siete menores y el mayor. Ordena hasta 64 pares por suma de desplazamientos y retiene la primera geometría libre que admite las vigas obligatorias en cada dirección ordenada. Luego compara las alternativas de pared y apoyo mediante el cálculo de la red. Con rack se aplican las restricciones de estaciones y, cuando se carga un estudio, las verificaciones estructurales correspondientes. Los apoyos nuevos se ubican en el tramo horizontal más largo de la cadena trasladada. Una cadena vertical solo se propone sin apoyos nuevos.

La longitud adicional indicada corresponde a la poligonal entre nodos. El costo procede del cálculo de cada red y de los adicionales declarados por apoyo y empalme externo. El resultado de menor costo se limita a las variantes evaluadas. Pueden existir otras soluciones entre muestras, con entradas y salidas asimétricas o con más cambios de dirección.

## Costo de los empalmes externos

Al elegir un diámetro alternativo en **Compare DN**, marcá en **External line stays DN…** los extremos que conectan fuera del modelo con una línea del diámetro original. Solo se ofrecen los nodos terminales de la red. Si un extremo conecta dentro del modelo con un equipo o un tramo de diámetro incompatible, la búsqueda sigue excluyendo el cambio de diámetro. Una reserva de costo no resuelve esa incompatibilidad.

**DN change · USD/end** se suma una vez por extremo marcado cuando cambia el diámetro, incluso si el desvío no tiene apoyos nuevos. La alternativa original y los cambios de cédula sin cambio de diámetro conservan costo adicional cero por empalme. Sin extremos marcados no se presupone ninguna conexión externa. El precio por extremo es común a todos los diámetros alternativos.

En [Corridor 17](examples/blocked-corridor.json), seleccioná E1, agregá DN 100 y pulsá **Compare routes**. Sin otros adicionales gana DN 100 por USD 2.746,99. Marcá N1 y N2, ingresá 1500 y pulsá **Update costs**. El total de esa alternativa pasa a USD 5.746,99 y gana DN 150 por USD 3.409,74. Las comprobaciones del cálculo se reutilizan. El costo actualizado determina el orden y las alternativas de respaldo. La sensibilidad del precio por apoyo mantiene fija la tarifa por empalme. A la inversa, con los adicionales por apoyo fijos, la vista indica a partir de qué tarifa por extremo conviene conservar el DN original. Se comparan los desvíos elegibles más baratos de ambos grupos con sus valores sin redondear. El umbral aproximado aparece en la pantalla y en `tieInBreakEvenUsdPerEnd` solo cuando existe un cruce de precios positivo.

**Study JSON** conserva los nodos confirmados, el DN externo y la tarifa en `pricing.externalTieIns`, el alcance en `tieInScope` y el adicional total de cada alternativa en `rows[].tieIns`. **Apply & solve** guarda la red con la estimación del motor. Los adicionales son exclusivos del estudio. El cálculo no agrega reductores, longitudes, pérdidas locales ni flexibilidad por estos empalmes. Comprobá el diseño de cada transición por separado.

## Conservar las conexiones con dos reductores

Para cambiar solo el diámetro central, elegí un DN alternativo y activá **Keep end sizes · 2 reducers**. Este modo reemplaza el adicional por empalmes externos. Requiere que los extremos estén en tramos rectos y que las conexiones adyacentes conserven el DN original. No modifica los equipos. Indicá la longitud axial de cada cono en mm y el costo adicional por reductor instalado en USD. Ambos valores se aplican a todos los diámetros alternativos. Un precio cero requiere ingresar 0 explícitamente.

En [Corridor 17](examples/blocked-corridor.json), seleccioná E1 y agregá DN 100 a la comparación. Como ejemplo, usá 140 mm de cono y USD 85 por reductor. Con los demás ajustes iniciales se comparan 24 desvíos. En la vista XZ del desvío +Z de menor costo, los rombos señalan las uniones DN 150 → 100 → 150. Cada extremo conserva 288,3 mm de tubería DN 150 Sch 40 hasta el centro del reductor. Los dos apoyos y los cuatro codos quedan en la zona DN 100. La estimación del motor es USD 2.778,61 y el total del estudio es USD 2.948,61. La mejor alternativa que mantiene DN 150 cuesta USD 3.409,74. Por encima de unos USD 315,56 por reductor conviene conservar ese DN. Cambiar el precio reutiliza las soluciones. Cambiar la longitud requiere recalcular las rutas.

- **Geometría.** Cada transición ocupa la longitud axial ingresada, con el cambio de sección en el punto medio. A cada lado se reserva además un tramo recto igual al diámetro exterior aislado mayor más la separación solicitada, antes del extremo o la tangencia del codo. Es un margen de búsqueda. El barrido usa conservadoramente el diámetro mayor en los dos tramos contiguos al reductor. Las longitudes son de eje a eje. Verificá las dimensiones de fabricación, soldaduras y espacio de montaje.
- **Hidráulica.** Cada tramo terminal lleva una única pérdida de transición. Los diámetros interiores corresponden a las cédulas de los dos tramos que se unen. El ángulo incluido es `2 atan(|D₁ − D₂| / (2 L))`. El motor invierte contracción y expansión si cambia el signo del caudal. Los K mostrados usan la velocidad en el tramo terminal y excluyen el K manual previo. Para el ejemplo son 0,5038 y 0,7635. Cuando hay flujo se exige K positivo y Reynolds de entrada de al menos 4.000. Si el motor devuelve caudal exactamente cero, se omite el K. La fricción distribuida corresponde a las dos mitades modeladas con sección constante.
- **Tensiones.** El motor reconoce los dos cambios de sección como reductores concéntricos y aplica los factores de intensificación de las uniones con la geometría predeterminada de B31J. La longitud del cono influye en la ubicación de los nodos y en las pérdidas hidráulicas. El cálculo de tensiones conserva sus hipótesis propias de ángulo y radios. Se excluye la alternativa si el motor marca un factor fuera de rango en uno de los dos nodos. El resultado requiere revisar el accesorio real, la clase de línea y la presión admisible.
- **Materiales y costos.** El BOM cuenta dos reductores concéntricos y estima su masa con su propia longitud y la cédula del lado mayor. La estimación económica base ya incluye la longitud entre centros como tubería. Ingresá solo el adicional por cada accesorio sobre esa base. La alternativa del mismo DN no agrega reductores. En las alternativas de DN distinto, la cédula solicitada se aplica solo a la parte central.
- **Trazabilidad.** **Study JSON** guarda `options.reducerLengthM`, `pricing.reducers`, `rows[].reducers` con nodos, tramos, diámetros internos, ángulos y pérdidas, `rows[].reducerExtra` y, si hay un cruce positivo, `reducerBreakEvenUsdEach`. **Apply & solve** conserva los nodos, diámetros y pérdidas en el modelo. Los precios adicionales permanecen en el estudio. Si cambiás manualmente los diámetros después de aplicar, revisá también los datos de transición. **Undo** recupera la selección original en una operación.

Para repetir el ejemplo con estructura, cargá [el rack de cuatro vigas](examples/corridor-four.txt) antes de abrir **Reroute…** y luego [su estudio de cargas](examples/corridor-four-study.json) con **Load rack study…**. Elegí 1,7 m de desplazamiento mínimo, cuatro apoyos como máximo y exigí las vigas M15, M16, M17 y M18. Con los mismos 140 mm y USD 85 por reductor quedan dos variantes. En −Y, la de DN central 100 suma USD 3.150,98 y la mayor demanda del rack alcanza el 26,3 % del límite declarado. El estudio de miembros deja pendiente la estabilidad de segundo orden.

## Reproducción

Desde `web/`, con el módulo WASM disponible, ejecutá

```sh
node --test tests/bypass-path.test.mjs tests/bypass-cost.test.mjs tests/bypass-reducers.test.mjs
```

Las pruebas de navegador `tests/bypass-spatial-ui.test.mjs`, `tests/bypass-diameter-ui.test.mjs` y `tests/bypass-reducers-ui.test.mjs` requieren además la aplicación compilada y Chromium de Playwright.
