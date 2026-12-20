# Workbench 10 · Mover tramos y grupos en 3D

Seleccioná un caño recto y abrí **Move**. Marcá **Whole run** para desplazar los dos extremos juntos. El manipulador aparece en el punto medio del tramo. Arrastrá un eje global en pasos de 10 mm o mantené Shift para pasos de 1 mm. También podés escribir los desplazamientos X, Y y Z en metros, con signo. Al cambiar entre punto y tramo se descarta la propuesta anterior.

La línea celeste muestra el tramo trasladado. Las líneas amarillas punteadas muestran las conexiones que cambian, incluidas las derivaciones en los extremos. El panel indica sus longitudes entre nodos antes y después del cambio. Si la geometría propuesta es inválida, el dibujo se marca en rojo y el panel explica el problema.

**Cancel** o Escape descartan la propuesta. **Apply & solve** aplica las dos coordenadas de extremo en una única edición y recalcula la red. **Undo** revierte el traslado completo. Desmarcá **Whole run** para volver a editar un solo punto, la longitud del tramo o el juego de una guía o tope.

## Trasladar un grupo

Con Ctrl o ⌘ presionado, elegí varios caños en el dibujo o el árbol y pulsá **Move group in 3D** en Propiedades. El botón **Move** del visor también funciona sobre esa selección. El manipulador se centra en el promedio de los nodos distintos del grupo. Cada nodo, incluidos los que unen dos o más tramos seleccionados, se traslada una sola vez. La selección completa mantiene su forma y su longitud. Si alguno de los nodos está bloqueado, el panel indica cuál y el traslado queda deshabilitado para todo el grupo.

Revisá los tramos vecinos antes de confirmar. El panel muestra sus longitudes originales y propuestas, incluso cuando su dirección cambia sin que varíe la longitud. Para un grupo con conexiones adyacentes hace falta confirmar el cambio. Modificar cualquier desplazamiento vuelve a pedir confirmación. Cambiar la selección cancela la vista previa. **Apply & solve** y **Undo** operan sobre el grupo completo.

## Revisar interferencias al mover

**Whole run** y **Move group in 3D** comprueban en vivo la posición propuesta de los caños trasladados y las conexiones afectadas. Se considera el diámetro exterior con aislamiento, 50 mm de separación mínima y el margen propio de cada obstáculo. Las curvas compatibles se evalúan por segmentos con un margen por la flecha de cada cuerda. Se excluyen los pares que comparten nodo. Se incluyen interferencias ya presentes en el proyecto. Un conflicto se indica en rojo sobre el tramo afectado y se identifica por nombre o ID. Si quedan advertencias o conflictos, marcá **Apply with open clearance checks** solo si querés conservar la geometría para seguir editando.

Cargá un rack desde **Structure → Open Stabileo…** y dejalo visible para incluir sus perfiles en la [revisión de separaciones](MOVE_CLEARANCE.md). El panel muestra el nombre del archivo y la cantidad de perfiles revisados. Las cajas que envuelven cada perfil pueden generar avisos conservadores. Los ejes sin sección y las barras omitidas se notifican como revisión incompleta. Cargar, desplazar, ocultar, mostrar o quitar la referencia actualiza la vista previa y cancela la confirmación anterior. La indicación **Rack excluded** aparece sin una referencia de archivo visible, incluso si se está viendo el rack de demostración.

Este control se limita a la posición de destino. La trayectoria del traslado, los cuerpos de bombas y válvulas y las separaciones de mantenimiento requieren una revisión independiente. La edición de punto individual conserva su control geométrico anterior.

En la prueba de navegador de Corridor 17 se desplazan juntos E2, E3 y E4. Al ingresar +1 m en Y, E3 interfiere con **Vessel bay**. Al cambiar a −0,5 m en Y y +0,75 m en Z, los dos extremos de la red siguen fijos y cada conexión crece de 2,000 a 2,194 m. La prueba verifica que **Undo** recupera el proyecto original.

En la misma variante, con [el rack del corredor](examples/corridor-rack.txt) en su posición original, al bajar el grupo 0,24 m sin desplazarlo en X o Y se detectan dos interferencias de E3 con las vigas M7 y M8. Ocultar la referencia deja las vigas fuera del control. Al volver a mostrarla, los avisos reaparecen automáticamente.

## Buscar una posición libre

Cuando el destino propuesto tiene una interferencia, **Find clear position** recorre un eje global desde ese borrador. Elegí el sentido en **Direction** y escribí el paso y el alcance máximo en milímetros enteros. Por ejemplo, en el grupo E2–E4 del ensayo de Corridor 17 con +1 m en Y y sin rack, elegí −Y, pasos de 50 mm y un máximo de 2.000 mm. La primera muestra libre está a 350 mm del borrador. El panel propone +0,65 m en Y respecto del modelo original.

Con el rack visible y el grupo a −0,24 m en Z, con X e Y en cero, tres pasos de 50 mm hacia +Z despejan las vigas M7 y M8. El borrador propuesto queda a −0,09 m en Z.

Revisá los cambios en las conexiones y aceptalos de nuevo antes de aplicar. **Restore previous draft** recupera la propuesta que tenía la interferencia. Si preferís interrumpir la búsqueda, pulsá **Stop search**. Cambiar el desplazamiento, la selección, la configuración de búsqueda o la colocación del rack cancela la búsqueda en curso. La edición se conserva como borrador hasta que uses **Apply & solve**.

La búsqueda recorre hasta 400 muestras. Evalúa destinos en múltiplos del paso hasta el máximo inclusive y omite las geometrías inválidas, los destinos con revisión incompleta y los que siguen en conflicto. Una posición omitida entre muestras podría dar mejor resultado. Si queda una advertencia en cada muestra, revisá las geometrías excluidas antes de volver a intentar.

## Ejemplo con dos anclajes

1. Abrí [Corridor 17](examples/blocked-corridor.json). Seleccioná E1 y usá **Move → Whole run**. El panel identifica el anclaje en N1 y bloquea el traslado. Cerrá con Escape.
2. En las propiedades de E1, ingresá 2 en **At (m from N1)** y elegí **Split here**. Seleccioná E2 y dividilo a 6 m de N3. El tramo central E2 une ahora los puntos libres N3 y N4.
3. Seleccioná E2, activá **Move → Whole run** e ingresá −2 en Y. E2 mantiene sus 6 m y los dos tramos extremos pasan de 2 a 2,828 m cada uno. N1 y N2 permanecen en sus coordenadas.
4. Aplicá el cambio, revisá la red calculada y usá **Undo**. Las dos divisiones deben conservarse.

## Límites

Todos los nodos trasladados deben estar libres, sin carga, desplazamiento impuesto, demanda ni condición hidráulica de borde. Protege los equipos, las válvulas y la dirección de conexión a boquillas fijas. Se aplican las restricciones de edición de grupos sobre datos estructurales e importaciones, arcos, coincidencias de nodos y superposiciones en uniones. La vista previa muestra ejes de caños. Revisá radios, accesorios, interferencias y resultados del cálculo después de editar.

## Reproducción

Desde `web/`, con WASM compilado y Chromium de Playwright instalado, ejecutá

```sh
npm run build
mkdir -p /tmp/workbench-10
STUDY_SHOTS=/tmp/workbench-10 node --test --test-concurrency=1 tests/direct-move*.test.mjs tests/move-clearance*.test.mjs tests/viewer8.test.mjs tests/run-selection.test.mjs
```

Las pruebas de navegador preparan una variante del corredor con cinco tramos y guardan `direct-move-run.png`, `move-group-clash.png`, `move-group.png`, `move-group-steel.png`, `move-clear.png` y `move-clear-steel.png` si se definió `STUDY_SHOTS`.
