# Vista previa de interferencias al mover tramos

En [Move](WORKBENCH_10.md), la revisión de un tramo completo o un grupo toma las coordenadas propuestas en cada actualización. Incluye los caños que llegan a cada nodo movido, aunque estén fuera de la selección. El aviso puede corresponder a una interferencia que ya existía antes de editar.

## Qué calcula

- Entre dos caños sin nodos compartidos se comparan los ejes y se descuentan ambos radios exteriores con aislamiento. El espacio libre de referencia es de 50 mm, definido en `DEFAULT_CONSTRAINTS.minClearanceM`.
- Frente a un obstáculo se calcula la distancia entre cada segmento y su caja, con el radio exterior aislado del caño y el margen de la caja. Se usa la misma separación de 50 mm. Los encuentros a lo largo de varios segmentos del mismo tramo y obstáculo se informan una vez.
- Con un archivo estructural visible se comprueban también las cajas envolventes en coordenadas de planta de los perfiles de [Stabileo](STRUCTURE_2.md), con la misma rotación y traslación que en el dibujo. Incluye las referencias visibles vinculadas a las cargas de apoyo. Las cajas se alinean con los ejes globales y pueden cubrir espacios vacíos en perfiles abiertos o vigas oblicuas. La separación de 50 mm se aplica entre la caja y el exterior del aislamiento. La lista distingue los choques con cada barra y avisa cuántas quedaron sin envolvente. Ocultar el archivo, dejar incompleta su colocación o usar el rack de demostración excluye la estructura.
- Las curvas de catálogo con espacio de tangencia se dividen con 48 cuerdas por cada 90° de giro. Se usa el mayor de los dos radios exteriores aislados y se agrega la flecha de cada cuerda para cubrir el arco. Una curva muy cercana al límite puede generar un aviso conservador. Se comprueban las dos mitades del codo incluso cuando solo una rama cambia de dirección.
- Cada par de caños que comparte un nodo se omite. Los controles de geometría de la edición revisan por separado las coincidencias de nodos y los plegados sobre un mismo eje.

## Búsqueda en un eje

La búsqueda de **Find clear position** vuelve a calcular la transformación de todo el grupo para cada muestra. Conserva los otros dos desplazamientos del borrador y suma el recorrido firmado al tercero desde el mismo origen en cada intento. Comprueba también los extremos fijos, las conexiones vecinas, sus codos y los perfiles visibles. Solo propone la primera muestra geométricamente válida sin conflictos ni advertencias. Si una muestra coincide con la posición original de todo el grupo, se descarta porque no habría nada que aplicar.

Con paso `p` y máximo `m` se prueban a lo sumo `floor(m/p)` destinos. Los dos valores se expresan en milímetros enteros positivos. Se exigen de una a 400 muestras. Si `m` no es múltiplo de `p`, el último paso completo queda antes del límite.

## Límites

Se revisa la posición candidata. Durante un montaje físico, el espacio barrido entre las dos posiciones requiere otro estudio. Tampoco se incluyen los cuerpos de bombas y válvulas, las envolventes de accesorios ni el espacio de mantenimiento. Si falta el diámetro, una curva no se puede redondear o faltan datos de geometría, revisá los avisos antes de aplicar. Una vista previa sin conflictos queda sujeta a los controles del modelo al volver a resolver.

## Pruebas

Desde `web/` ejecutá

```sh
node --test tests/move-clearance.test.mjs tests/direct-move-search.test.mjs tests/bypass-clearance*.test.mjs tests/bypass.test.mjs
```
