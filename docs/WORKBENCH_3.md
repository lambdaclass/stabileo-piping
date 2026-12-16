# Workbench 3.0 y visor industrial

Plan de producto del 16 de diciembre de 2026. El [tracker](WORKBENCH_TRACKER.md) registra el estado de cada entrega. Este documento conserva el diagnóstico y las decisiones de diseño. Las propuestas pendientes no describen prestaciones disponibles.

## Punto de partida

El [PR 20](https://github.com/jotabulacios/stabileo-piping-dev/pull/20) incorporó Workbench 2.0 a `main` en `4d906a5`. Ya podemos alternar entre 3D, vista dividida y tabla, revisar bombas y soportes, medir entre nodos, aislar una selección, ver deformadas y superponer una estructura de Stabileo. Las vistas de equipos y soportes tienen detalles esquemáticos. La referencia estructural abierta desde el visor es temporal.

En una notebook, el árbol, las propiedades, las barras y los resultados compiten con el dibujo. Al revisar una falla, la persona necesita ubicarla en la red, entender el caso que gobierna y volver a la tabla sin perder la selección. El área disponible, la legibilidad y la correspondencia entre dibujo y cálculo son los tres criterios de diseño.

## Flujo de referencia

1. Abrir Pump-to-Vessel, seleccionar una bomba desde el árbol y comprobar las conexiones en el dibujo.
2. Entrar en resultados, elegir una condición y ubicar la boquilla y componente gobernantes. Mantener visible de qué condición procede cada cifra.
3. Acercarse a un soporte, distinguir los ejes globales y locales e inspeccionar holgura, reacción y estado disponible.
4. Incorporar una estructura de referencia, acotar la zona de revisión, medir y guardar la vista.
5. Volver al listado de resultados en la misma fila. Un cambio de cámara o visibilidad debe dejar intactos entradas, historial y cálculos.

El tracker distingue las partes disponibles de las que falta construir.

## 1. Interfaz y superficie de trabajo

- Reservar al menos el 70 % de la ventana al lienzo en modo de enfoque a 1356 × 691. Medir el rectángulo de `#viewport-stage` sobre la ventana completa. Verificar además que controles y rótulos no tapen el equipo seleccionado.
- Mantener visibles caso, unidades, escala cuando corresponda, comandos de cámara y salida. Permitir restaurar paneles, pestaña, tamaño del dock y cinta sin recargar el modelo.
- Agrupar comandos por tarea. Evaluar Model, Piping, Supports, Analysis, Results, Review y Deliverables. Usar grupos contextuales cuando otra pestaña solo duplicaría acciones. Priorizar botones reconocibles con texto, ayuda y atajos.
- Organizar el árbol por línea, succión, descarga, lazos, equipos, soportes, estructuras, casos, vistas y problemas. Permitir buscar por tag, DN o ID, seleccionar grupos, controlar visibilidad y aislar. Mantener accesibles los elementos sin línea asignada.
- Dividir el inspector en Geometry, Properties, Loads y Results según la selección. Dejar el tag, caso y veredicto a la vista. Evitar que una ficha de revisión desplace al editor fuera de pantalla.

## 2. Navegación, cortes y mediciones

- Incorporar caja de corte inicializada desde la selección y un margen editable. Permitir mover, escalar, girar, editar cotas y restablecer. Aplicar el corte a geometría, referencias, etiquetas y selección con el mouse. Probar primero una bomba dentro de un rack.
- Extender la tríada actual con vistas por caras y esquinas, centro de órbita elegido por el usuario e historial de cámaras. Guardar vistas con nombre, cámara, proyección, capas, corte y aislamiento. Avisar si falta una referencia externa al restaurar.
- Ofrecer ocultar, mostrar solo, revelar todo, transparencia individual, selección por ventana y menú contextual. Separar ocultar de atenuar. Un componente oculto no debe interceptar clics.
- Ampliar la medición entre nodos a ejes, caras, separación mínima, distancia al acero, aislación, elevación inferior, longitud desarrollada de curvas y cotas persistentes. Identificar puntos, unidades y superficie usada. Una separación sobre dimensiones estimadas se identifica como aproximada.

## 3. Equipos y catálogo dimensional

La tabla del ejemplo identifica una descarga superior y el constructor gráfico actual genera conexiones alineadas. El [modelo Rust](../crates/piping-ir/src/model.rs) admite centro y eje de bomba. El [cálculo](../crates/piping-stress/src/check.rs) puede inferirlos. El [constructor gráfico](../web/src/viewer-components.ts) usa el tramo y proporciones de dibujo. Revisar primero el paso de datos desde Rust hasta TypeScript y la conservación al guardar y reabrir.

- Compartir el mismo sistema de ejes entre cálculo e imagen. Mostrar centro, eje, succión, descarga y caras de boquillas. Preservar posiciones de conexión aunque falten dimensiones. Marcar por separado valores declarados, inferidos y esquemáticos.
- Mejorar voluta, acoplamiento, protector, motor, bancada, pedestales y fundación según los datos disponibles. Probar descarga superior, lateral y una bomba girada. Silenciar las indicaciones que no se puedan justificar con los datos del caso.
- Organizar componentes por especificación, familia, clase, tamaño y origen dimensional. Cubrir válvulas de compuerta, globo, bola, mariposa, retención y control, con accionamiento manual, eléctrico o neumático. Incorporar bridas de cuello, deslizantes y ciegas, juntas, uniones y soldaduras.
- Completar codos de radio largo, corto y segmentados, reducciones concéntricas y excéntricas orientables, tees, derivaciones reforzadas, manómetros, transmisores, caudalímetros, recipientes, tanques e intercambiadores. Mostrar instrumentos solo si están declarados. Separar dimensiones de catálogo verificadas de aproximaciones visuales.

## 4. Soportación e integración con estructuras

- Ampliar zapatos, abrazaderas, pernos en U, guías, topes, muñones, colgantes, resortes constantes y variables, amortiguadores, placas y rigidizadores. Diferenciar restricción analítica y herraje representado.
- Mostrar apoyo, separación, deslizamiento, cierre de holgura y contacto sin converger mediante símbolo y texto además del color. Añadir dirección y magnitud cuando existan resultados compatibles. Consultar los estados de las hojas de cargas por condición. No inferir contacto a partir de un dibujo deformado ni de una reacción nula.
- Permitir consultar barras, perfil y material, asociar un apoyo a una barra o nodo y mostrar la transferencia de cargas con ejes, unidades, tolerancia y sentido de la fuerza. Mantener separados el archivo de referencia y el destino de exportación.
- Evaluar interferencias con acero y comparar desplazamientos térmicos y estructurales. Tratar la incorporación de flexibilidad del rack al cálculo como proyecto independiente con verificación numérica. Una superposición visual no constituye un análisis acoplado.

## 5. Resultados en el modelo

- Tensiones y utilización con leyenda interactiva, umbrales, máximos, navegación por fallos y comparación de condiciones. Diferenciar caso activo, envolvente y resultados sin verificar.
- Superponer geometría original y deformada, vectores, escala de amplificación y comparación entre dos condiciones en la misma cámara. Expresar las mediciones sobre la geometría elegida.
- Mostrar fuerzas Fx, Fy, Fz y momentos Mx, My, Mz en boquillas con flechas, arcos, ejes locales y componente gobernante. Coordinar con la fila de API 610, las unidades y la condición gobernante de bomba, que puede diferir del caso de esfuerzo activo.

## Referencias y criterios de verificación

- [CAESAR II](https://docs.hexagonppm.com/r/en-US/CAESAR-II-Users-Guide/15/336578) para sistemas de coordenadas y lectura de cargas.
- [AutoPIPE](https://bentleysystems.service-now.com/community?id=kb_article&sysparm_article=KB0117444) para tablas de resultados y revisión gráfica.
- [Plant 3D](https://help.autodesk.com/cloudhelp/2025/ENU/Plant3D-SpecEditor/files/GUID-FA0EDD94-F89B-4390-AC31-0D816DF66D70.htm) para catálogos y especificaciones.
- [Cortes](https://help.autodesk.com/cloudhelp/2025/ENU/Navisworks/files/GUID-38AEF8DD-A496-4EE3-865A-615BECCFE506.htm) y [medición en Navisworks](https://help.autodesk.com/cloudhelp/2026/ENU/Navisworks/files/GUID-F792FBD7-E753-45B2-99DD-51DFACFD23F7.htm) para revisión espacial.

Validar con una línea simple, una instalación densa y una estructura desplazada. Probar notebook y escritorio, perspectiva y ortográfica, SI e inglés y resultados ausentes. Comparar el modelo guardado antes y después de acciones visuales. Registrar pruebas, limitaciones y commit en el tracker. Mantener vigentes las [advertencias de ingeniería](KNOWN_ISSUES.md).
