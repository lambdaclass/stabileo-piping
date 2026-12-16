# Catálogo visual de Workbench e Industrial Viewer

En **Catalog**, al pie del explorador, se pueden editar asignaciones sin preparar un archivo. **Apply** actualiza el objeto elegido y conserva las demás filas. Especificación, fuente y revisión identifican el catálogo completo. Las medidas del editor se introducen en mm y las del archivo, en m. **Remove** en el editor elimina la asignación seleccionada. **Export** descarga las asignaciones aplicadas, incluidas las consultas de longitud integradas. Para conservar el catálogo hay que exportarlo antes de cambiar de proyecto o recargar.

En **Views → Visual catalog → Template** se descarga una plantilla con los identificadores y DN de la red abierta. Completar solo las filas aplicables y borrar las demás. Usar **Load JSON** para incorporar el archivo y **Remove** para volver al dibujo habitual. El catálogo vive en la sesión. Conservar el JSON junto al archivo de proyecto para reabrirlo.

La especificación visual controla la presentación. El cálculo, las pérdidas, las masas y el archivo de la red permanecen iguales. Para insertar físicamente una válvula en el modelo usar **Insert valve**. La referencia de catálogo indica procedencia y revisión declaradas por quien preparó el archivo. La aplicación no certifica esas dimensiones.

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
