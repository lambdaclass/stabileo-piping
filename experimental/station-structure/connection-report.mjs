// Tables use steel node numbers for bases, pipe node numbers for shoes.
const f = (v, d = 2) => (v == null ? "—" : v.toFixed(d));
const ids = (a) => a.join(", ") || "—";
const count = (a, field, state) => a.filter((v) => v[field].state === state).length;
const metric = (label, value) => `<div><b>${value}</b>${label}</div>`;

export function connectionsReport(r, table) {
  const { bases, shoes } = r.cases[0].capacity;
  const pairs = bases.results.flatMap((b) =>
    b.overlaps.filter((other) => other > b.node).map((other) => [b.node, other]),
  );
  const { plate, foundation } = bases.config;
  const blocks = [r, ...r.loadStudies].flatMap((s) =>
    s.cases.map((c) => ({
      name: c.id + (s.factors ? ` · pipe ×${s.factors.pipe} · steel ×${s.factors.steel}` : ""),
      ...c.capacity,
    })),
  );
  return `<style>
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;margin:12px 0}
  .stats div{font-size:12px;background:#f3f6f9;border-bottom:2px solid #99b5c4;padding:10px}
  .stats b {display:block;color:#163f50;font-size:22px}.statusbar{display:flex;height:14px;overflow:hidden;border-radius:3px}
  .stationKey{font-size:12px;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:5px 0 16px}
  .stationKey b{border-left:7px solid;padding-left:6px}.lateralPlot{display:grid;grid-template-columns:96px 1fr 74px;gap:8px;align-items:center;font-size:12px;margin:6px 0}
  </style>
  <section id="foundation"><h2>Fixed bases · operating case</h2>
  <div class="stats">${metric("Assumed fixed bases", bases.results.length)}${metric("Net uplift", bases.summary.upliftNodes.length)}${metric("Need anchors for moment", bases.summary.requiresAnchors.length)}${metric("Footing conflicts", pairs.length)}</div>
  <p>Vertical compression alone may leave part of a plate unloaded. When the resultant falls beyond the edge, the assumed fixity depends on anchor resistance.</p>
  ${r.cases
    .map((c) => {
      const b = c.capacity.bases;
      const parts = [
        ["Full contact", count(b.results, "contact", "full"), "#187980"],
        ["Partial", count(b.results, "contact", "partial"), "#c78928"],
        ["Outside plate", count(b.results, "contact", "outside"), "#b54c36"],
        ["No compression", count(b.results, "contact", "no compression"), "#6b5895"],
      ];
      return `<strong>${c.id}</strong><div class="statusbar">${parts.map(([, n, color]) => `<span style="width:${(100 * n) / b.results.length}%;background:${color}"></span>`).join("")}</div><div class="stationKey">${parts.map(([name, n, color]) => `<b style="border-color:${color}">${n} ${name}</b>`).join("")}</div>`;
    })
    .join("")}
  <div class="warn">Assumed ${plate.xM * 1000} mm square plates and ${foundation.xM} m square footings. Overlapping steel base pairs are ${pairs.map((p) => p.join(" / ")).join(", ")}. Withhold their individual soil results until the foundation layout is resolved.</div>
  </section>
  <section id="shoes"><h2>Sliding shoes · load transfer to beam flanges</h2>
  <p>The shoe slides on a ${shoes.config.plate.sideM * 1000} mm square plate. Only the plate is welded to the flange. The ${shoes.config.weld.legM * 1000} mm fillet and friction coefficient ${shoes.config.friction} are illustrative. The guide at N12 needs a separate stop detail.</p>
  ${table(
    ["Case", "Open", "Partial bearing", "At friction limit", "Peak weld demand"],
    r.cases.map((c) => {
      const s = c.capacity.shoes,
        m = s.results.find((v) => v.node === s.peakWeldNode);
      return [
        c.id,
        ids(s.results.filter((v) => v.contact.state === "open").map((v) => "N" + v.node)),
        count(s.results, "contact", "partial"),
        count(s.results, "slip", "at-limit"),
        m ? `N${m.node} · ${f(m.plateWeld.peakThroatMPa)} MPa` : "—",
      ];
    }),
  )}
  <p>Weld values describe throat stress demand. Actual shoe bearing, weld resistance, plate and flange strength remain open. The base tables omit soil pressure on overlapping footings.</p></section>
  ${blocks
    .map(
      ({
        name,
        bases: b,
        shoes: s,
        rhs,
      }) => `<details><summary>${name} · base, shoe and hollow section records</summary>
  <h2>Steel bases · ${b.config.loadBasis}</h2>
  <p>Ground on steel, compression positive. The effective soil pressure assumes all necessary anchors work. Torsional resistance, sliding restraint and ground capacity need verification.</p>
  ${table(
    ["Base", "Fz kN", "Plate", "Shear kN", "Soil kPa", "Review"],
    b.results.map((v) => [
      v.node,
      f(v.reaction[2]),
      v.contact.state,
      f(v.shearKn),
      v.overlaps.length ? "—" : f(v.soil.effectiveKPa),
      v.holds.map((h) => h.id).join(" · "),
    ]),
  )}
  <h2>Pipe shoes · moments at beam top</h2>
  ${table(
    ["Seat", "Beam", "Contact", "Slip", "Mx kN·m", "My kN·m", "Weld MPa"],
    s.results.map((v) => [
      "N" + v.node,
      "M" + v.member,
      v.contact.state,
      v.slip.state,
      f(v.atBeamTop[3], 3),
      f(v.atBeamTop[4], 3),
      f(v.plateWeld?.peakThroatMPa),
    ]),
  )}
  <h2>Square hollow sections · separate screening method</h2>
  <p>${rhs.highest.holds.join(". ")}.</p>
  ${table(
    ["Member", "Length m", "KL/r", "Ratio", "Check", "End"],
    rhs.results.map((v) => [
      "M" + v.member,
      f(v.lengthM),
      f(v.slenderness, 0),
      f(v.ratio, 4),
      v.check,
      v.segment + " " + v.end,
    ]),
  )}
  </details>`,
    )
    .join("")}`;
}

export function lateralReport(r, table) {
  const cfg = r.option.lateral,
    trials = r.lateral;
  const scale = Math.ceil(Math.max(...trials.map((c) => c.peak.mm)));
  const wn = trials.filter((c) => c.action === "Wind");
  return `<section id="lateral"><h2>Horizontal loads on steel · peak P-Δ movement</h2>
  <p>Each trial keeps the same OPE pipe loads and steel weight. Wind uses ${cfg.steelWindKPa} kPa on the steel silhouette. Inertia uses ${cfg.accelerationG} g on steel mass. Inputs are illustrative.</p>
  ${trials.map((c) => `<div class="lateralPlot"><b>${c.action} ${c.direction}</b><div class="track"><div class="bar c${c.action === "Wind" ? 0 : 1}" style="width:${(100 * c.peak.mm) / scale}%"></div></div><b>${f(c.peak.mm)} mm</b></div>`).join("")}
  ${table(
    ["Wind", "Steel load kN", "Peak frame", "Need anchors", "Net uplift kN"],
    wn.map((c) => [
      c.direction,
      f(Math.hypot(...c.steelForceKn)),
      c.peak.component,
      c.capacity.bases.summary.requiresAnchors.length,
      c.capacity.bases.results
        .filter((b) => b.upliftKn > 1e-6)
        .map((b) => "Base " + b.node + " · " + f(b.upliftKn, 3))
        .join(", ") || "—",
    ]),
  )}
  <p>Loads act separately in the indicated plant direction. These trials omit lateral pipe increments, equipment loads, shielding, gust dynamics and a site-specific design spectrum.</p></section>
  <section id="actions"><h2>Pipe increments withheld from steel</h2>
  <p>The separate pipe model uses ${cfg.windSpeedMS} m/s wind in exposure C or ${cfg.accelerationG} g horizontal acceleration. Its linear supports can pull on the pipe. The open operating seats need a new contact solution before transfer.</p>
  ${table(
    ["Trial", "Open seats with load", "Rests in tension", "Peak steel tube ratio", "Peak I/H or brace ratio"],
    trials.map((c) => [
      c.action + " " + c.direction,
      ids(c.openLoaded.map((n) => "N" + n)),
      ids(c.tension.map((n) => "N" + n)),
      f(c.capacity.rhs.highest.ratio, 3),
      f(c.capacity.highest.peak.ratio, 3),
    ]),
  )}
  <p>The ratio columns use steel-only lateral loading. Tension flags compare the frozen operating reaction plus the pipe increment at each unilateral support. No wind or seismic approval is issued.</p></section>
  <details><summary>Directional loads · equilibrium and anchors</summary>${table(
    ["Trial", "Base IDs needing anchors", "Peak mesh Δ mm", "Peak frame residual"],
    trials.map((c) => [
      c.action + " " + c.direction,
      ids(c.capacity.bases.summary.requiresAnchors),
      c.checks.refinedMeshMm.toExponential(2),
      c.equilibrium.maxComponentResidual.toExponential(2),
    ]),
  )}
  </details>`;
}

export function platformReport(r, table) {
  const support = r.bracedAlternative;
  const pairs = r.platform.map((c, i) => [c, support.platform[i]]);
  const bracket = (c) => c.capacity.rhs.results.find((m) => m.member === 60);
  const ratio = (c) => bracket(c).ratio;
  const elastic = (c) => f(bracket(c).firstYield.stressMPa, 1) + (bracket(c).firstYield.ratio > 1 ? " *" : "");
  const max = Math.max(1, ...pairs.flat().map(ratio)) * 1.05;
  return `<section id="platform"><h2>Platform · M60 bracket demand / resistance</h2>
  <p>One-way deck, 9 × 1.1 m. Each trial adds ${r.option.platform.deckKPa} kPa of deck weight and the indicated live load to OPE. Seven diagonal struts connect five bracket tips to existing column bases.</p>
  ${pairs
    .map(
      ([a, b]) => `<b>${a.liveKPa} kPa live load · ${f(a.addedKn)} kN added</b>
  ${[a, b].map((c, i) => `<div class="lateralPlot"><span>${i ? "Braced" : "Original"}</span><div class="track" style="position:relative"><div class="bar" style="background:${ratio(c) > 1 ? "#b74a36" : i ? "#087e83" : "#5273a6"};width:${(100 * ratio(c)) / max}%"></div><span style="position:absolute;left:${100 / max}%;height:19px;top:-3px;border-left:2px solid #172e43"></span></div><b>${f(ratio(c), 3)}</b></div>`).join("")}`,
    )
    .join("")}
  <p>The vertical mark is 1.0. Red indicates a ratio over unity. Check the original result before using the alternative.</p>
  ${table(
    ["Live kPa", "Original peak mm", "Braced peak mm", "Uplift before", "Uplift after"],
    pairs.map(([a, b]) => [a.liveKPa, f(a.peak.mm), f(b.peak.mm), ids(a.upliftBases), ids(b.upliftBases)]),
  )}
  ${table(
    ["Live kPa", "M60 original MPa", "M60 braced MPa", "Bases needing anchors · braced"],
    pairs.map(([a, b]) => [a.liveKPa, elastic(a), elastic(b), b.capacity.bases.summary.requiresAnchors.length]),
  )}
  <p><b>* Above assumed yield of ${r.option.strength.yieldMPa} MPa.</b> The separate elastic estimate combines peak normal and shear stresses at one point. Beyond yield, treat the displacement as an extrapolation.</p>
  <div class="warn">Peak displacement covers the full station. The peak can move to another frame. This comparison includes strut weight and assumes concentric pin joints. Connections, clearance for personnel, anchorage and actual deck loads need verification. Lateral trials below use the original seat frame.</div></section>
  <details><summary>New struts · signed axial force at governing end</summary>
  ${table(
    ["Live kPa", "Strut", "Force kN", "Ratio", "Review"],
    support.platform.flatMap((c) =>
      c.capacity.results
        .filter((m) => m.member >= 131)
        .map((m) => [c.liveKPa, "M" + m.member, f(m.peak.n, 3), f(m.peak.ratio, 4), m.holds.join(" · ")]),
    ),
  )}
  <p>Braced frame SHA-256<br><code>${support.frameSha256}</code></p></details>`;
}
