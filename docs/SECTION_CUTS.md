# Reading a pipe section in the 3D viewer

Open **Views**, enter the centre and size of the box in plant metres, then use **Apply** and **Fit box**. In Solid and Edges the cut wall follows the pipe colour, including the result scale and selection. Amber marks a cut through insulation. Toggle Insulation under Display to see the metal alone. The counts are straight runs intersected per layer, so cutting both ends of one run counts once. A saved view restores the box.

## Reproduce a section

Open the public Industrial station example. On E1 the outside diameter is 168.3 mm, the wall is 7.11 mm and the insulation is 50 mm. The bore diameter is 154.08 mm.

| View | Centre XYZ (m) | Size XYZ (m) | Rotation XYZ (degrees) |
| --- | --- | --- | --- |
| Cross section | 0, 0, 2.5 | 0.34, 0.34, 0.34 | 0, 0, 0 |
| Oblique | 0, 0, 2.5 | 0.35, 0.37, 0.38 | 0, 24, 0 |
| Longitudinal | 0, 0.1, 2.5 | 0.35, 0.2, 0.54 | 0, 0, 0 |

## Scope

A declared section takes priority. Otherwise the wall comes from the nominal size and schedule via the engine catalogue. Unknown or inconsistent dimensions leave the metal unfilled. The number of unavailable walls refers to eligible straight runs before clipping. A known insulation layer can still be shown.

The drawing uses the trimmed, faceted cylinders in the static view. Each face is inset by 0.01 mm to avoid clipping artefacts. Read dimensions from the model. The cut does not measure remaining thickness, check clearance or change the calculation.

Bends, reducers, rigid components, fittings, runs with strainers, equipment and imported meshes remain outside this feature. Hidden and faded runs have no fills. Playback, deformation, wireframe, X-ray and line views suppress cut faces.

From `web`, run `npm run build` and `node --test --test-concurrency=1 tests/tube-*.test.mjs` to repeat the geometry, colour and browser checks.
