# Workbench 6 · Transformar y copiar tramos

En **Model**, con la red resuelta, elegí tuberías con **Ctrl** o **⌘** y clic en el dibujo, el árbol o la tabla. **Select group** permite sumar tramos con clics simples. **Extend to tee or equipment** amplía la selección hasta una derivación o un equipo. En **Properties**, abrí **Transform or copy…**.

La vista previa muestra los ejes originales con línea discontinua, el grupo propuesto en azul y los tramos vecinos afectados en ámbar. Usá la proyección isométrica o los planos XY, XZ e YZ. Revisá también la tabla de coordenadas globales, siempre en metros. **Cancel** o **Escape** descartan la propuesta y mantienen la selección.

| Operación | Definición |
|---|---|
| Translate | Suma ΔX, ΔY y ΔZ una vez a cada nodo del grupo, aunque lo compartan varios tramos. |
| Rotate | Gira alrededor de un eje paralelo a X, Y o Z que pasa por el nodo elegido. El ángulo se expresa en grados y sigue la regla de la mano derecha. |
| Mirror | Refleja respecto de un plano. Con normal X y coordenada 3,5 m, por ejemplo, la nueva X es 7 m menos la X original. |
| Copy to node | Traslada una copia del grupo hasta hacer coincidir el nodo de origen elegido con el de destino. Reutiliza ese destino para que la red quede conectada. |

## Qué cambia al aplicar

- Si un nodo desplazado pertenece también a otras tuberías, se conservan las conexiones. La lista identifica esos tramos vecinos, cuya longitud u orientación puede cambiar. Hay que aceptar el cambio de los vecinos antes de aplicar. Al modificar la propuesta se vuelve a pedir la aceptación.
- Cada tramo conserva sus propiedades y el orden de sus extremos de origen y destino. Los apoyos y las condiciones hidráulicas permanecen asociados a sus nodos. Las componentes de cargas, desplazamientos impuestos y rigideces se conservan en ejes globales. Conviene revisar la orientación efectiva de guías y topes después de recalcular.
- La copia admite un solo grupo conexo. El punto de conexión conserva sus propios datos. Los demás nodos y los tramos nuevos reciben identificadores consecutivos a partir de los máximos de la red. Se duplican sus propiedades, incluidas demandas, condiciones de borde, apoyos, cargas y accesorios hidráulicos. Revisá si corresponde duplicar esas condiciones en la nueva ubicación. La copia conserva el orden de los extremos de cada tramo. El sentido real del flujo se vuelve a calcular. Las asignaciones del catálogo visual de sesión quedan en los originales.
- **Apply & solve** envía la propuesta completa al recálculo habitual. Un cálculo aceptado genera un paso de historial y actualiza el guardado automático cuando está habilitado. Si falla, se conserva el último guardado válido y se puede deshacer la edición. Una propuesta obsoleta no se puede aplicar.

## Límites de la validación

Se rechazan desplazamientos nulos, números no finitos, nodos coincidentes tras la transformación, longitudes de hasta 1 µm, solapes de ejes en una misma dirección desde una unión y cambios que moverían o reorientarían la conexión de una bomba o válvula. Tampoco se permite conectar una copia a una boquilla de esos equipos. Se bloquean los modelos con datos estructurales adicionales en `stressData`, salvo el sobreespesor por corrosión y los datos de bombas que permanecen fijas. Esto protege, entre otros, los arcos importados, las secciones particulares, los enlaces de nodos y las cargas por caso.

La vista previa representa ejes. Para verificar distancias a otros tramos, equipos o al rack, ejecutá las revisiones de interferencias después del recálculo. Los obstáculos y la estructura de referencia conservan su ubicación.

## Ejemplo reproducible

En el ejemplo de dos bombas, elegí E1 y extendé la selección a E2. Al trasladar 0,5 m en X cambian N1, N2 y N3. La vista previa pide confirmar los vecinos E3 y E5. Aplicá y verificá que **Undo** devuelve los tres nodos a sus posiciones originales.

Sobre el ejemplo original, elegí E1 y E2 y usá **Copy to node** desde N1 hasta N17. El destino N17 conserva su demanda. La copia agrega E18 y E19 con los nuevos nodos N18 y N19 en `[20, 5, 4]` y `[23.5, 5, 4]` m respectivamente.

Desde `web/`, con el sitio compilado y Chromium instalado, ejecutá las [pruebas geométricas](../web/tests/group-transform.test.mjs), [el recorrido en Chromium](../web/tests/group-transform-ui.test.mjs) y las [regresiones de selección](../web/tests/run-selection.test.mjs).

```sh
node --test --test-concurrency=1 tests/group-transform*.test.mjs tests/run-selection.test.mjs
```
