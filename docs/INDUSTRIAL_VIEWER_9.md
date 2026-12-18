# Industrial Viewer 9.2 | Surge playback

Open **Analysis → Surge**, leave **Record 3D wave** selected and run the study. Choose **View wave in 3D**. A pipe turns red where head rises above its initial value and blue where it falls below it. The scale stays fixed across all pipes and times. Values are head changes in metres. For nonzero changes below 0.001 m, the colour scale spans at least ±0.001 m to keep small residuals near neutral. The readout and CSV retain the measured values. A blue band alone does not establish vacuum or column separation.

Choose a pipe and move the station slider to inspect its history. Distance runs from the pipe's start node to its end node. The marker on the pipe and cursor on the plot follow the selected station and sample. Use the arrows for single samples, **Play** to resume from the selected sample (12 seconds for a full record, restarting only at the end), or **Peak** for the largest recorded absolute change. Click the trace to pause at the nearest saved instant. The time display gives simulation time. **Export station CSV** saves every recorded time and signed head change at that station, with pipe direction and fractional distance. **Export PNG** captures the current view with the time and colour scale. Changing the study clears the previous playback.

## Reproduce a reflection

Import the [600 m line](examples/surge-line.json). Set valve E2 to start closing at 0.1 s, with a 0.2 s closure and exponent 2. Use constant demand, a wave speed of 1000 m/s and a duration of 3 s. For the [browser test](../web/tests/wave-playback.test.mjs), set 60 minimum reaches, 400 history points and a dynamic load factor of zero. The reference JSON uses a finer grid.

At 0.4 s, the station at the valve shows a rise while the station at 25% of the pipe is still near its initial head. At 1.6 s the reflected wave has reached the valve and its head change is negative. The [branched line](examples/surge-branch.json) provides a second case. See the [hydraulic reference](SURGE_REFERENCE.md) for the separate numerical checks.

## Pick a station on the model

Choose **Pick A** or **Pick B** on the playback bar. Hover over a pipe to preview the saved station, fraction from the pipe start and signed change in head. The ring shows the snapped location. Click to confirm. Picking B opens the comparison automatically. Press **Esc** or click the active button again to cancel. A miss keeps the tool active. Orbit and pan still work. The pipe selectors and sliders remain available for exact sample selection.

The [picker](../web/src/wave-pick.ts) measures screen distance to each visible pipe path. It corrects for perspective and uses the accumulated length of the drawn path, including bends. It then snaps to the nearest retained fraction. The snapped station must lie inside both the viewport and the section cut. At projected crossings the nearer eligible segment wins a distance tie. Rotate the view when a pipe points directly at the camera, or isolate a pipe to resolve an overlap. The recorded samples and simulation remain unchanged.

## Compare two stations

Select **Compare stations** and choose the pipe and station for A and B. Both traces share a time cursor and a vertical scale. The solid blue trace belongs to A and the dashed orange trace to B. The letters on the pipes identify the stations. **Min** and **Max** seek the earliest saved time of the minimum or maximum at that station. **Peak** moves A to the largest recorded absolute change in the network.

The initial threshold is 10% of the largest sampled absolute head change, rounded to three significant digits. For each station the time mark is the first saved time at which |ΔH| reaches or exceeds that common positive threshold in metres. **Δt B − A** is signed. A positive value means that B crossed later. If either station has no mark, the lag stays blank. Selecting two pipe ends at the same junction also counts as a single station, so the viewer disables marking and clears both arrival times and the lag in the chart and CSV. The recorder uses the actual timestamps, including a possible shorter final interval.

On the 600 m line above, place A at 100% and B at 25% and enter 10 m. The first front travels 450 m at 1000 m/s. The [browser regression](../web/tests/wave-playback.test.mjs) checks a delay of +0.45 s and −0.45 s when the stations are exchanged. For the [branch example](examples/surge-branch.json), the two stations can be on different pipes.

Before interpreting a delay as travel time, check that both marks follow the same front. Reflections, attenuation, branching and the sampling interval can shift or obscure a crossing. To measure another event, seek on the plot and click the A or B time button. The asterisk identifies a manual pick. Two manual marks work even with an empty or zero threshold. Only automatic crossings need a finite positive threshold. Changing the threshold or resetting restores first crossings. Changing a station resets its own pick. **Export comparison CSV** includes each station's location, signed history, mark time and source, the common threshold and the signed lag. Empty lag cells indicate unavailable comparisons.

## Data and limits

- API callers opt in with `options.recordWaveProfile = true` on `analyzeSurge`. Each entry in `waveProfile.pipes` contains `edgeId`, `fractions` from 0 to 1, and `deltaHeadM[time][station]` on the shared `historyTimesS` grid. Lumped valves and pumps have no internal propagation distance.
- Each colour band takes the nearest retained station on the drawn path. The first row is zero. Peaks can fall between saved times or stations. Use the full solver envelopes to review extremes.
- Recording is limited to one million scalar samples per study. The recorder increases the spacing between retained stations when needed and reports the stride in the assumptions. If both ends of every pipe cannot fit at every saved time, it omits the profile with a warning. The hydraulic solve and its envelopes keep their original resolution.
- This view displays hydraulic results. The structural [pressure-cycle review](CORE_6_PRESSURE.md) is a separate quasi-static study. Playback has no effect on design verdicts.
