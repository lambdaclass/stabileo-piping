# Surge time history of the piping

`analyzeSurge` can integrate the piping's response to the pressure transient in time, instead of applying each leg's peak force statically with a dynamic load factor (DLF). In the web workbench, open **Water Hammer**, check **Structural time history** and set the duration, the minimum pipe reaches, the modes and the modal damping. **Add viscous damper** places a device between a node and ground. A pipe stress DLF of 0 skips the separate static check.

The same run as a JSON command, with `network` the result of `loadExample` named `pump-to-vessel` (the damper values are arbitrary):

```json
{
  "command": "analyzeSurge",
  "event": {"kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05},
  "options": {"durationS": 0.2, "minReaches": 16},
  "stress": {
    "timeHistory": true, "dynamicLoadFactor": 0, "modes": 20, "damping": 0.03,
    "dampers": [{"nodeId": 13, "axis": [1, 0, 1], "dampingNsM": 10000, "deadbandMS": 0}]
  }
}
```

## Dampers and snubbers

`dampers` are viscous devices given with the analysis. The force is −c·sign(v)·max(|v| − v₀, 0) along the axis, with c in N·s/m and the deadband v₀ in m/s (mm/s in the web form). The axis is normalized. Lock-up, release rate, stroke and hysteresis of a manufacturer's device are not modelled.

The snubbers of the model (`stressData.snubbers`) are another thing: rigid, or with their own stiffness, and active in every dynamic solve. They are part of the modal stiffness here too, and their reactions appear in `supportPeaks`.

## Results: `structuralHistory`

- `timesS`, `maxDisplacementM`, `governingRatio`: one sample per hydraulic step, the initial state included. The displacement is the largest translation over the model's nodes; the node can change from one instant to the next.
- `edgePeaks`: for each edge, the instant of its largest utilization with S_L, S_occ, their sum and the occasional allowable. Member forces are summed over the modes with their sign before the stresses are evaluated. The evaluation is that of the occasional check (ASME B31.3 §302.3.6, k = 1.33). `passed` only compares that ratio with 1.
- `damperForcesN`: one row per damper, in input order: the force on the pipe along the given axis at the midpoint of each step, so one sample fewer than `timesS`.
- `supportPeaks`: for each support, the dynamic force (kN) at the instant of its largest norm and the moment (kN·m) at that same instant. Sustained reactions are not included, and the largest moment can occur at another time.
- `frequenciesHz`, `reducedModes`, `reducedPeakRatio`: a second integration with about half of the modes, never splitting a repeated frequency. A warning is given when the two peaks differ by more than 5 % or fall on opposite sides of 1. It indicates sensitivity to the mode count; it does not prove convergence.
- `warnings`.

The hydraulic `pass` and the optional static check `occasionalStress` are independent of the time history. The DLF does not multiply the forces integrated here.

## Method

The method of characteristics gives, for each leg, the thrusts −A·Δp at its start and +A·Δp at its end along its axis, relative to the steady state. Every step is kept, whatever the chart decimation; more than four million leg samples are refused. With `recordLegForces` the result also returns `legForceTimesS`, `endThrustsN` and their sum `forceHistoryN`.

The modal equations start from rest and are integrated with the implicit midpoint rule. The damper force is solved together with the midpoint velocity; an error is returned if that iteration does not converge. At an elbow, the corner is represented by the middle of the arc.

Member forces are recovered from Kφ = ω²Mφ on the free degrees of freedom. Reactions add the projected excitation on the restrained degrees of freedom and subtract the load applied directly to them. Like the stresses, they come from the elastic member forces: the modal damping force is not added.

## Limits

- Supports are linear: no lift-off, gaps or friction during the transient. S_L does include the support states of the sustained case when nonlinear contact is on.
- The pipe's motion does not act back on the fluid.
- Residual flexibility and missing mass of the truncated modes are not included, so a leg's axial force away from the retained modes can be underestimated.
- Hoop stress from the transient pressure is not included; the hydraulic result checks pressure separately.
- A warning is given below 20 steps per shortest retained period. It does not detect a coarse hydraulic grid: in the `pump-to-vessel` example (valve 11 closing in 0.05 s, 0.5 s, 20 modes, 3 % damping, no dampers) the peak utilization is 2.85 with 4 minimum reaches (the default of the command), 2.52 with 16 (the default of the web form) and 2.55 with 64. For a real model, raise the modes and the reaches independently until the quantities of interest settle.
- Modes that are not orthogonal in the mass matrix are refused, since superposing them would count motion twice.

## Verification

- `crates/piping-stress/tests/response_spectrum.rs`: a step force at the tip of a cantilever against the closed-form first bending mode: shear, moment, stress, displacement and time of the peak within 0.3 %.
- `crates/piping-stress/src/dynamics/transient.rs`: the integrator against analytical oscillators, energy dissipated by a coupled damper, second-order convergence in time.
- `web/tests/surge-history.test.mjs`: the wasm module with 20 and 40 modes, and 8 and 16 minimum reaches, on one example. Displacement and utilization change less than 2 % and the damper force less than 5 %. Those are regression limits for that example.

The response of a piping network has not been compared with an independent program, nor the damper law with manufacturer data.
