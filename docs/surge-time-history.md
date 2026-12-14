# Golpe de ariete y respuesta estructural en el tiempo

En **Water Hammer** activar **Structural time history**. Elegir el evento, la duración, la resolución hidráulica, los modos y el amortiguamiento modal. **Add viscous snubber** agrega un dispositivo entre un nodo y tierra. Se pueden combinar varios. La web pide el umbral en mm/s y lo convierte a m/s. El eje se normaliza. Un DLF de cero permite omitir el cálculo estático cuando está activa la historia y no se pidió DLF modal.

El comando JSON es `analyzeSurge`. Para reproducir el ensayo de la web, pasar como `network` el resultado de `loadExample` con nombre `pump-to-vessel` y agregar estos campos. Los valores del dispositivo son de prueba.

```json
{
  "event": {"kind":"valveClosure","edgeId":11,"closureTimeS":0.05},
  "options": {"durationS":0.2,"minReaches":16},
  "stress": {
    "timeHistory":true,"dynamicLoadFactor":0,"modes":20,"damping":0.03,
    "snubbers":[{"nodeId":13,"axis":[1,0,1],"dampingNsM":10000,"deadbandMS":0}]
  }
}
```

## Qué devuelve structuralHistory

- `timesS`, `maxDisplacementM` y `governingRatio` contienen una muestra por instante hidráulico, incluido el estado inicial. El desplazamiento es el máximo de la norma entre los nodos originales. El nodo gobernante puede cambiar.
- `edgePeaks` identifica por tramo el instante de máxima utilización, S_L, S_occ, suma y admisible en MPa. Se recombinan las fuerzas internas con su signo en cada extremo antes de evaluar las tensiones. El evaluador ocasional del repositorio usa k = 1,33. El resultado es una estimación modal. El campo `passed` por tramo solo compara la razón calculada con 1.
- `snubberForcesN` contiene una fila por dispositivo en orden de entrada. La fuerza sobre el caño está orientada según el eje declarado y corresponde al punto medio de cada intervalo. Hay una muestra menos que en `timesS`.
- `supportPeaks` informa fuerza dinámica en kN y momento simultáneo en kN·m en el punto medio de mayor norma de fuerza para cada apoyo. No incluye SUS. El máximo de momento puede ocurrir en otro instante.
- `frequenciesHz`, `reducedModes`, `reducedPeakRatio` y `warnings` permiten revisar la sensibilidad. La segunda integración usa aproximadamente la mitad de los modos y evita dividir frecuencias repetidas. Si no hay un corte posible, la razón reducida es nula. Se advierte si cambia el veredicto o si la diferencia supera el 5 % del pico completo. Es un diagnóstico, no una certificación de convergencia.
- El indicador hidráulico `pass` y el chequeo estático opcional `occasionalStress` son independientes de la historia. El DLF no multiplica los empujes usados en la integración.

## Método y límites

El método de características entrega −A Δp inicial y +A Δp final sobre el eje de cada tramo, relativos al régimen estacionario. La excitación conserva todos los pasos aunque se reduzcan los puntos del gráfico hidráulico. Se rechazan más de cuatro millones de muestras tramo–instante. Con `recordLegForces` se exponen también `legForceTimesS`, `endThrustsN` y la suma `forceHistoryN`.

El integrador de punto medio implícito parte del reposo. Se normaliza cada forma por √(1000 φᵀMφ) con M en toneladas. Los codos recortados usan el punto medio del arco. El dispositivo ejerce −c sign(v) max(|v|−v₀,0) con c en N·s/m. La fuerza se resuelve junto con la velocidad del punto medio. Si la iteración no converge, se devuelve un error. El modelo no representa las leyes de bloqueo, alivio, carrera ni histéresis de un fabricante.

La recuperación de esfuerzos usa Kφ = ω²Mφ en grados libres. En las reacciones se corrige la inercia proyectada de los grados restringidos y se descuenta la excitación aplicada directamente sobre ellos. Los apoyos dinámicos son lineales. La hidráulica no recibe realimentación estructural. Se excluyen la flexibilidad residual, la masa faltante y la tensión de pared por presión transitoria. Revisar por separado presión, cavitación, condiciones de contacto, capacidad de los dispositivos, duración del evento y vibración posterior.

## Verificación y continuidad

Desde la raíz del repo dev ejecutar `cargo test --release --workspace`. Desde `web` ejecutar `npm run build:wasm`, `npm run build` y `node tests/surge-history.mjs`.

- `crates/piping-stress/tests/response_spectrum.rs` contrasta un escalón en el extremo de un voladizo con la solución analítica del primer par de modos. Controla cortante, momento, tensión, desplazamiento y tiempo del pico con tolerancia del 0,3 %.
- `crates/piping-stress/src/dynamics/transient.rs` contrasta el integrador con osciladores analíticos, comprueba disipación de energía y convergencia temporal de segundo orden.
- `web/tests/surge-history.mjs` usa el módulo WASM real. Compara 20 y 40 modos con 16 subdivisiones mínimas y 8 frente a 16 con 20 modos. En este ejemplo se exige menos de 2 % de variación en desplazamiento y utilización y menos de 5 % en fuerza del dispositivo. Esos límites son de regresión para este ejemplo.
- Para otro modelo, aumentar independientemente los modos y la resolución temporal hasta estabilizar las magnitudes de interés. La advertencia por menos de 20 pasos por período retenido es solo una detección inicial. Una razón estable no garantiza convergencia de las fuerzas locales.
- Antes de aprobar un uso de diseño con dispositivos reales, contrastar la ley de fuerza con datos del fabricante y la red con una referencia independiente. Para ampliar la cobertura quedan el contacto dinámico, la corrección de modos truncados y el acoplamiento bidireccional.
