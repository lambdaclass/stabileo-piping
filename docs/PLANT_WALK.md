# Walk through the plant

Open **Views → Walk** in the static 3D view. To start near a specific point, select a run or node first. The starting position is 3 m towards −Y from the selection, looking back at it. With no selection the camera starts outside the plant looking towards its centre.

The floor starts at the grid elevation inferred for the drawing. The eye starts 1.65 m above it. **Position** lets you enter X, Y, floor Z and eye height in plant metres, plus heading and tilt in degrees. Confirm the floor elevation against the project. The camera stays at the resulting Z until you set another position or reset.

| Control | Effect |
| --- | --- |
| W, S | Move forwards or backwards in the horizontal plane |
| A, D | Move left or right |
| Arrows or drag | Look around. Heading 0° faces +X, 90° faces +Y and positive tilt looks up |
| Speed | 0.4, 1.5 or 4 m/s |
| Reset | Return to the starting position and direction |
| Esc | Cancel the position form, or exit the walk and restore the original view |

To reproduce the pump view on the public Industrial station, enter X −1.8, Y −5.5, floor Z 0, height 1.65, heading 39° and tilt 0°. For a view up at the rack, use X 10, Y −3.3, heading 46° and tilt 14°.

Walking is a visual inspection. The camera can pass through objects. It does not follow stairs, check headroom, establish accessible routes or calculate clearances. Some equipment and support shapes are schematic. Use project dimensions and clearance checks for engineering decisions.

Clear section cuts, isolation and hidden or faded runs first. Finish interactive editing, measurement or playback, and leave split and deformed views. Walking pauses when focus is lost. A replacement model ends the walk. The temporary perspective camera is separate from saved views and project data.

From `web`, run `npm run build` and `node --test --test-concurrency=1 tests/walk*.test.mjs` to repeat the movement and browser tests.
