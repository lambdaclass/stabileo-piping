// Append to the same standalone review as the structural response.
export function seatReport(r, table, f) {
  const rows = [{ factors: { pipe: 1, steel: 1 }, cases: r.cases }, ...r.loadStudies].flatMap(({ factors, cases }) =>
    cases.map((c) => ({ ...c, ...factors })),
  );
  const header = r.notApplied.ambiguous.loads[0];
  const { yieldMPa, columnK, otherK } = r.option.strength;
  const { checked, omitted } = rows[0].capacity;
  const next = r.seats.filter((s) => r.option.newSeats[s.node]);
  const open = next.filter((s) => r.cases.every((c) => s.loads[c.id].every((v) => Math.abs(v) < 1e-9)));
  return `<section><h2>Five proposed seats and one header anchor</h2>
<p>The proposed frames and bridge sit below these rests. ${open.map((s) => "N" + s.node + " carries no load in either case.").join(" ")} At all ${r.seats.length} seat centres the model leaves ${(1000 * Math.min(...r.seats.map((s) => s.insulatedGapM))).toFixed(2)} mm or more between insulation and steel. The actual shoe and connection still need review. Handwheel geometry is missing.</p>
${table(
  ["Pipe node", "Beam", "SUS Fz (kN)", "OPE Fz (kN)"],
  next.map((s) => ["N" + s.node, "M" + s.member, f(s.loads.SUS[2]), f(s.loads.OPE[2])]),
)}
<h2>External header · N${header.node}</h2>
<p>Give these pipe-on-anchor actions to the header designer. Moments act at the pipe node in plant axes. The steel model excludes this anchor and the six equipment connections.</p>
${table(
  ["Case", "Fx kN", "Fy kN", "Fz kN", "Mx kN·m", "My kN·m", "Mz kN·m"],
  r.cases.map((c) => [c.id, ...header.loads[c.id].map(f)]),
)}
</section>
<section><h2>Member screening · assumed yield strength ${yieldMPa} MPa</h2>
<p>Stabileo checks ${checked} I/H members and axial braces at their meshed ends. ${omitted} square hollow frame members have a separate interaction check including shear and torsion. The ratio and normal stress measure different effects. Each case includes the indicated steel and pipe multipliers.</p>
${table(
  ["Case", "Pipe ×", "Steel ×", "I/H and braces", "Square tubes", "Peak normal stress", "P-Δ mm", "Elastic factor"],
  rows.map((c) => {
    const { highest: h, grossPeak: g } = c.capacity;
    return [
      c.id,
      c.pipe,
      c.steel,
      "M" + h.member + " · " + f(h.peak.ratio),
      "M" + c.capacity.rhs.highest.member + " · " + f(c.capacity.rhs.highest.ratio),
      "M" + g.member + " · " + g.gross.stressMPa.toFixed(2) + " MPa",
      f(c.peak.mm),
      c.buckling.factor.toFixed(2),
    ];
  }),
)}
<div class="warn"><b>Partial checks only.</b> The peak normal stress includes axial force and biaxial bending on all ${r.model.sourceMembers} gross sections. The engine ratio covers only evaluated limit states. I/H torsion, connection rupture, foundations and project load combinations remain open. Any ratio above 1 needs review. The factors are illustrative.</div>
<p>Assumed K is ${columnK} for verticals and ${otherK} otherwise in the I/H and brace checks. Square tubes use K = ${Math.max(columnK,otherK)}, full post heights and 93% nominal wall. Separate platform trials are listed above. Numerical cuts and seats supply no extra bracing. Engine bending checks assume rolled I sections and top-flange loading. No check verifies shoe restraint or the actual load height for lateral buckling.</p>
</section>
${rows
  .map(
    (
      c,
    ) => `<details><summary>${c.id} · pipe ×${c.pipe} · steel ×${c.steel} · ${c.capacity.over.length} above unity · ${c.capacity.ends} engine end checks</summary>
<p>Refined mesh peak M${c.capacity.refined.member} · ${c.capacity.refined.ratio.toFixed(5)}. The stress and engine peaks may occur at different ends. All scope limits apply even with a blank row note.</p>
${table(
  ["Member", "Peak MPa", "Ratio", "Governing check", "Segment end", "Additional review"],
  c.capacity.results.map((m) => [
    "M" + m.member,
    m.gross.stressMPa.toFixed(2),
    m.peak?.ratio.toFixed(5) ?? "—",
    m.peak?.check ?? "—",
    m.peak ? m.peak.segment + " " + m.peak.end : "—",
    m.holds.join(" · "),
  ]),
)}
</details>`,
  )
  .join("")}
<p>Proposed frame SHA-256<br><code>${r.option.frameSha256}</code></p>`;
}
