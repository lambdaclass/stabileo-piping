// Assemble only verified diagnostic records. Rejected lateral trials are
// labelled separately and never substituted with a fixed-seat solution.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { seismicBases } from "../../web/src/seismic-bases.ts";

const esc = (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const fmt = (v, n = 3) => {
  if (!Number.isFinite(v)) throw Error("Missing finite result.");
  return v.toFixed(n);
};
const table = (labels, rows) =>
  '<div class="scroll"><table><thead><tr>' +
  labels.map((x) => "<th>" + esc(x) + "</th>").join("") +
  "</tr></thead><tbody>" +
  rows.map((row) => "<tr>" + row.map((x) => "<td>" + esc(x) + "</td>").join("") + "</tr>").join("") +
  "</tbody></table></div>";
const notes = (items) =>
  "<details><summary>Scope and warnings (" +
  items.length +
  ")</summary><ul>" +
  items.map((x) => "<li>" + esc(x) + "</li>").join("") +
  "</ul></details>";
const ids = (nodes) => nodes.map((x) => "N" + x).join(", ") || "None";
const tag = (id, title) => '<div class="tag"><b>' + id + "</b> " + title + "</div>";

function historyChart(t) {
  const series = [31, 17, 30, 48].map((node) => {
    const vals = t.steps.map((s) => -s.supports.find((r) => r.node === node).actionKn[2]);
    if (!vals.every(Number.isFinite)) throw Error("Missing thermal history.");
    return vals;
  });
  const leg = t.path.stepsPerLeg,
    x = (i) => 55 + (832 * i) / (t.steps.length - 1);
  const top = Math.ceil(Math.max(...series.flat()) / 3) * 3,
    bottom = Math.floor(Math.min(...series.flat()) / 3) * 3;
  const y = (f) => 35 + (194 * (top - f)) / (top - bottom);
  let svg =
    '<svg viewBox="0 0 940 278" role="img" aria-label="Signed downward force in kN over heating and cooling steps">';
  for (let i = 0; i <= 2 * t.path.cycles; i++) {
    const centre = x(i * leg);
    if (i % 2)
      svg +=
        '<rect x="' +
        x((i - 1) * leg) +
        '" y="35" width="' +
        (centre - x((i - 1) * leg)) +
        '" height="194" fill="#fff1da"/>';
    svg +=
      '<text text-anchor="middle" x="' +
      centre +
      '" y="20">' +
      (i % 2 ? "Hot" : "Cold") +
      '</text><text text-anchor="middle" x="' +
      centre +
      '" y="253">' +
      (i ? "Step " + i * leg : "Installed") +
      "</text>";
  }
  for (let n = bottom; n <= top; n += 3)
    svg +=
      '<text x="40" y="' +
      (y(n) + 4) +
      '" text-anchor="end">' +
      n +
      '</text><path d="M55 ' +
      y(n) +
      'h832" stroke="' +
      (n ? "#ccd9e2" : "#50677d") +
      '"/>';
  return (
    svg +
    series
      .map((values, k) => {
        const colour = ["#00857f", "#293a72", "#c15418", "#8449a8"][k];
        return (
          '<polyline stroke="' +
          colour +
          '" fill="none" stroke-width="2.8" points="' +
          values.map((v, i) => x(i) + "," + y(v)).join(" ") +
          '"/>' +
          values
            .map((v, i) =>
              i % leg
                ? ""
                : '<circle r="4" fill="' +
                  colour +
                  '" cx="' +
                  x(i) +
                  '" cy="' +
                  y(v) +
                  '"><title>' +
                  fmt(v) +
                  " kN</title></circle>",
            )
            .join("")
        );
      })
      .join("") +
    "</svg>"
  );
}

function movingSection(m, t, f) {
  if (!m) return "";
  if (
    m.schema !== "hx201-thermal-feedback/1" ||
    m.frameSha256 !== f.frameSha256 ||
    m.status !== "hold" ||
    m.verdict !== null ||
    m.synthetic !== true ||
    m.station !== t.station ||
    ["id", "temperatureC", "installTemperatureC", "pressurePa"].some(
      (k) => m.condition[k] !== t.condition[k],
    ) ||
    m.path.cycles !== t.path.cycles ||
    m.path.stepsPerLeg !== t.path.stepsPerLeg ||
    m.steps.length !== t.steps.length ||
    m.checks.length !== 9 ||
    [
      "engineResidual",
      "frictionMemory",
      "compatibility",
      "steelMotion",
      "steelModel",
      "anchorForce",
      "anchorMoment",
      "totalForce",
      "totalMoment",
    ].some((id) => !m.checks.some((c) => c.id === id)) ||
    !m.checks.every(
      (c) =>
        c.passed &&
        Number.isFinite(c.value) &&
        c.value >= 0 &&
        Number.isFinite(c.limit) &&
        c.value <= c.limit,
    )
  )
    throw Error("Unverified moving-seat history or mismatched cycle inputs.");
  const peak = m.summary.peakSeatMotion;
  const h = m.summary.hotSeatEffect;
  const stiffness = m.sensitivity.shearStiffnessTenth;
  const trend = m.memory.firstReturn.slice(0, 5).map((c) => {
    const fixed = t.memory.firstReturn.find((s) => s.node === c.node);
    if (!fixed) throw Error("Missing fixed-seat comparison.");
    return [
      "N" + c.node,
      fmt(fixed.differenceKn),
      fmt(c.differenceKn),
      m.steps[0].supports.find((q) => q.node === c.node).seatMotionM
        ? fmt(
            1000 *
              Math.max(
                ...m.steps.map((s) => Math.hypot(...s.supports.find((q) => q.node === c.node).seatMotionM)),
              ),
          )
        : "Off steel",
    ];
  });
  return `<section id="moving">${tag("04", "Coupled thermal history")}<h2>What changes when the frame moves?</h2>
    <p>20 seats move with the steel. Colour and sign match the fixed-seat chart. The coupled solve uses linear steel and carries slip between steps. Equipment and N1 remain nearly fixed.</p>
    <div class="key"><span>Downward force · kN</span><span><i style="background:#00857f"></i>N31</span><span><i style="background:#293a72"></i>N17 · HX inlet</span><span><i style="background:#c15418"></i>N30</span><span><i style="background:#8449a8"></i>N48</span></div>
    ${historyChart(m)}
    <aside>Peak travel is <b>${fmt(peak.magnitudeM * 1000)} mm at N${esc(peak.node)}</b>. ${h ? "At the first hot state, the largest force change against the same solver with fixed seats is " + fmt(h.differenceKn) + " kN at N" + esc(h.node) + "." : "Fixed-seat control withheld."}</aside>
    <p>The table compares the magnitude of the force change between installation and the first cold return. The two histories below use different contact formulations. The hot comparison above isolates seat flexibility.</p>
    ${table(["Support", "Fixed seats ΔF · kN", "Moving seats ΔF · kN", "Peak seat travel · mm"], trend)}
    <p>Seats that lift during heating or cooling · fixed ${esc(ids([...new Set(t.events.filter((e) => e.event === "lift").map((e) => e.node))]))} · moving ${esc(ids([...new Set(m.events.filter((e) => e.event === "lift").map((e) => e.node))]))}. ${m.sensitivity.stepHalving.stateChanged ? "Refining the load increments changed a contact state." : ""}</p>
    <p>Reducing the assumed shear stiffness by a factor of ten ${stiffness.withheld ? "gave no verified comparison." : "changes the force by up to " + fmt(stiffness.differenceKn) + " kN over the full path and " + fmt(stiffness.cycleEnds.differenceKn) + " kN at cycle endpoints."} The separate P-Δ check changes seat movement by up to ${fmt(1000 * m.sensitivity.omittedPDelta.maxSeatMotionM)} mm.</p>
    <details><summary>Independent checks and tolerances</summary>${table(
      ["Residual", "Measured", "Limit", "Unit"],
      m.checks.map((c) => [c.id, c.value.toExponential(2), c.limit.toExponential(1), c.unit]),
    )}</details>
    ${notes([...m.limitations, ...m.warnings])}</section>`;
}

function spectrumSection(r, t) {
  if (!r) return "";
  if (
    r.format !== "station-dynamic/1" ||
    r.network !== t.station ||
    r.conditionId !== t.condition.id ||
    r.status !== "hold" ||
    r.synthetic !== true ||
    r.verdict !== null ||
    r.cases.map((c) => c.axis).join() !== "X,Y"
  )
    throw Error("Expected separate X and Y response spectrum cases.");
  const m = r.modal;
  if (
    m.modeCounts.mass !== m.modes.length ||
    m.target !== 0.9 ||
    (m.targetAxes !== undefined && (!Array.isArray(m.targetAxes) || m.targetAxes.length !== 2 ||
      m.targetAxes[0] !== "X" || m.targetAxes[1] !== "Y")) ||
    ![m.modeCounts.coarse, m.modeCounts.fine].every(n => Number.isSafeInteger(n) && n > 0) ||
    m.modeCounts.coarse > m.modeCounts.fine || m.modeCounts.fine > m.modeCounts.mass ||
    ["X", "Y", "Z"].some(axis => {
      const v = m.cumulativeMass[axis];
      // Mirror the study's bounds. Check the raw fraction before formatting.
      return !Number.isFinite(v) || v < 0 || v > 1 + 1e-6 || m.adequate[axis] !== (v >= m.target);
    }) ||
    r.cases.some((c) => typeof c.checks.converged !== "boolean")
  )
    throw Error("Missing spectral refinement or mass check.");
  const basis = seismicBases(r);
  const rows = r.cases.map((c) => [
    c.axis,
    fmt(m.cumulativeMass[c.axis] * 100, 1) + "%" + (m.adequate[c.axis] ? "" : " · low"),
    fmt(c.baseShearKn.static),
    fmt(c.baseShearKn.amplitude),
    fmt(c.peakDisplacement.m * 1000, 2) + " · N" + c.peakDisplacement.node,
    c.checks.converged ? "Converged" : "Unresolved",
  ]);
  const nodes = new Set(r.cases.flatMap((c) => c.linearContactQuestioned));
  return `<section id="seismic">${tag("05", "Linear pipe dynamics")}<h2>How does the horizontal spectrum compare with static inertia?</h2>
    <p>Illustrative spectrum · ${fmt(100 * r.demand.dampingRatio, 0)}% damping · ${fmt(r.demand.zpaG, 2)} g rigid acceleration · ${fmt(r.demand.plateauG, 2)} g plateau. Fundamental frequency ${fmt(m.fundamentalHz)} Hz. Mass participation uses ${esc(m.modeCounts.mass)} modes.</p>
    ${table(["Axis", "Modal mass", "Static shear kN", "Dynamic shear kN", "Peak mm", "Refinement"], rows)}
    <p>${esc(basis.scope)}</p>
    ${basis.review ? "<aside>" + esc(basis.review) + "</aside>" : ""}
    ${table(["Basis", "Modes", "Solver record"], basis.rows)}
    <aside>The pipe model holds every seat in both directions. Contact is uncertain at <b>${esc(ids([...nodes]))}</b>. These unsigned amplitudes occur at different times. Do not add them to operating loads.</aside>
    ${table(
      ["Support", "Vertical · X kN", "Contact · X", "Vertical · Y kN", "Contact · Y"],
      [...nodes].map((node) => [
        "N" + node,
        ...r.cases.flatMap((c) => {
          const q = c.supports.find((s) => s.node === node);
          return [fmt(q.amplitude[2]), q.contact];
        }),
      ]),
    )}
    <p>Each direction acts alone. Vertical response and motion of the steel are outside this calculation.</p>
    ${notes([...r.limitations, ...r.warnings])}</section>`;
}

export function operatingReport(t, l, f, paired = [], { moving, spectrum } = {}) {
  if (
    t.schema !== "hx201-thermal-path/1" ||
    f.schema !== "hx201-flexible-bases/1" ||
    l.format !== "hx201-lateral-contact/1" ||
    [t, l, f].some((r) => r.status !== "hold" || r.verdict != null || !r.synthetic) ||
    t.condition.id !== l.conditionId ||
    f.conditionId !== l.conditionId ||
    !Number.isInteger(t.path.cycles) ||
    t.path.cycles < 1 ||
    t.path.cycles > 4 ||
    !Number.isInteger(t.path.stepsPerLeg) ||
    t.path.stepsPerLeg < 1 ||
    t.path.stepsPerLeg > 32 ||
    t.steps.length !== 1 + 2 * t.path.stepsPerLeg * t.path.cycles
  )
    throw Error("Expected matching HX-201 diagnostic records.");
  const studies = [t, l, f, moving, spectrum, ...paired].filter(Boolean);
  for (const field of ["networkSha256", "proposedFrameSha256"]) {
    const keys = new Set(studies.map((r) => r.fixture?.[field]).filter(Boolean));
    const source = field === "networkSha256" ? f.sources?.network?.sha256 : f.frameSha256;
    if (source) keys.add(source);
    if (keys.size > 1) throw Error("Inconsistent station fingerprints.");
  }
  if (
    f.evidence &&
    (f.evidence.status !== "hold" ||
      f.evidence.verdict !== null ||
      f.stiffness.factor !== 1 ||
      f.evidence.scope.networkSha256 !== f.sources.network.sha256 ||
      f.evidence.scope.frameSha256 !== f.sources.frame.sha256 ||
      ["pump", "exchanger", "steelBase"].some((k) =>
        ["translationKnM", "rotationKnmRad"].some(
          (key) => f.evidence.stiffness[k][key] !== f.stiffness.applied[k][key],
        ),
      ))
  )
    throw Error("Spring results do not correspond to the evidence.");
  const top = t.memory.firstReturn[0];
  for (const n of [
    top.node,
    l.settings.windSpeedMS,
    l.settings.accelerationG,
    ...["pump", "exchanger", "steelBase"].map((k) => f.stiffness.applied[k].translationKnM),
  ])
    if (!Number.isFinite(n) || n <= 0) throw Error("Invalid station input.");
  if (new Set(l.cases.map((c) => c.action + c.direction)).size !== l.cases.length)
    throw Error("Duplicate lateral case.");
  const names = {
    rigid: "Fixed connections",
    equipment: "Equipment springs",
    bases: "Base springs",
    both: "Both sets of springs",
  };
  const state = l.cases.filter((c) => c.solved);
  const rows = l.cases.map((c) => {
    const p = paired.find((r) => r.trial.action === c.action && r.trial.direction === c.direction);
    if (
      p &&
      (p.format !== "hx201-lateral-feedback/1" ||
        p.status !== "hold" ||
        p.verdict !== null ||
        p.frameSha256 !== f.frameSha256 ||
        p.conditionId !== l.conditionId ||
        l.motion !== null ||
        Object.entries(l.settings).some(([k, v]) => p.settings[k] !== v) ||
        !c.solved ||
        p.supports.length !== l.supports.length ||
        new Set(p.supports.map((s) => s.node)).size !== l.supports.length ||
        p.supports.some(
          (s) => !l.supports.some((u) => u.node === s.node) || s.before.length !== c.actions[s.node].length,
        ) ||
        [p.replay.forceResidualKn, p.replay.motionResidualM, p.replay.momentResidualKnm].some(
          (n) => !Number.isFinite(n) || n < 0,
        ) ||
        !p.supports.every((s) => s.before.every((v, i) => Math.abs(v - c.actions[s.node][i]) < 1e-7)) ||
        !(
          p.replay.forceResidualKn <= 1e-6 &&
          p.replay.motionResidualM <= 1e-9 &&
          p.replay.momentResidualKnm <= 1e-6
        ))
    )
      throw Error("Check coupled result for " + c.id);
    return [
      c.id,
      c.solved ? ids(c.openNodes) : "Unsolved",
      p ? ids(p.finalOpen) : "Withheld",
      c.solved ? fmt(-c.actions[31][2]) : "—",
      p ? fmt(-p.supports.find((s) => s.node === 31).after[2]) : "—",
      p
        ? fmt(
            1000 *
              Math.max(...p.supports.filter((s) => s.role === "steel").map((s) => Math.hypot(...s.motionM))),
          )
        : "—",
      p ? p.history.length : "—",
    ];
  });
  if (l.motion !== null || paired.length !== rows.filter((r) => r.at(-1) !== "—").length)
    throw Error("Check lateral inputs.");
  const css = `
    *{box-sizing:border-box}body{background:#eff4f6;color:#142e40;font:15px/1.5 system-ui,sans-serif;margin:0}
    main{max-width:1120px;margin:auto;padding:26px}header,section{background:white;border:1px solid #d5e1e6;padding:24px 30px;margin-bottom:18px;border-radius:12px}
    header{color:white;background:#13324a;border:0;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
    header p{color:#c1d9ea;margin:0}header b{background:#ffe1a9;color:#704110;padding:5px 11px;border-radius:5px;font-size:13px}
    h1,h2{font-weight:650;letter-spacing:-.03em;line-height:1.2;margin:5px 0 10px}h1{font-size:27px}h2{font-size:24px}
    p{margin:6px 0 14px;color:#445d70}.tag{color:#147670;font-size:12px;letter-spacing:.09em;text-transform:uppercase;font-weight:650}.tag b{margin-right:9px}
    svg{width:100%;display:block}text{fill:#4d6578;font-size:12px}.key{display:flex;flex-wrap:wrap;gap:18px;font-size:13px;font-weight:600}
    .key i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:5px}
    .scroll{overflow:auto}table{width:100%;border-collapse:collapse;text-align:right;white-space:nowrap;font:14px/1.4 system-ui;font-variant-numeric:tabular-nums}
    th,td{padding:9px;border-bottom:1px solid #deeaee}th{font-size:12px;color:#37586a;background:#edf5f7}th:first-child,td:first-child{text-align:left;font-weight:600}
    summary{cursor:pointer;color:#126b75;font-weight:600}details{margin-top:13px;font-size:13px}li{overflow-wrap:anywhere}
    aside{color:#0b5855;border-left:3px solid #168b83;background:#ebf7f6;margin:15px 0;padding:10px 16px}
    @media(max-width:700px){main{padding:10px}section,header{padding:15px}h2{font-size:20px}}
    @media print{section{break-inside:avoid}body{background:white}main{padding:0}table{font-size:11px}td,th{padding:5px}}
  `;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <title>HX-201 · Support response</title><style>${css}</style><main>
    <header><div><h1>HX-201 &nbsp; / &nbsp; Support response</h1><p>Stabileo Piping &nbsp; · &nbsp; Synthetic hot-water station &nbsp; · &nbsp; Separate load studies</p></div><b>On hold · No design approval</b></header>
    <section id="thermal">${tag("01", "Installation and thermal history")}<h2>How much load remains after cooling?</h2>
    <p>Fixed seats · ${t.path.cycles} cycles · ${t.path.stepsPerLeg} steps per leg · Temperature endpoints ${fmt(t.condition.installTemperatureC, 0)} and ${fmt(t.condition.temperatureC, 0)} °C. Shading marks heating.</p>
    <div class="key"><span>Downward force · kN</span><span><i style="background:#00857f"></i>N31</span><span><i style="background:#293a72"></i>N17 · HX inlet</span><span><i style="background:#c15418"></i>N30</span><span><i style="background:#8449a8"></i>N48</span></div>
    ${historyChart(t)}
    <aside>The largest change in the force vector after the first full cycle is <b>${fmt(top.differenceKn)} kN at N${esc(top.node)}</b>. The vertical component alone changes by ${fmt(Math.abs(top.toKn[2] - top.fromKn[2]))} kN.</aside>
    <p>The model applies full weight with contents at installation. Reactions are reconstructed from motion and contact history. The largest force change over the last cycle is ${fmt(t.memory.lastCycleKn)} kN.</p>
    ${notes([...t.limitations, ...t.warnings])}</section>
    <section id="flexibility">${tag("02", "Equipment and foundations")}<h2>How sensitive are support loads to stiffness?</h2>
    <p>Static OPE · The steel bends in all four cases. Downward pipe forces in kN. Negative values act upward.</p>
    ${table(
      ["Boundary model", "N31", "N17 · HX inlet", "Pumps", "On steel", "Open seats", "Iterations"],
      f.cases.map((c) => [
        names[c.id],
        ...[31, 17].map((n) => fmt(-c.supports.find((s) => s.node === n).actionKn[2])),
        fmt(-f.groupTotalsKn[c.id].pump[2]),
        fmt(-f.groupTotalsKn[c.id].steel[2]),
        ids(c.openNodes),
        c.convergence.iterations,
      ]),
    )}
    <aside>Translational springs in kN/m · Pumps ${fmt(f.stiffness.applied.pump.translationKnM, 1)} · Exchanger ${fmt(f.stiffness.applied.exchanger.translationKnM, 1)} · Steel bases ${fmt(f.stiffness.applied.steelBase.translationKnM, 1)}.</aside>
    <p>Spring properties require review. Each connection has a separate spring. The pump elements link their flanges. The two exchanger connections have no shared shell stiffness. Base springs carry tension and compression. Soil separation and anchor strength remain unchecked.</p>
    ${f.evidence ? `<p>Load tests · ${esc(f.evidence.evidenceId)} · ${esc(f.evidence.basis)} · ${esc(f.evidence.series.length)} series. ${esc(f.extrapolations.length)} action components fall outside the checked range. Source identity has not been independently verified.</p>` : ""}
    ${notes(f.warnings)}</section>
    <section id="lateral">${tag("03", "Wind and equivalent inertia")}<h2>Which seats lift under horizontal loads?</h2>
    <p>Wind at ${l.settings.windSpeedMS} m/s · Static inertia at ${l.settings.accelerationG} g · Signed plant axes · Downward force at N31 in kN. Travel is the largest moving seat translation.</p>
    ${table(["OPE +", "Open · fixed", "Open · moving", "N31 fixed", "N31 moving", "Travel mm", "Iterations"], rows)}
    <aside>Fixed seats solved in ${state.length} of ${rows.length} cases. Coupled solutions passed replay in ${paired.length} of ${rows.length}. ${paired.length === rows.length ? "" : "Withheld cells have no verified coupled result."}</aside>
    <p>Each case starts independently. Moving seats include P-Δ, self-weight and horizontal load on the steel. These cases do not include the equipment springs or thermal history above. These inertia cases use static loads. Check steel conditioning and other possible friction equilibria before use.</p>
    ${notes([...new Set([...l.warnings.map((w) => "Fixed seats · " + w), ...paired.flatMap((p) => p.warnings.map((w) => "Moving seats · " + w))])])}</section>
    ${movingSection(moving, t, f)}
    ${spectrumSection(spectrum, t)}
    </main></html>`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [out, thermal, lateral, flexible, ...trials] = process.argv.slice(2);
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const extra = {};
  const paired = [];
  for (const path of trials) {
    const r = read(path);
    if (r.schema === "hx201-thermal-feedback/1" && !extra.moving) extra.moving = r;
    else if (r.format === "station-dynamic/1" && !extra.spectrum) extra.spectrum = r;
    else if (r.format === "hx201-lateral-feedback/1") paired.push(r);
    else throw Error("Duplicate or unsupported study file.");
  }
  writeFileSync(out, operatingReport(read(thermal), read(lateral), read(flexible), paired, extra));
}
