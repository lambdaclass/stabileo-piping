# Catálogo visual de Workbench e Industrial Viewer

En **Catalog**, al pie del explorador, se pueden editar asignaciones sin preparar un archivo. **Apply** actualiza el objeto elegido y conserva las demás filas. Especificación, fuente y revisión identifican el catálogo completo. Las medidas del editor se introducen en mm y las del archivo, en m. **Remove** en el editor elimina la asignación seleccionada. **Export** descarga las asignaciones aplicadas, incluidas las consultas de longitud integradas. Para conservar el catálogo hay que exportarlo antes de cambiar de proyecto o recargar.

En **Views → Visual catalog → Template** se descarga una plantilla con los identificadores y DN de la red abierta. Completar solo las filas aplicables y borrar las demás. Usar **Load JSON** para incorporar el archivo y **Remove** para volver al dibujo habitual. El catálogo vive en la sesión. Conservar el JSON junto al archivo de proyecto para reabrirlo.

La especificación visual controla la presentación. El cálculo, las pérdidas, las masas y el archivo de la red permanecen iguales. Para insertar físicamente una válvula en el modelo usar **Insert valve**. La referencia de catálogo indica procedencia y revisión declaradas por quien preparó el archivo. La aplicación no certifica esas dimensiones.

## Carcasas GLB por equipo

En **Catalog → Equipment geometry · GLB** se puede reemplazar el cuerpo esquemático de un intercambiador o recipiente del registro. Elegí una boquilla de referencia, cargá el archivo local e indicá fuente y revisión. El punto naranja marca la cara del caño en la vista previa. Verificá la orientación, las cotas y el lado de conexión antes de aplicar. Las dimensiones de la vista previa corresponden a la caja de la malla en ejes locales.

El archivo debe contener una escena estática GLB 2.0 en metros, con Y hacia arriba. El lector aplica las transformaciones de escena, convierte los ejes a X, −Z, Y y usa las coordenadas en milímetros. Primero se aplica el giro sobre Z alrededor del origen convertido y luego el desplazamiento en ejes de planta desde la cara elegida. El giro positivo lleva +X hacia +Y. La aplicación conserva los cuellos del registro. Prepará la carcasa sin esos cuellos para evitar dibujarlos dos veces. Otras boquillas presentes en el dibujo carecen de conexión analítica.

Usá geometría triangulada con posiciones float32 y un solo búfer integrado. Se admiten hasta 10 MiB y 5.000 triángulos por equipo contando las instancias, y 50.000 triángulos importados en el catálogo completo. Cada coordenada convertida y cada desplazamiento deben quedar dentro de ±10 m. Se rechazan recursos externos, imágenes, extensiones, compresión, animación, deformaciones y datos dispersos. Se conserva la geometría con un acabado uniforme. El ajuste geométrico a las bocas, la capacidad y los espacios de servicio requieren comprobación aparte. La malla queda fuera de los cálculos y de la detección de interferencias.

**Catalog → Export** guarda los triángulos, el emplazamiento y los datos de origen en un JSON local independiente. Tratá ese catálogo como el plano original. Al reabrir el proyecto cargalo desde **Views → Visual catalog → Load JSON**. El catálogo conserva una sola carcasa por tag y comprueba las boquillas, los tamaños y sus posiciones relativas. Una traslación conjunta mantiene el vínculo. Un cambio incompatible retira el catálogo de la sesión con aviso. Deshacer la edición permite recuperar la asignación de esa revisión.

Para probarlo con datos públicos, abrí [el ejemplo de agua de enfriamiento](examples/cooling-water-review.json). Desde `web` ejecutá el siguiente comando para generar una carcasa sintética en un archivo nuevo.

```sh
node --input-type=module -e 'import {hx201Glb} from "./tests/hx201-glb.mjs";import {writeFileSync} from "node:fs";writeFileSync("HX-201.glb",hx201Glb(),{flag:"wx"})'
```

Elegí **HX-201 · N1 · N18** y dejá el giro y los desplazamientos en cero. El cuerpo tiene 4.216 triángulos y arranca a 350 mm de la cara de referencia. Las dos boquillas superiores son ilustrativas.

## Biblioteca de soportes e instrumentos

1. Abrir **Catalog → Library…** y elegir una referencia. **Import JSON / STL** permite cargar [plantillas de ejemplo](examples/component-library.json) o una malla propia. La vista previa usa la geometría del visor. **Open data sheet** abre la fuente declarada.
2. Revisar fabricante, modelo, revisión y cotas en **mm**. El editor marca cambios de cotas o DN como **Edited dimensions**. El giro y la extensión de montaje pertenecen a cada asignación. **Save locally** conserva una plantilla en ese navegador y sitio. Para crear una variante, cambiar el nombre antes de guardar. **Export JSON** descarga la plantilla activa sin identificadores de red.
3. Seleccionar nodos con Ctrl, ⌘ o Shift, o usar **Select all**. Al aplicar, cada tag usa el prefijo seguido del ID, por ejemplo `PG-12`. Para sustituir accesorios existentes hay que marcar la casilla de reemplazo. Un error de compatibilidad, una envolvente manual con la misma clave o un tag duplicado cancela todo el lote.
4. **Apply to nodes** asigna una copia de las cotas y procedencia a cada nodo. Guardar o borrar una plantilla local no modifica piezas ya colocadas. Para editar una copia, seleccionar el nodo y abrir **Catalog → Library…**. Para retirarla, usar **Catalog → Accessory → Remove**. Las envolventes derivadas se actualizan con su pieza.
5. Guardar las asignaciones con **Catalog → Export**. El JSON del catálogo incluye las plantillas y mallas aplicadas junto con los montajes. Al cargarlo se regeneran las envolventes. **Save** de la red conserva solo los datos de cálculo. Antes de compartir el catálogo, comprobar que se cuenta con permisos para distribuir las mallas.

Para probarlo en la red de dos bombas DN 150, abrir **Views → Visual catalog → Load JSON** con [library-check.json](examples/library-check.json). Se asignan un manómetro en N11, un perno U en N12 y un muñón en N14. Las cinco envolventes se usan en las revisiones de separación de tuberías y de estructura. Para verlas usar **All declared geometry** y **Show envelopes**. Los informes identifican la fuente de cada volumen generado en `templateSource`.

**Cómo leer el resultado.** El escaneo compara las envolventes de nodo también con la tubería donde se montan. Un vástago o muñón que parte del centro del tubo y la caja del perno U pueden generar solapes esperados con esa línea. Revisar por separado los encuentros de montaje, el cuerpo y los elementos vecinos. La caja de una geometría hueca puede señalar una interferencia dentro del hueco. Las tolerancias, el recorrido de mantenimiento y la idoneidad mecánica se verifican por separado. Las piezas conservan el nodo analítico como origen, incluso en un codo.

### Cotas y procedencia

| Familia | Referencia y convención de montaje | Alcance del escaneo |
|---|---|---|
| `gauge` | [WIKA 213.53, PM 02.12, 11/2026, pp. 8 y 9](https://www.wika.com/media/Data-sheets/Pressure/Pressure-gauges/ds_pm0212_en_co.pdf#page=8). Montaje radial EN 837-1. NS 50 y 63 G ¼ B y NS 100 G ½ B. Se usan D, b, a, h y SW. La caja mira hacia −Y a giro cero. La distancia vertical del nodo al centro es la extensión del proyecto más h. La extensión inicial de 150 mm es editable. | Cilindro exterior para la caja y prisma de sección SW para la conexión y extensión. Aguja y conexión esquemáticas. |
| `uBolt` | [ASC / Anvil Fig. 137, SS-SUB-137-137S-v01 20240306, p. 1](https://www.asc-es.com/resource/137%20and%20137S%20Standard%20U-Bolt%20Submittal). DN 50, 65, 80, 100, 125, 150, 200, 250 y 300. Se convierten A, B, D y E con 25,4 mm/in. La separación de ejes es A + B. Montaje invertido, extremos hacia −Z, varilla sin tuercas. El color distingue la zona roscada. | Caja exterior de la U completa. Requiere apoyo y línea recta horizontal del DN indicado. Se comprueba el ancho libre contra el diámetro del tubo desnudo. Revisar el aislamiento. |
| `trunnion` | Ejemplo editable de proyecto. Poste circular en −Z desde un nodo con apoyo, seguido de placa rectangular centrada bajo el poste. | Cilindro del poste y caja de la placa. |
| `transmitter` | STL binario local en mm con el origen situado en el nodo, Z hacia arriba. La malla se orienta alrededor de Z. El campo de diámetro muestra el mayor ancho local X/Y y la altura muestra el alcance Z. | Caja local de la malla, girada junto con la pieza. La revisión no intersecta directamente los triángulos. |

La ficha de cada fabricante respalda las cotas indicadas. Las mallas paramétricas son reconstrucciones. Verificar la revisión de la ficha si cambia el documento enlazado. La aplicación valida el formato de lo importado y conserva la procedencia declarada. No comprueba la autenticidad de un archivo, la capacidad de carga ni el cumplimiento de una norma.

### Intercambio

El [JSON de biblioteca](examples/component-library.json) usa `format` igual a `stabileo-component-library/1` y una lista `templates` de 1 a 250 nombres únicos, hasta 4 MiB. Se exigen `name`, `family`, `maker`, `model`, `revision`, `url` HTTPS y `mm` con los campos de la familia. Para diseños locales usar `maker` igual a `Project` y `url` vacío. Las cotas se admiten de 0,1 a 10 000 mm. El perno requiere además `dn`. Para una malla se usa `mm` vacío y `trianglesMm` con nueve coordenadas por triángulo. Se aceptan hasta 5 000 triángulos por malla, coordenadas finitas dentro de ±10 m y 50 000 triángulos importados por catálogo aplicado. El formato STL carece de unidades explícitas. Comprobar las tres dimensiones mostradas y el origen antes de aplicar.

En el catálogo visual se mantienen las dimensiones habituales en metros. Las excepciones son las cotas de plantilla en `template.mm`, las mallas en `template.trianglesMm` y la extensión de montaje `extensionMm`, todas en mm. El giro `rotationDeg` se expresa en grados.

[Pruebas de biblioteca, mallas, separación y persistencia](../web/tests/catalog-library.test.mjs)

## Ejemplo de formato

Las siguientes cifras son datos ficticios de prueba. Cambiar identificadores, tamaño y dimensiones para la red propia. Las longitudes del JSON se expresan en metros, incluso cuando la pantalla usa unidades inglesas.

```json
{
  "spec": "Ejemplo de interfaz",
  "source": "Prueba de visualización",
  "revision": "A",
  "lines": [
    {"edge": 11, "dn": 150, "system": "Agua", "line": "L-01"}
  ],
  "valves": [
    {"edge": 11, "dn": 150, "pressureClass": "150", "family": "ball",
     "actuator": "electric", "connection": "weldNeck", "faceM": 0.1}
  ],
  "accessories": [
    {"node": 3, "tag": "PG-21", "family": "gauge",
     "diameterM": 0.12, "heightM": 0.38, "rotationDeg": 30}
  ]
}
```

Los tres textos de cabecera son obligatorios. Las listas son opcionales, con al menos una asignación. Si hay un error se rechaza el archivo entero y se conserva el anterior. Si una edición vuelve incompatible el catálogo activo se lo retira. Deshacer hasta la entrada de historial donde era válido lo recupera durante la sesión. Retirarlo explícitamente o cargar otro catálogo invalida esa recuperación. Al abrir otro proyecto se descarta. Al restaurar una vista se compara la firma del contenido completo del catálogo cargado.

## Campos y alcance

| Lista | Datos de entrada | Representación |
|---|---|---|
| lines | Un tramo y DN por fila, con system y line | El explorador agrupa por sistema y línea. Los tramos restantes aparecen en Unassigned. Sin esta lista el explorador usa el prefijo del tag. En Input → System o Line se colorean solo las asignaciones explícitas y se puede aislar cada grupo desde su leyenda. |
| valves | Tramo de válvula, DN, clase como texto, familia, accionamiento, unión y longitud entre caras | Cuerpo centrado en el tramo. El espacio sobrante se completa con tubo. Se rechaza una longitud mayor que el tramo y el reemplazo de un rígido importado. |
| accessories | Un objeto por nodo, con tag único, familia, diámetro, altura o longitud y giro opcional alrededor de Z en grados | Instrumentos y equipos referidos al nodo. En recipientes la altura corresponde a la virola. En intercambiadores la longitud sigue el eje horizontal. En instrumentos la altura ubica el centro del indicador. |
| reducers | Tramo de transición entre dos tubos rectos, familia, diámetros exteriores de entrada y salida y eje unitario orientado de entrada a salida | Se conservan los dos centros. La diferencia transversal debe coincidir con la diferencia de radios en una reducción excéntrica o ser nula para una concéntrica. |

**Válvulas.** Las familias son `gate`, `globe`, `check`, `control`, `ball` y `butterfly`. Los accionamientos son `manual`, `electric`, `pneumatic` y `none`. Para retención se requiere `none`. Las uniones son `weldNeck`, `slipOn`, `weld` y `union`. Usar `"faceM":"native"` para consultar la longitud de la tabla interna de Rust en combinaciones disponibles de familia, clase y DN. Si falta una combinación se rechaza el archivo. Las caras, bridas, pernos, juntas y accionamientos tienen detalles esquemáticos. Una familia deducida del accesorio hidráulico se identifica con la palabra *fitting* y carece de clase declarada.

**Volante manual.** En una válvula con `actuator` igual a `manual`, elegir **Handwheel → dimensioned**. El objeto opcional `handwheel` incluye el diámetro exterior `odM`, la distancia desde el eje del tubo al plano central del volante `heightM` y el diámetro de la sección circular del aro `rimM`. Se ingresan en mm en pantalla y en m en JSON. El diámetro exterior debe superar dos veces el de la sección. La altura debe dejar la parte inferior del aro por encima del radio nominal exterior del tubo.

El giro `rollDeg` es opcional, vale cero por defecto y admite de −360° a 360°. Sigue la regla de la mano derecha alrededor del eje From → To. A cero grados, el vástago sigue la proyección de +Z sobre el plano normal al tramo. Para tramos casi verticales se proyecta +Y cuando el valor absoluto de la componente Z de la dirección unitaria supera 0,94. Si faltan dimensiones, conservar **schematic**. [Ejemplo y alcance del barrido](INDUSTRIAL_VIEWER_6.md).

### Envolventes de revisión

Abrir **Catalog → Envelope** para indicar el volumen ocupado por una pieza. Cada fila de `envelopes` tiene una combinación única de anclaje, identificador y componente. Un mismo equipo admite varias piezas. Al cambiar el componente en el editor se recupera la fila guardada de esa pieza. Aplicar los cambios antes de pasar a otra fila. Las dimensiones del editor están en mm y las del JSON en m. La fuente y revisión de cabecera corresponden al conjunto del catálogo.

| Campo | Convención |
|---|---|
| `anchor`, `id` | En `node`, usar la posición del nodo de la red y ejes globales. En `edge`, el origen es el punto medio entre los dos nodos y X sigue From → To. Se usa la misma referencia de Z que para el volante a cero grados. El giro del volante no se hereda. Para un tramo de curva el origen corresponde a la cuerda. |
| `edgeKind`, `dn` | Obligatorios para `edge`. Se rechaza un anclaje que ya no coincide con el tipo o DN del tramo. |
| `part` | `body`, `inletFlange`, `outletFlange`, `bonnet`, `stem`, `actuator`, `motor`, `coupling`, `equipment`, `base`, `support`, `instrument` o `accessory`. El nombre identifica la pieza. Las medidas y la posición se declaran explícitamente. |
| `shape` | `box` requiere `sizeM` con las tres dimensiones completas. `cylinderX`, `cylinderY` y `cylinderZ` requieren `diameterM` y `lengthM`. El sufijo indica el eje inicial del cilindro. |
| `offsetM` | Coordenadas del centro respecto del anclaje, en sus ejes. Cada componente admite valores entre −1000 y 1000 m. |
| `rotationDeg` | Giros en grados alrededor del centro, primero X, luego Y y por último Z en los ejes fijos del anclaje. Cada valor debe estar entre −360 y 360. El giro de un accesorio visual se declara por separado. |

[Ejemplo de válvula](examples/component-check.json) · [Ejemplo de soporte e instrumento](examples/accessory-check.json) · [Interpretación del informe](INDUSTRIAL_VIEWER_6.md)

### Otras asignaciones

**Objetos nodales.** Se admiten `gauge`, `transmitter`, `flowmeter`, `tank`, `vessel`, `exchanger`, `blindFlange`, `uBolt`, `trunnion`, `constantHanger` y `variableHanger`. Una brida ciega requiere un extremo de tubo. Los herrajes requieren un apoyo y los colgantes requieren un resorte declarado. El tipo de colgante es una indicación visual. El modelo analítico conserva su ley de resorte original.

**Reducciones.** Una fila de ejemplo es `{"edge":2,"family":"eccentric","axis":[1,0,0],"inletOdM":0.1683,"outletOdM":0.1143}`. El desplazamiento lateral de los centros en este ejemplo debe ser de 0,027 m. La dirección del desplazamiento fija la orientación. La alternativa es `concentric`. La herramienta de separación por diámetro constante excluye estos tramos.

**Codos y derivaciones.** Se leen directamente de la red. En codos con 1 a 128 juntas se intersectan tangentes sucesivas al radio efectivo. Se conservan los extremos, y las secciones elípticas de encuentro son compartidas. La representación de un codo fuera de ese rango vuelve a ser esquemática. Las derivaciones con refuerzo utilizan la declaración de rama del modelo.

[Pruebas del catálogo](../web/tests/catalog.test.mjs) · [Pruebas geométricas](../web/tests/fittings.test.mjs) · [Seguimiento](WORKBENCH_TRACKER.md)

## Patín deslizante de alma soldada

Para probarlo, abrir [la línea sobre ocho apoyos](examples/rotation-eight-shoes.json). En **Catalog → Library…** elegir **Sliding shoe · DN 100 · example**. Cargar los valores de la pieza en mm y revisar la vista previa.

- **L** mide el largo paralelo al tubo y **B**, el ancho transversal de la placa. **H** va desde la generatriz inferior del tubo desnudo hasta la cara inferior de deslizamiento. La caída desde el eje vale OD/2 + H.
- Los espesores de placa, alma y cuna de 90° se introducen por separado. **Web fillet leg** indica el cateto de los cuatro filetes continuos del alma, dos sobre la placa y dos bajo la cuna.
- La biblioteca pide un apoyo **Rest** entre dos tramos horizontales alineados, sin aislación, con DN y diámetro exterior coincidentes. Comprueba la mitad del largo libre a cada lado y rechaza patines que se solapen en un tramo común. La revisión usa dos cajas conservadoras para la base y el conjunto de alma y cuna.

Cambiar nombre y revisión antes de **Save locally** para conservar una variante. **Select all → Apply to nodes** coloca los ocho patines con etiquetas individuales. **Supports → Rest → Detail** acerca el apoyo. Para trasladar las asignaciones a otra sesión usar **Catalog → Export** y volver a cargarlas con **Views → Load JSON** junto al mismo proyecto.

La pieza es visual. Se mantienen la masa, la fricción, las condiciones de apoyo y las reacciones de la red. El ejemplo deja por definir materiales, unión de la cuna al tubo, capacidad y encuentro con la estructura. Verificar estos datos antes de fabricar.

### Hoja individual de revisión

Después de colocar los patines, abrir **Supports → Rest → Pipe shoe drawings…**. La lista usa la etiqueta del catálogo, el nodo y la revisión de la pieza. Abre en el apoyo seleccionado si tiene patín. **Zoom in** permite ver las cotas con más detalle y **Fit sheet** vuelve a la hoja completa. **Download SVG** guarda la lámina A3 de la pieza visible. El nombre del archivo incluye el nodo incluso si hay dos apoyos con el mismo nombre de planta.

La sección transversal y la elevación comparten escala gráfica. Leer las cotas en mm. Las coordenadas en m ubican el eje del tubo en el nodo. El azimut se mide en planta desde +X hacia +Y y orienta el detalle longitudinal. Los apoyos genéricos sin ficha quedan fuera del selector. La hoja usa la geometría y la revisión del accesorio aplicado. Una edición posterior de la plantilla local no altera esa copia.

La marca **FOR REVIEW · DO NOT SCALE** se mantiene en el SVG. Falta definir la unión al tubo, los materiales, la capacidad, el asiento y el acero receptor para emitir un plano de fabricación. La lámina no incluye reacciones ni habilita transferencias de carga.

## Abrazaderas partidas

En **Catalog → Library…** elegir **Split clamp · 2 bolts** o **Split clamp · 4 bolts**. Las dos referencias son ejemplos editables para DN 100. Para probar la asignación en una copia de [la línea de ocho apoyos](examples/rotation-eight-shoes.json), cambiar primero el apoyo de N3 a **Anchor** y resolver la variante. Este cambio de apoyo sí modifica el cálculo. Guardar la red de prueba por separado. Agregar la pieza visual al anclaje conserva las reacciones de esa variante.

Las dos mitades rodean el diámetro exterior sin aislación. Introducir el ancho axial y el espesor del fleje, la luz entre caras de las orejas, su espesor y el diámetro de bulón. **Bolt reach** es la distancia radial desde el exterior del fleje hasta el eje del bulón. En la variante de cuatro bulones, **Axial bolt pitch** mide la distancia entre los dos ejes de cada lado. Las arandelas deben caber en el ancho y entre filas. Los taladros y las proporciones de cabezas, arandelas, tuercas y salientes son ilustrativos.

El selector requiere un anclaje interior entre dos tubos horizontales alineados con el DN y diámetro exterior declarados. El ancho debe caber en la recta disponible sin invadir el patín o la abrazadera contigua. El visor sustituye el símbolo de anclaje por la pieza y muestra una caja de revisión que incluye el hueco y los herrajes. Revisar por separado los contactos de montaje con el propio tubo. El accesorio visual no define el camino de carga a la estructura. Verificar los materiales, la fijación al acero, el apriete, la resistencia y el detalle del fabricante.
