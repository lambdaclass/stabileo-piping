# Structure 2 · Intercambio de cargas y movimientos del rack

## Cálculo lineal de una sola pasada

1. Abrí [la tubería sobre cuatro apoyos](examples/rack-braced.json) desde **Model → Open**. En **Deliverables → Support load sheet → Structural model…** elegí [el pórtico arriostrado](../experimental/structure-exchange/braced.stabileo.txt). Dejá la colocación sin giro ni traslación.
2. Abrí **Rack exchange…**. Dejá desmarcada **Include rack self-weight** para obtener la respuesta a las cargas de la tubería sola. Para sumar el peso de las barras, marcá la opción y verificá **Uniform density** en kg/m³. Pulsá **Solve bare rack**. El navegador usa el motor estructural de Stabileo `solve_3d` en un worker y resuelve por separado los totales de cada condición para OPE y SUS. Verificá los avisos de estabilidad y los residuos de fuerzas y momentos. **Show rack XYZ** muestra las traslaciones en los ejes estructurales. **Show pipe − rack** vuelve a la diferencia en ejes de planta.
3. Antes de cambiar la opción o la densidad, guardá los resultados. Cualquier edición de esos controles cancela el cálculo en curso y limpia la solución local. **Return JSON** exporta los movimientos, las hipótesis, los datos del pórtico, las cargas, las reacciones de base, los residuos y los avisos de cada caso. Podés reabrirlo con **Load displacements…** en la misma revisión. Al reabrirlo, los movimientos y avisos quedan identificados como datos importados. El equilibrio solo se presenta en pantalla al ejecutar el cálculo local. **Review JSON** conserva la comparación y, si la calculaste en esa sesión, la solución local.

### Qué se calculó

El pórtico del ejemplo tiene siete nodos, ocho barras de sección simétrica y dos bases empotradas. Las cargas de la tubería provienen del cálculo de piping para el modelo abierto. La rotación de colocación se aplica tanto a fuerzas como a momentos. Los totales de cada apoyo se envían una sola vez, sin sumar las categorías de la planilla. El ejemplo estructural es un archivo independiente del estudio de acoplamiento que también incluye el JSON de piping.

| Caso | Peso propio | Nodo de rack | X (mm) | Y (mm) | Z (mm) |
|---|---|---|---:|---:|---:|
| OPE · HOT | Sin incluir | 103 | +0,15686 | −0,30414 | −0,46396 |
| SUS · HOT | Sin incluir | 103 | +0,18770 | −0,32147 | −0,49384 |
| OPE · HOT | 7850 kg/m³ | 103 | +0,44220 | −0,79933 | −1,22395 |
| SUS · HOT | 7850 kg/m³ | 103 | +0,47304 | −0,81667 | −1,25383 |

En todas las corridas se recuperaron cuatro de cuatro movimientos. El motor advierte que los efectos de segundo orden podrían ser significativos. La comparación sirve para estudiar el desplazamiento lineal. No evalúa capacidad ni estabilidad. **Solve bare rack** usa un único paso desde los apoyos de piping hacia la estructura y compara el retorno con los desplazamientos de la corrida original. No modifica los apoyos, no reitera el contacto y solo admite el peso propio como carga estructural adicional. Para recalcular las reacciones y el contacto usá **Solve coupled rack**.

## Cálculo iterativo bidireccional

Con la misma red y el mismo archivo de pórtico del paso 1, pulsá **Solve coupled rack**. Se puede iniciar directamente, sin resolver el caso lineal. El worker llama a `reviewRackCoupling` una vez por condición de la red abierta. Usa la colocación y las parejas de nodos de la transferencia. Parte del pórtico sin cargas y admite el peso propio opcional y acciones permanentes declaradas en el diálogo. Las reacciones de la tubería surgen del equilibrio. No se incluyen los totales de la planilla, sus categorías, el archivo combinado ni el estudio con excentricidades y cargas adicionales que trae `rack-braced.json`.

Elegí **ope:HOT** o **sus:HOT** para inspeccionar el estado de cada apoyo. **|Pipe|**, **|Seat|** y **|Δ|** son las normas de las traslaciones de tubería, asiento y diferencia vectorial en mm. **Gap** mide la apertura vertical en los descansos. Un asiento en contacto puede tener deslizamiento horizontal. **Fz** es la componente vertical de la fuerza sobre la tubería y **|F|** su magnitud. Los residuos máximos de interfaz se muestran en kN, kN·m, m y rad.

| Caso | Peso propio | Iteraciones | Fz N2 (kN) | Fz N3 (kN) | N4 |
|---|---|---:|---:|---:|---|
| SUS · HOT | Sin incluir | 1 | +1,21715 | +1,20438 | Apoyado, +0,68296 kN |
| OPE · HOT | Sin incluir | 2 | +0,15830 | +1,06786 | Abierto 7,41975 mm |
| SUS · HOT | 7850 kg/m³ | 1 | +1,07763 | +1,25272 | Apoyado, +0,69859 kN |
| OPE · HOT | 7850 kg/m³ | 2 | +0,01928 | +1,13163 | Abierto 6,94679 mm |

N1 permanece anclado y N2 y N3 siguen en contacto. El motor resuelve SUS y OPE por separado, ajusta los contactos y verifica el equilibrio en el modelo completo. Rechaza residuos superiores a 10⁻⁶ kN o kN·m y 10⁻⁹ m o rad. Se requieren entre 1 y 32 parejas de nodos distintos y coincidentes, un anclaje como mínimo y seis grados libres en cada nodo vinculado del rack. Se rechazan los movimientos impuestos, las vinculaciones incompletas y los casos que requieren parámetros de fricción adicionales. Para brazos excéntricos, trayectorias de fricción y otras cargas de rack usá el [estudio de acoplamiento](STRUCTURAL_COUPLING.md).

**One-way return** y **Coupled results** alternan las vistas sin cambiar los resultados de diseño. **Coupled JSON** guarda el diagnóstico `piping-rack-coupled/1` con huellas, pórtico, peso propio, colocación, vínculos, matriz condensada, casos, acciones, movimientos y avisos. En `conditions[].cases[].connections`, los vectores de seis componentes usan m y rad o kN y kN·m. `rackMotion` y `onRack` usan ejes estructurales. `pipeMotion`, `seatMotion` y `onPipe` usan ejes de planta. **Return JSON** y **Review JSON** se mantienen en la vista de una sola pasada. **Load displacements…** rechaza el diagnóstico acoplado. Editar el peso propio cancela la corrida y borra ambos cálculos locales. Las devoluciones externas se conservan. Revisá los avisos de segundo orden antes de interpretar los resultados. Ninguna de las dos vistas valida la capacidad del rack.

### Acciones permanentes del rack

En **Rack exchange… → Permanent rack loads → Add nodal load**, ingresá el ID del nodo estructural y las seis componentes con signo en ejes XYZ del rack, en kN y kN·m. Combiná las acciones sobre un mismo nodo en una fila. Se rechazan los identificadores repetidos o desconocidos, las filas vacías, los vectores nulos y los campos incompletos. Si hay rotación de colocación, estas acciones ya están en los ejes del modelo de destino.

El cálculo acoplado lineal y **Coupled P-Δ** aplican cada fila una vez en cada caso SUS y OPE. Excluí de estas entradas las acciones de la tubería y el peso propio que ya calcula el motor. **Coupled JSON** y **Feedback JSON** guardan las cargas en `permanentRackLoads` y las incluyen en la huella del estudio. Al editar una fila se invalidan las dos soluciones acopladas. Los cálculos con cargas de tubería congeladas, el archivo colocado y las devoluciones externas conservan su alcance. Guardá el JSON antes de cerrar el diálogo. Las acciones duran solo durante la sesión del diálogo.

En el pórtico arriostrado sin peso propio, probá N103 con Fx = +1,5 kN y Fz = −6 kN, y el resto en cero. Para **ope:HOT**, la traslación vertical del asiento de N3 pasa de −2,240309 mm en el cálculo lineal a −2,241624 mm con P-Δ. N4 permanece levantado. Revisá el aviso de equilibrio sobre la geometría deformada. Las pruebas rearman el pórtico con las acciones calculadas de la tubería, el peso propio y dos cargas nodales para reproducir los movimientos en los dos casos.

## Diagnóstico de segundo orden (P-Delta)

Después de cargar el modelo en **Rack exchange…**, **Second-order check** resuelve el rack desnudo con `solve_pdelta_3d` de Stabileo en el mismo worker. Cada total de referencia OPE y SUS se aplica una sola vez, igual que en el cálculo lineal, con o sin el peso propio marcado. La pestaña **Second order** muestra, por nodo del pórtico y en ejes del rack, la traslación lineal, la de segundo orden y su cociente. También muestra las iteraciones, el residuo relativo y el factor B2 que estima el motor. **Second-order JSON** descarga `piping-rack-second-order/1` con los ajustes, las cargas, los desplazamientos y las reacciones lineales y de segundo orden.

### Alcance

- Las acciones de la tubería quedan congeladas en los totales de referencia. El rack amplificado no realimenta a la tubería. Para actualizar las acciones al desplazarse los asientos, usá **Coupled P-Δ**.
- P-Delta de pequeños desplazamientos con un elemento por barra declarada. El efecto P-δ dentro de una barra queda aproximado por su rigidez geométrica. No es un análisis corrotacional, de pandeo ni de diseño, y no emite veredicto.
- Se usan 50 iteraciones como máximo y una tolerancia de 1e-8. Se exporta además un residuo relativo máximo de 1e-6. No hay valores por defecto que el usuario cambie.
- Se rechaza el informe completo si algún caso no converge, si la tangente deja de ser definida (B2 infinito), si el residuo supera el límite, si hay diagnósticos de error o si no cierra el equilibrio de fuerzas. Un rechazo borra el resultado de segundo orden anterior.
- En el ejemplo arriostrado el motor advierte que el equilibrio sobre la geometría deformada queda fuera de tolerancia. Las reacciones incluyen P·Δ y el cálculo supone pequeños desplazamientos. El aviso se muestra y el desequilibrio se exporta. Este aviso por sí solo no descarta el diagnóstico. Revisá las reacciones con un modelo de desplazamientos finitos antes de usarlas para diseño.
- Con el ejemplo arriostrado, cerca de la mitad de la carga crítica el motor ya rechaza por residuo antes de llegar al límite de iteraciones. Es una limitación del motor, no del intercambio.

### Validación con `tests/structure-exchange-pdelta.test.mjs`

- Voladizo vertical de ocho elementos con carga axial y lateral en la punta, contra la solución cerrada de viga-columna `Δ = H (tan kL − kL)/(P k)` y el momento de base `H L + P Δ`, para P/Pcr = 0,1, 0,5 y 0,8. El error es menor que 2·10⁻⁴. Por encima de Pcr se rechaza, y también con una sola iteración permitida.
- En el pórtico arriostrado con la planilla del ejemplo, la parte lineal coincide con `solve_3d` en los cuatro asientos. Las cargas de la tubería amplifican menos de 1 %. Escalado a 0,05 y 0,1 de λcr de `solve_buckling_3d` para las mismas cargas, la amplificación del pico crece y queda entre 1 y 1/(1 − f). A 1,3·λcr se rechaza.
- En Chromium (`tests/structure-exchange-pdelta-ui.test.mjs`) se comprueba la vista, la exportación con y sin peso propio y que no cambien el retorno lineal ni el modelo de tubería. Con `STUDY_SHOTS` se guarda `rack-second-order.png`.

## P-Delta con realimentación de la tubería

En **Rack exchange… → Pipe ↔ rack → Coupled P-Δ**, el worker arma dos estudios para cada condición y resuelve SUS y OPE en ambos. Usa la misma colocación, las mismas parejas de nodos y el mismo peso propio opcional. Llama a `reviewRackCoupling` primero con la opción por defecto y después con `rackSecondOrder: true` al nivel del comando. Las fuerzas provienen del cálculo de la tubería en cada iteración. Las cargas de la planilla sirven para identificar la transferencia y quedan fuera del cálculo. Se puede iniciar directamente desde el diálogo, incluso si todavía no se ejecutó **Solve coupled rack**.

El cálculo de segundo orden comienza con el equilibrio lineal. Actualiza las cargas de la tubería en función de los movimientos de sus apoyos y resuelve el rack con P-Delta de pequeños desplazamientos. Al converger comprueba otra vez las acciones y el movimiento de la interfaz, actualiza los descansos que entran o salen de contacto y repite cuando cambia el conjunto activo. La tubería mantiene una respuesta lineal para cada conjunto de contactos. Se admiten anclajes rígidos, descansos verticales sin fricción, guías, topes y resortes lineales. Se excluyen los recorridos con fricción y la evaluación de límites de barras `memberScreen`. El rack debe ser estable bajo las cargas de cada iteración sin depender del arriostramiento que podría aportar la tubería. Para un archivo JSON con cargas estructurales propias o brazos excéntricos, usá [Rack P-Δ dentro de Structural review](STRUCTURAL_COUPLING.md#optional-rack-p-delta-feedback).

En **Feedback**, elegí **ope:HOT** o **sus:HOT** y un eje de planta **X**, **Y** o **Z**. Las tres primeras columnas numéricas muestran el movimiento del asiento en el cálculo acoplado lineal y en el de segundo orden, ambos en mm, y la diferencia con signo en µm. Las tres siguientes muestran la fuerza que el apoyo ejerce sobre la tubería en kN y su cambio en N. En todos los casos la diferencia es **P-Δ acoplado menos lineal acoplado**. Una flecha en **Contact** indica un cambio de estado entre ambos cálculos. Al posar el cursor sobre un descanso levantado se muestran las dos aperturas.

Si hay guías, topes o resortes, **Restraints** compara las dos soluciones sobre el eje firmado de cada restricción. El recorrido se mide respecto del asiento móvil y la fuerza actúa sobre la tubería. Los cambios del contacto lateral cuentan aunque el estado vertical permanezca igual. La tabla mantiene esos ejes cuando se cambia el selector X/Y/Z de la tabla superior. La exportación agrega `restraints` a cada fila que tenga restricciones, con `deltaRelativeUm` en µm y `deltaForceN` en N. Ambas diferencias se calculan como P-Delta menos lineal.

Para reproducirlo, abrí [el ejemplo con restricciones](examples/rack-restraints.json) y cargá [el pórtico arriostrado](../experimental/structure-exchange/braced.stabileo.txt) en la planilla de apoyos. En **Coupled P-Δ** sin peso propio del rack, elegí **ope:HOT**. En N4 se levanta el asiento y la guía transmite una fuerza lateral sobre el eje −X. N2 tiene un tope y N3, un resorte.

**Equilibrium and solver notes** detalla los residuos y los avisos de ambos estudios. Las iteraciones P-Δ corresponden al último cálculo estructural. El contador de realimentación incluye los cálculos de rack a lo largo de los cambios de contacto. El indicador de equilibrio en geometría deformada se muestra por separado. Si queda fuera de tolerancia, revisá las reacciones antes de usarlas. El resultado es un diagnóstico estático, sin dictamen de diseño, pandeo o capacidad.

**Rack equilibrium** desglosa las seis componentes firmadas de las acciones aplicadas, las reacciones y su suma para el caso elegido, tanto en **Second-order check** como en **Coupled P-Δ**. El marco es el del rack. Los momentos se toman respecto del centro de la caja que contiene todos sus nodos desplazados. La tabla destaca la componente de mayor desequilibrio equivalente. Los JSON guardan `deformedBalance` con el centro y la diagonal en metros y los vectores `applied`, `reactions` y `residual` en orden Fx, Fy, Fz (kN), Mx, My, Mz (kN·m). El residuo de interfaz y el de las ecuaciones se revisan por separado.

El máximo desequilibrio sobre la geometría deformada se informa en kN equivalentes. El motor compara las componentes del desbalance de fuerzas con las del desbalance de momentos dividido por la diagonal de la caja que contiene los nodos deformados. Un residuo pequeño de las ecuaciones de desplazamiento puede coexistir con ese aviso.

### Reproducir un cambio de contacto

Abrí [la línea cerca del despegue](examples/rack-near-lift.json) y cargá [el rack correspondiente](../experimental/structure-exchange/near-lift.stabileo.txt) en la planilla de apoyos. En **Rack exchange…** dejá el peso propio desactivado y elegí **Coupled P-Δ**, **ope:HOT** y el eje Z.

Es un caso sintético diseñado para separar las dos respuestas. Respecto del ejemplo arriostrado, cambia la carga de operación en N4 a Fx = 6 kN y Fz = 1,3185 kN, y reduce las inercias de flexión del pórtico a 5·10⁻⁶ m⁴ y J a 10⁻⁵ m⁴. La solución acoplada lineal deja una apertura de 39,786 µm en N4. Con P-Delta el apoyo vuelve a tomar 1,252 N de compresión. N2 sigue levantado. La clasificación es sensible a la carga cerca de ese punto. Una reacción tan pequeña y el aviso de equilibrio en la configuración deformada requieren revisión antes de usar los resultados.

**Feedback JSON** descarga `piping-rack-feedback/1`. Conserva las huellas de los dos modelos, la revisión de cada caso, la geometría, el peso propio opcional, los vínculos y la colocación. Cada condición contiene las respuestas completas `linear` y `secondOrder` con huellas de estudio independientes y la comparación `comparisons` por caso. La rigidez condensada y la carga condensada se refieren al arranque lineal. Los vectores `deltaSeatUm` y `deltaOnPipeN` llevan el orden XYZ de planta. Un motor que omita los diagnósticos de segundo orden, un caso incompatible o una solución incompleta invalidan la comparación entera. Editar el peso o la densidad cancela la corrida y retira las exportaciones locales.

La prueba `tests/structure-exchange-coupled.test.mjs` vuelve a resolver el rack en `solve_pdelta_3d` con las acciones finales exportadas y compara las traslaciones de cada asiento, con y sin peso propio. `tests/structure-exchange-feedback-ui.test.mjs` contrasta el panel y el JSON, cambia de eje y caso, comprueba la invalidación y guarda `rack-feedback.png` cuando se define `STUDY_SHOTS`.

## Peso propio de los perfiles

La opción está desactivada al abrir el diálogo. El valor inicial de 7850 kg/m³ corresponde al ejemplo. La densidad debe ser positiva y uniforme en **todas** las barras, aunque haya varios materiales. No se infiere del archivo. Si el rack combina materiales de densidades distintas, usá el intercambio externo.

Para cada barra de área A y longitud real L, el cálculo aplica una carga uniforme de magnitud `ρ A g / 1000` en kN/m, dirigida hacia −Z del rack, con `g = 9,80665 m/s²`. La proyecta en los ejes locales de la barra y la incorpora una vez en cada caso OPE y SUS. El control de equilibrio usa por separado la fuerza vertical total de cada barra en su punto medio y su momento respecto del origen. En el ejemplo, las ocho barras pesan **8,64880 kN**. La suma de reacciones verticales de base aumenta en esa misma cantidad en cada caso.

El resultado incluye el desplazamiento desde la geometría sin carga. Si la tubería se instaló sobre un rack ya deformado por su peso, revisá el estado de referencia antes de interpretar la diferencia de movimientos. No se agregan placas, uniones, equipos ni factores de combinación.

En **Return JSON**, `cases[].loads` conserva los totales nodales de piping. Cuando se activa la opción, `selfWeight` contiene la densidad, la gravedad, el peso total, el vector de fuerzas y momentos respecto del origen y las cargas distribuidas `loads` en ejes locales de cada barra, compartidas por todos los casos. Sin peso propio, `selfWeight` vale `null`. El nombre `resultCase` identifica la hipótesis y la densidad también al reimportar el archivo. El control del diálogo configura la próxima corrida local. **Placed model** y **Return template** no incorporan la opción.

## Subconjunto de modelos para el cálculo local

Se admite el formato de texto `stabileo-model 1` con modo `3d` o `pro` y ejes por defecto. El ejemplo muestra todos los registros admitidos. Cada material requiere `e` en MPa y `nu`. Cada sección requiere `declared=true`, área en m², dos inercias iguales y J en m⁴. Se admiten exclusivamente elementos rectos `frame` con ambos identificadores de material y sección, nodos XYZ en metros y bases `fixed3d`. Se rechazan otros campos y registros, cargas previas, combinaciones, excentricidades y puntos de aplicación a más de 1 µm de un nodo. Para otros modelos se mantiene el intercambio externo.

El cálculo de una sola pasada exige un residuo relativo de hasta 10⁻⁶ y comprueba por separado cada componente del equilibrio global de cargas y reacciones hasta 10⁻⁶ kN o kN·m. Los momentos respecto del origen del rack incluyen el producto vectorial de posición por fuerza. Una falla en cualquier caso invalida la corrida completa.

## Elegir el destino de cada apoyo

En **Deliverables → Support load sheet**, cargá el modelo estructural y revisá la transformación y **Tol (mm)**. El valor inicial es 5 mm. Primero se buscan nodos dentro de la tolerancia, incluido el límite. Si hay exactamente uno, tiene prioridad sobre las barras. Si no hay nodos, el programa busca una única barra recta de tipo *frame* cuyo eje esté en tolerancia y cuya proyección quede en el interior. Las barras de celosía, curvas o con desplazamiento de extremos quedan fuera de esa búsqueda.

Si hay dos o más candidatos del mismo nivel, el aviso identifica el apoyo, hasta cinco candidatos y la tolerancia. La exportación estructural se detiene incluso si uno está algo más cerca. Revisá los ejes, la posición y la conexión real del asiento. Dos barras que se cruzan pueden requerir un nodo de unión explícito en la estructura. La hoja JSON de planta sigue disponible con sus cargas originales.

Un apoyo sin destino se sigue exportando en un nodo suelto con aviso. Un nodo existente sin barras conectadas también genera un aviso. En ambos casos comprobá el camino de cargas antes de usar el modelo. El emparejamiento geométrico por sí solo no demuestra que el apoyo transmita la carga.

## Comparar vínculos entre revisiones

1. Abrí el ejemplo [de cuatro apoyos](examples/rack-braced.json). En **Deliverables → Support load sheet** cargá el [pórtico arriostrado](../experimental/structure-exchange/braced.stabileo.txt). Confirmá las unidades de la colocación y la tolerancia.
2. Pulsá **Save links**. El programa descarga un JSON separado y deja activa la comparación en esa pestaña. Guardalo con la revisión de partida. Incluye etiquetas y coordenadas del proyecto, por lo que requiere el mismo cuidado que los planos. Omite el código de la estructura, los vectores de carga y los nombres de archivo.
3. Al abrir otra revisión, cargá nuevamente la estructura. Usá **Compare links…** y elegí el JSON guardado. El informe compara por condición y número de nodo de tubería. Una fila cambiada muestra los dos destinos, el cambio de posición en ejes de planta (actual menos anterior, mm) y los motivos. Revisá también el CSV o la ventana separada.
4. Probá mover N2 desde X = 12,5 m hasta 12,501 m. El nodo estructural sigue siendo 102 y el desplazamiento es de 1 mm. La comparación retiene la descarga estructural aunque la distancia siga dentro de los 5 mm de tolerancia. La hoja JSON con las cargas en ejes de planta sigue disponible.
5. Revisá las discrepancias y corregí la colocación o la geometría cuando corresponda. **Clear comparison** retira la referencia de la pestaña. Para registrar una revisión distinta, usá **Save links** después de esa revisión. Una ambigüedad en el modelo actual sigue bloqueando la exportación aunque se retire la comparación.

El registro `piping-support-links/v1` incluye una huella SHA-256 del texto estructural completo. Hasta un cambio de comentario requiere revisión. Se comparan los valores de la geometría sin redondear, incluidos origen, giro, traslación, tolerancia, tipo de apoyo y estación sobre la barra. Un cambio de orden de las filas por sí solo se ignora. La huella adicional de los campos del registro sirve para detectar alteraciones accidentales. Cualquier persona con acceso de escritura puede generar otra huella.

El JSON es una referencia geométrica opcional. Al abrir otro proyecto o recargar la página hay que volver a elegirlo. Nunca asigna destinos al motor. Los vínculos sin cambios pueden incluir apoyos que sigan sueltos y las cargas pueden haber cambiado. La conectividad física, las combinaciones y la capacidad del pórtico se verifican por separado.

## Intercambio externo en el workbench

1. Abrí una red resuelta, elegí **Deliverables → Support load sheet** y cargá el destino en **Structural model…**. Verificá la ubicación, la rotación y la tolerancia. El modelo visual de referencia puede ser distinto del destino de cargas.
2. Abrí **Rack exchange…** y elegí la condición. **Placed model** descarga el modelo estructural de esa condición con las categorías de carga anexadas por el motor. OPE y SUS de una misma condición usan el mismo archivo. Una condición diferente necesita su propio modelo colocado.
3. Guardá **Return template**. La plantilla reúne los casos de operación y sostenidos instalados de todas las condiciones, con una fila por nodo estructural vinculado. Varios apoyos pueden compartir el mismo nodo.
4. En Stabileo estructural, verificá las vinculaciones y resolvé la combinación estructural que corresponda. Las referencias OPE y SUS muestran totales de la planilla. No se agregan a las categorías como cargas adicionales. En presencia de fricción o contactos unilaterales, la suma de categorías puede diferir del total. El analista tiene que establecer la correspondencia entre la combinación estructural y la referencia de piping.
5. Para cada caso disponible, completá en el JSON el campo `resultCase` con el nombre de la combinación calculada y cada `xyz` con sus tres traslaciones en **mm y ejes globales del rack**. Dejá `[null,null,null]` o quitá la fila para un nodo sin resultado. `[0,0,0]` significa que se obtuvieron tres ceros. Se pueden omitir casos completos.
6. En **Load displacements…**, abrí el JSON. El diálogo ordena los apoyos por la norma del desplazamiento relativo y muestra la cantidad comparada. Cambiá de caso para revisar los datos cargados. Un archivo aceptado reemplaza la devolución completa. Ante un rechazo, el diálogo conserva e identifica la devolución anterior.
7. **Review JSON** guarda los resultados para todos los casos, incluidas las filas sin pareja, unidades, vínculos, advertencias, referencias de carga, desplazamientos y huellas de revisión. Guardalo antes de cerrar el diálogo. Las devoluciones no modifican la red, la geometría ni el dictamen de diseño.

## Convenciones y límites

La transferencia usa el código del modelo combinado producido por `exportStabileoLoads`. En el informe, `referenceLoad` conserva las seis componentes de la planilla en ejes de planta, de la tubería sobre el apoyo, en kN y kN·m. La colocación rota fuerzas y momentos para Stabileo. El retorno compara, en ejes de piping y mm, `1000 u_pipe[m] − Rz(−θ) u_rack[mm]`. Una traslación del origen no altera un vector.

Solo se comparan traslaciones de nodos estructurales con traslaciones de nodos físicos de piping del mismo caso. Las cargas aplicadas sobre barras y los puntos sin vínculo se identifican por separado. Se informa la distancia de asociación. No se interpola entre extremos de barras ni se corrige por la rotación de un brazo excéntrico. Verificá las distancias antes de interpretar el movimiento relativo.

La plantilla `piping-rack-return/1` identifica con SHA-256 la red actual, el código del destino, el archivo combinado de cada condición y la revisión del caso con ubicación, tolerancia, vínculos, cargas de referencia y movimientos. Una edición o cambio de caso incompatible, un nodo desconocido o repetido, unidades distintas, componentes parciales o una revisión obsoleta invalidan el archivo completo. El límite de lectura es 16 MiB. Las huellas detectan mezclas accidentales. El origen de los valores y la correspondencia física de las combinaciones siguen a cargo del analista.

La devolución externa usa una plantilla manual o completada por un adaptador. El cálculo local invoca la biblioteca estructural que distribuye Piping. No inicia la aplicación externa de Stabileo.

## Pruebas

Desde `web/`, con WASM compilado y Chromium disponible, ejecutá

```sh
npm run build
node --test --test-concurrency=1 tests/structure-exchange*.test.mjs
```

Para guardar las capturas de los estados acoplados, definí `STUDY_SHOTS` con el directorio de salida. Las pruebas de acoplamiento verifican fuerzas, apertura, rotación de la colocación, rechazo de entradas incompatibles e independencia de las cargas de la planilla.

Las pruebas comparan un voladizo vertical con la solución analítica de flexión y extensión tras girar las seis componentes 90°. Para peso propio se verifican las traslaciones y las seis reacciones de un voladizo horizontal, vertical, inclinado y casi vertical, con la barra orientada desde la punta hacia la base. En Chromium se resuelve el pórtico de ejemplo en ambos casos con y sin peso propio, se verifica la suma de reacciones y se reimportan los dos archivos descargados. Para probar entradas parciales y rechazos se conserva también la prueba con desplazamientos sintéticos y una red de dos bombas. Queda pendiente validar combinaciones reales de una instalación en la aplicación estructural externa.
