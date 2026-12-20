# Workbench 8 · Comparar tamaños de caño

## Uso

En una red resuelta, elegí un caño en **Model → Properties → Compare sizes…**. Para modificar varios, usá Ctrl o ⌘ y clic, o **Select group**. Con **Extend to tee or equipment** podés extender la selección hasta una derivación o equipo. Abrí **Compare pipe sizes…**.

1. Conservá el diámetro de cada tramo con **Keep each DN** o elegí un DN común.
2. Seleccioná una fila para ver los problemas detectados, los apoyos más afectados y las conexiones que deberías revisar. **Current** corresponde al recálculo de la red de partida. El historial y el modelo siguen intactos.
3. Usá **Study JSON** para guardar las alternativas. **Cancel** o Escape descartan el estudio. Al cambiar el diámetro se cancela el cálculo en curso.
4. **Apply & solve** cambia únicamente los DN y las cédulas de los tramos seleccionados. Una edición con problemas pendientes requiere confirmación. Un resultado sin convergencia o sin sección de catálogo queda inhabilitado. Una edición resuelta se deshace en un paso.

## Qué se compara

El motor local vuelve a calcular la red actual y cada alternativa con las mismas restricciones del editor. La búsqueda considera las cédulas de la lista del editor para el diámetro indicado. Se omite la combinación idéntica a la actual. Si falta una sección en el catálogo para alguno de los tramos, la fila entera queda sin resultado. Dos designaciones pueden dar el mismo espesor y el mismo costo.

- **Design** corresponde a toda la red. Revisá los motivos de falla aunque la tensión esté por debajo del límite. Un resultado incompleto, con factores de intensificación pendientes o sin convergencia queda fuera de la selección por precio.
- **Est. USD** usa la estimación del motor para la red completa, basada en masa, curvas y apoyos. La diferencia se calcula contra la red inicial. El costo de adaptar boquillas, incorporar reductores, fabricar e instalar queda fuera. El mínimo compara las alternativas calculadas que pasan los controles del motor. La selección final es manual.
- **Stress max** expresa la utilización máxima en porcentaje. **V max** es la velocidad máxima del cálculo hidráulico de referencia. En el JSON la utilización se expresa como fracción.
- **|ΔF| e |ΔM|** son las mayores normas de las diferencias vectoriales de reacción OPE, en kN y kN·m. Cada par compara el mismo apoyo y condición. Los máximos de fuerza y momento pueden corresponder a apoyos o casos distintos. Una inversión de signo cuenta incluso si la magnitud permanece igual. Una pareja faltante deja el indicador sin valor. Para cargas sobre la estructura utilizá la planilla de apoyos y la transferencia de Stabileo. El estudio de tamaños no resuelve el rack.
- **Study JSON** guarda los identificadores de los tramos, secciones de origen, condiciones, restricciones, versión del motor, unidades, avisos de importación, problemas y huellas SHA-256 de las redes de entrada a cada cálculo. Conservá el modelo original junto con el informe para reproducirlo.

Al cambiar DN se mantienen radios, coordenadas, materiales, equipos, accesorios y apoyos. Revisá las conexiones vecinas y las interferencias. El programa no agrega una transición por cambiar de diámetro.

## Importaciones

En **Properties**, **Recorded section** muestra el diámetro exterior y espesor registrados en el modelo, e identifica los elementos rígidos, incluidos los de masa cero. El porcentaje compara el área bruta del anillo con la del DN y cédula de catálogo, antes de descontar corrosión. Se omite en elementos rígidos o cuando faltan dimensiones válidas. Una diferencia de área pequeña no demuestra equivalencia de secciones.

El comparador rechaza el grupo completo si algún tramo tiene una sección registrada. **Apply to all runs** se inhabilita en líneas con esas secciones. Los campos individuales de catálogo se siguen pudiendo editar y conservan la sección estructural importada. En un PCF revisá las hipótesis originales sobre material, temperatura, presión, cédula y apoyos antes de usar las cifras.

## Reproducción

Desde `web/`, con WASM compilado y Chromium instalado:

```sh
npm run build
node --test --test-concurrency=1 tests/pipe-study*.test.mjs tests/caesar-review.test.mjs tests/imports.test.mjs
```

En el ejemplo de dos bombas, seleccioná E1 y E2, elegí DN200 y Sch 80. La prueba contrasta el costo y la utilización máxima con los del modelo aplicado, verifica todos los tramos y deshace la edición. El ejemplo PCF comprueba las hipótesis de importación y la cancelación. El ejemplo XML comprueba la sección registrada de 273,05 × 9,27 mm.
