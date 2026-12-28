import { feedbackMap } from "./feedback-map.mjs";
// Standalone report for one two-way pipe and steel result. Input in kN, kN·m and m.
const OPEN_M = 1e-9;
const COMPONENTS = ["Fx", "Fy", "Fz", "Mx", "My", "Mz"];
const esc = (v) =>
  String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fixed = (v, d = 2) => {
  const s = Math.abs(v).toFixed(d);
  return (v < 0 && Number(s) !== 0 ? "−" : "") + s;
};
const signed = (v, d = 2) => (v > 0 && Number(v.toFixed(d)) !== 0 ? "+" : "") + fixed(v, d);
const tiny = (v) => {
  if (!Number.isFinite(v)) return "—";
  if (v === 0) return "0";
  const a = Math.abs(v);
  return (a >= 0.001 && a < 10000 ? String(Number(v.toPrecision(3))) : v.toExponential(2)).replace(/-/g, "−");
};
const gap = (m) => (m <= OPEN_M ? "0" : m * 1000 < 0.001 ? "&lt;0.001" : fixed(m * 1000, 3));
const px = (v) => Number(v.toFixed(1));

function check(r) {
  if (r?.caseId !== "OPE") throw new Error("The feedback report covers the OPE case only");
  if (r.status !== "hold" || r.verdict !== null)
    throw new Error("The feedback report needs a held result without a verdict");
  if (!r.seats?.length) throw new Error("The feedback report needs at least one seat");
  const need = (values, count, name) => {
    if (!Array.isArray(values) || values.length !== count || !values.every(Number.isFinite))
      throw new Error("The feedback report needs finite values for " + name);
  };
  for (const s of r.seats) {
    const at = "seat N" + s.node;
    need([s.node, s.member, s.initialOpeningM, s.openingM], 4, at);
    need(s.positionM, 3, at + " position");
    need(s.motionM, 3, at + " motion");
    need(s.initialKn, 6, at + " initial load");
    need(s.finalKn, 6, at + " final load");
  }
  need([r.replay?.forceResidualKn, r.replay?.motionResidualM], 2, "the replay");
  need([r.equilibrium?.forceResidualKn, r.equilibrium?.momentResidualKnm], 2, "equilibrium");
}

const read = (s) => {
  const before = -s.initialKn[2];
  const after = -s.finalKn[2];
  const wasOpen = s.initialOpeningM > OPEN_M;
  const isOpen = s.openingM > OPEN_M;
  return {
    ...s,
    before,
    after,
    delta: after - before,
    wasOpen,
    isOpen,
    contactLabel: wasOpen ? (isOpen ? "Open in both" : "Closes") : isOpen ? "Lifts off" : "Closed",
    travel: Math.hypot(...s.motionM),
  };
};
const tone = (d) => (Number(d.toFixed(2)) === 0 ? "same" : d > 0 ? "more" : "less");

function step(span) {
  const raw = span / 5;
  const base = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].find((m) => m * base >= raw * (1 - 1e-9)) * base;
}

function reactionChart(seats) {
  const W = 1040, L = 46, top = 12, plot = 232, base = top + plot;
  const values = seats.flatMap((s) => [s.before, s.after]);
  let lo = Math.min(0, ...values), hi = Math.max(0, ...values);
  if (hi - lo < 1e-9) hi = 1;
  const by = step(hi - lo);
  lo = Math.floor(lo / by + 1e-9) * by;
  hi = Math.ceil(hi / by - 1e-9) * by;
  const y = (v) => px(base - ((v - lo) / (hi - lo)) * plot);
  const digits = Math.max(0, -Math.floor(Math.log10(by) + 1e-9));
  const grid = Array.from({ length: Math.round((hi - lo) / by) + 1 }, (_, i) => lo + i * by)
    .map((v) => `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="${Math.abs(v) < by / 2 ? "axis" : "grid"}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${fixed(v, digits)}</text>`)
    .join("");
  const w = (W - L) / seats.length;
  const columns = seats
    .map((s, i) => {
      const x = px(L + w * (i + 0.5));
      const t = tone(s.delta);
      return `<g class="seat"><title>N${s.node} on M${s.member}: ${fixed(s.before)} to ${fixed(s.after)} kN down, change ${signed(s.delta)} kN. ${s.contactLabel}.</title>
<rect x="${px(x - w / 2)}" y="${top}" width="${px(w)}" height="${plot + 58}" class="hit"/>
<line x1="${x}" x2="${x}" y1="${y(s.before)}" y2="${y(s.after)}" class="link ${t}"/>
<circle cx="${x}" cy="${y(s.before)}" r="5" class="before"/><circle cx="${x}" cy="${y(s.after)}" r="5" class="after ${t}"/>
<text x="${x}" y="${base + 20}" text-anchor="middle" class="name">N${s.node}</text><text x="${x}" y="${base + 36}" text-anchor="middle">${signed(s.delta)}</text>${s.isOpen || s.wasOpen ? `<text x="${x}" y="${base + 52}" text-anchor="middle" class="flag">${s.isOpen ? (s.wasOpen ? "open" : "lifts") : "closes"}</text>` : ""}</g>`;
    })
    .join("");
  return `<svg id="reactions" viewBox="0 0 ${W} ${base + 60}" role="img" aria-label="Downward reaction at each seat with fixed and moving steel, in kN">${grid}${columns}</svg>`;
}

function planChart(seats) {
  const W = 560, H = 270, pad = 34;
  const [xs, ys] = [0, 1].map((i) => seats.map((s) => s.positionM[i]));
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.min((W - 2 * pad) / Math.max(x1 - x0, 1e-6), (H - 2 * pad) / Math.max(y1 - y0, 1e-6), 1e5);
  const most = Math.max(...seats.map((s) => Math.abs(s.delta)), 1e-12);
  const points = seats
    .map((s) => ({
      s,
      x: W / 2 + (s.positionM[0] - (x0 + x1) / 2) * k,
      y: H / 2 - (s.positionM[1] - (y0 + y1) / 2) * k,
      r: tone(s.delta) === "same" ? 3 : 3 + 15 * Math.sqrt(Math.abs(s.delta) / most),
    }))
    .sort((a, b) => b.r - a.r);
  // Greedy labels, largest change first. The table names every seat.
  const boxes = points.map((p) => [p.x - p.r, p.y - p.r, p.x + p.r, p.y + p.r]);
  const labels = points.map((p, i) => {
    const text = "N" + p.s.node, w = text.length * 7;
    const places = [[p.x, p.y + p.r + 12], [p.x, p.y - p.r - 4], [p.x + p.r + 4 + w / 2, p.y + 4], [p.x - p.r - 4 - w / 2, p.y + 4]];
    for (const [x, y] of places) {
      const b = [x - w / 2, y - 10, x + w / 2, y + 2];
      if (b[0] < 0 || b[1] < 0 || b[2] > W || b[3] > H) continue;
      if (boxes.some((o, j) => j !== i && b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) continue;
      boxes.push(b);
      return `<text x="${px(x)}" y="${px(y)}" text-anchor="middle" class="name">${text}</text>`;
    }
    return "";
  });
  const marks = points.map(({ s, x, y, r }) =>
    `<circle cx="${px(x)}" cy="${px(y)}" r="${px(r)}" class="bubble ${tone(s.delta)}"><title>N${s.node} at X ${fixed(s.positionM[0])}, Y ${fixed(s.positionM[1])}, Z ${fixed(s.positionM[2])} m: ${signed(s.delta)} kN. ${s.contactLabel}.</title></circle>`);
  return `<svg id="plan" viewBox="0 0 ${W} ${H}" role="img" aria-label="Plan of the seats sized by change in downward reaction">${marks.join("")}${labels.join("")}<path d="M12 ${H - 12}h26m-5 -4l5 4l-5 4M12 ${H - 12}v-26m-4 5l4 -5l4 5" class="compass"/><text x="43" y="${H - 8}">X</text><text x="8" y="${H - 43}">Y</text></svg>`;
}

function historyChart(rows, name, unit) {
  const W = 340, H = 142, L = 50, R = 12, top = 10, base = 116;
  const shown = rows.filter((p) => Number.isFinite(p.v) && p.v > 0);
  const head = `<h3>${name} <span>${unit}, log scale</span></h3>`;
  if (!shown.length) return `<div>${head}<p>No positive values to plot.</p></div>`;
  const logs = shown.map((p) => Math.log10(p.v));
  const lo = Math.floor(Math.min(...logs)), hi = Math.max(lo + 1, Math.ceil(Math.max(...logs)));
  const y = (v) => px(base - ((Math.log10(v) - lo) / (hi - lo)) * (base - top));
  const x = (i) => px(rows.length > 1 ? L + 8 + (i / (rows.length - 1)) * (W - L - R - 8) : (L + W) / 2);
  const every = Math.ceil((hi - lo) / 4);
  let grid = "";
  for (let e = lo; e <= hi; e += every)
    grid += `<line x1="${L}" x2="${W}" y1="${y(10 ** e)}" y2="${y(10 ** e)}" class="grid"/><text x="${L - 8}" y="${y(10 ** e) + 4}" text-anchor="end">10<tspan dy="-4" font-size="8.5">${String(e).replace("-", "−")}</tspan></text>`;
  const skip = Math.ceil(rows.length / 10);
  const ticks = rows.map((p, i) => (i % skip ? "" : `<text x="${x(i)}" y="${base + 18}" text-anchor="middle">${esc(p.n)}</text>`)).join("");
  // A zero or missing value breaks the line rather than joining its neighbours.
  let pen = "M";
  const path = rows.map((p, i) => {
    if (!shown.includes(p)) return (pen = "M"), "";
    const d = pen + x(i) + " " + y(p.v);
    pen = "L";
    return d;
  }).join("");
  const dots = rows.map((p, i) => shown.includes(p) ? `<circle cx="${x(i)}" cy="${y(p.v)}" r="4" class="point"><title>Iteration ${esc(p.n)}: ${tiny(p.v)} ${unit}</title></circle>` : "").join("");
  return `<div>${head}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${name} by iteration">${grid}<path d="${path}" class="trace"/>${dots}${ticks}</svg></div>`;
}

const table = (head, rows, id) =>
  `<div class="scroll"><table id="${id}"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const stat = (label, value, note) => `<div><span>${label}</span><b>${value}</b><small>${note}</small></div>`;

const STYLE = `
:root{color-scheme:light;--ink:#17242d;--soft:#5a6872;--line:#dde3e7;--more:#257de0;--less:#f47230;--same:#7b8790;--hold:#8a5200}
*{box-sizing:border-box}body{margin:0;background:#fff;color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1088px;margin:auto;padding:22px 24px 40px}
header{display:flex;justify-content:space-between;align-items:flex-start;gap:24px}
h1{font-size:25px;line-height:1.2;margin:0 0 4px;letter-spacing:-.01em;text-wrap:balance}h2{font-size:17px;margin:0 0 4px}h3{font-size:13px;margin:0 0 6px}h3 span{font-weight:400;color:var(--soft)}
p{margin:0 0 10px;color:var(--soft);max-width:112ch}section{margin-top:26px;break-inside:avoid}
.hold{flex:none;background:#fff4df;border:1px solid #e5bd78;border-radius:6px;color:var(--hold);padding:7px 12px;font-size:13px}.hold b{display:block;font-size:15px}
.stats{display:grid;grid-template-columns:repeat(4,1fr);margin:16px 0 0;border-block:1px solid var(--line)}
.stats div{padding:11px 16px}.stats div+div{border-left:1px solid var(--line)}.stats span,.stats small{display:block;color:var(--soft);font-size:12.5px}.stats b{font-size:23px;line-height:1.3;font-weight:650}
.key{display:flex;flex-wrap:wrap;gap:4px 20px;font-size:12.5px;color:var(--soft);margin:0 0 6px}.key i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px}
svg{display:block;width:100%;height:auto}svg:not(.motion) text{font-size:11.5px;fill:var(--soft);font-variant-numeric:tabular-nums}svg .name{fill:var(--ink);font-weight:600}svg .flag{fill:var(--ink);font-style:italic}
.grid{stroke:#e9edf0}.axis{stroke:#8d989f}.hit{fill:transparent}.seat:hover .hit{fill:#f1f5f8}.link{stroke-width:3}.before{fill:#fff;stroke:#7b8790;stroke-width:2}.after{stroke:#fff;stroke-width:1.5}
.more{fill:var(--more);stroke:var(--more)}.less{fill:var(--less);stroke:var(--less)}.same{fill:var(--same);stroke:var(--same)}circle.after{stroke:#fff}.bubble{fill-opacity:.8;stroke:#fff;stroke-width:1.5}.compass{fill:none;stroke:#7b8790}
.trace{fill:none;stroke:#3d5a6c;stroke-width:2}.point{fill:#3d5a6c;stroke:#fff;stroke-width:1.5}
.two{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:32px}.three{display:grid;grid-template-columns:1fr 1fr 1.05fr;gap:28px;align-items:start}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:12.5px;font-variant-numeric:tabular-nums}th{font-weight:600;color:var(--soft);vertical-align:bottom}th,td{text-align:right;padding:5px 8px;border-bottom:1px solid var(--line)}td{white-space:nowrap}th:first-child,td:first-child{text-align:left;padding-left:0;font-weight:600}
.contact{margin-top:14px;padding:0;list-style:none}.contact li{padding:3px 0}.warnings{margin:6px 0 0;padding-left:20px;overflow-wrap:anywhere}.warnings li{margin:4px 0}
details{margin-top:14px}summary{cursor:pointer;font-weight:600}
@media(max-width:760px){main{padding:16px}header{flex-direction:column}.stats{grid-template-columns:1fr 1fr}.stats div:nth-child(3){border-left:0}.two,.three{grid-template-columns:minmax(0,1fr)}#reactions{min-width:900px}}
@media print{*{print-color-adjust:exact;-webkit-print-color-adjust:exact}main{padding:0}}`;

export function feedbackView(r) {
  check(r);
  const seats = r.seats.map(read).sort((a, b) => b.delta - a.delta);
  const worst = [...seats].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 5);
  const up = tone(seats[0].delta) === "more" ? seats[0] : null;
  const down = tone(seats.at(-1).delta) === "less" ? seats.at(-1) : null;
  const lifts = seats.filter((s) => s.isOpen && !s.wasOpen);
  const closes = seats.filter((s) => s.wasOpen && !s.isOpen);
  const both = seats.filter((s) => s.wasOpen && s.isOpen);
  const sum = (key) => seats.reduce((t, s) => t + s[key], 0);
  const history = r.history ?? [];
  const last = history.at(-1);
  const change = (label, s) =>
    stat(label, s ? signed(s.delta) + " kN" : "None", s ? `N${s.node}, from ${fixed(s.before)} to ${fixed(s.after)} kN` : "at two decimals");
  const contact = [["Lifts off", lifts], ["Closes", closes], ["Open in both", both]];
  const byNode = [...seats].sort((a, b) => a.node - b.node);
  const mm = (v) => fixed(v * 1000, 3);

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Pipe and steel feedback · ${esc(r.layout)}</title><style>${STYLE}</style></head><body><main>
<header><div><h1>How moving steel changes the pipe seat loads</h1><p>${esc(r.layout)} · OPE case · ${seats.length} seats · fixed seats compared with seats that move with the steel</p></div>
<div class="hold" role="note"><b>On hold</b>No verdict or capacity sign-off</div></header>
<div class="stats">${change("Largest increase", up)}${change("Largest decrease", down)}${stat("Contact changes", lifts.length + closes.length, `${lifts.length} lift off, ${closes.length} close`)}${stat("Total downward load", fixed(sum("after")) + " kN", `${signed(sum("delta"))} kN from fixed seats`)}</div>

<section><h2>Downward reaction at each seat</h2>
<div class="key"><span><i style="border:2px solid var(--same)"></i>Initial, fixed seats</span><span><i style="background:var(--more)"></i>Final, load increases</span><span><i style="background:var(--less)"></i>Final, load decreases</span><span>kN, linear scale. The number under each seat is the change.</span></div>
<div class="scroll">${reactionChart(seats)}</div></section>

<section class="two"><div><h2>Where the load moves</h2><p>Plan view. Circle area grows with the change in downward reaction. Blue gains load and orange loses it.</p>${planChart(seats)}</div>
<div><h2>Largest redistribution</h2>${table(
    ["Seat", "Initial kN", "Final kN", "Change kN", "Change %"],
    worst.map((s) => ["N" + s.node, fixed(s.before), fixed(s.after), signed(s.delta), Math.abs(s.before) < 0.005 ? "—" : signed((100 * s.delta) / Math.abs(s.before), 1)]),
    "worst",
  )}
<ul class="contact" id="contact">${contact.map(([label, list]) => `<li><b>${label}:</b> ${list.length ? list.map((s) => `N${s.node} (${gap(s.initialOpeningM)} → ${gap(s.openingM)} mm)`).join(", ") : "none"}</li>`).join("")}</ul></div></section>

${r.outsideSteel ? `<section id="outside"><h2>Where the remaining load goes</h2>
<p>These seven connections stay at their original positions. Changes are final minus initial, in plant axes. These are support actions, not a nozzle capacity check. Negative ΔFz means more downward load on the header or equipment.</p>
${table(["Node","Connection","ΔFx kN","ΔFy kN","ΔFz kN","ΔMx kN·m","ΔMy kN·m","ΔMz kN·m"],r.outsideSteel.map(s=>["N"+esc(s.node),esc(s.tag),...s.finalKn.map((v,i)=>signed(v-s.initialKn[i],3))]),"external")}
</section>
<section id="motion"><h2>Motion at pipe height</h2>
<p>Translations include the 240 mm arm above each beam. These movements feed back into the same operating case.</p>
${feedbackMap(r.seats)}
</section>` : ""}
${byNode.every(s=>s.contact?.frictionKn) ? `<section id="bearing"><h2>Friction and guide contact</h2>
<p>The base carries compression and horizontal friction. The N12 guide also has side stops. Only the base friction is compared with 0.30 times the normal force.</p>
${table(["Seat", "Normal kN", "Base Fx kN", "Base Fy kN", "Base shear kN", "Friction limit kN", "Guide Fy kN"],byNode.map(s=>{
  const c=s.contact;
  return ["N"+s.node,fixed(c.normalKn,3),...c.frictionKn.map(v=>fixed(v,3)),fixed(Math.hypot(...c.frictionKn),3),fixed(0.3*c.normalKn,3),s.node===12?fixed(c.guideYKn,3):"—"];
}),"friction")}
</section>`:""}
<section id="convergence"><h2>Convergence and balance</h2>${r.outsideSteel ? `<p>The replay applies the full steel motion in a fresh pipe solve, then recalculates the steel. Limits are 10⁻⁶ kN, 10⁻⁶ kN·m and 10⁻⁹ m. Equilibrium compares the totals at all 27 pipe supports with the fixed-seat case.</p>` : ""}<p>${last ? `Values after iteration ${esc(last.iteration)}: motion residual ${tiny(last.motionResidualM * 1000)} mm, force change ${tiny(last.forceChangeKn)} kN.` : "No iteration history was supplied."} Zero or missing values are left off the log plots.</p>
<div class="three">${historyChart(history.map((h) => ({ n: h.iteration, v: h.motionResidualM == null ? NaN : h.motionResidualM * 1000 })), "Motion residual", "mm")}${historyChart(history.map((h) => ({ n: h.iteration, v: h.forceChangeKn ?? NaN })), "Force change", "kN")}
${table(["Final check", "Residual"], [
    ["Replay force", tiny(r.replay.forceResidualKn) + " kN"],
    ...(r.replay.momentResidualKnm == null ? [] : [["Replay moment", tiny(r.replay.momentResidualKnm)+" kN·m"]]),
    ["Replay motion", tiny(r.replay.motionResidualM * 1000) + " mm"],
    ["Equilibrium force", tiny(r.equilibrium.forceResidualKn) + " kN"],
    ["Equilibrium moment", tiny(r.equilibrium.momentResidualKnm) + " kN·m"],
  ], "balance")}</div></section>

<section><h2>Warnings and scope</h2>${r.warnings?.length ? `<ul class="warnings">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : "<p>The solver returned no warnings. The result is still on hold.</p>"}
<p style="margin-top:10px">This report covers the operating case (OPE) with steel self-weight, nonlinear static contact at the seats and P-Delta steel analysis. The separate structural screens in the JSON are partial. No member, connection or foundation is approved.</p></section>

<section style="break-inside:auto"><h2>All seats</h2><p>Loads are pipe on steel in global axes, so a negative Fz pushes down. A seat is open when its gap exceeds 10⁻⁹&nbsp;m. Motion is the final steel seat motion.</p>
${table(
    ["Seat", "Beam", "Initial Fz kN", "Final Fz kN", "Downward change kN", "Initial gap mm", "Final gap mm", "Contact", "Motion X mm", "Motion Y mm", "Motion Z mm", "Total mm"],
    byNode.map((s) => ["N" + s.node, "M" + s.member, fixed(s.initialKn[2]), fixed(s.finalKn[2]), signed(s.delta), gap(s.initialOpeningM), gap(s.openingM), s.contactLabel, ...s.motionM.map(mm), mm(s.travel)]),
    "seats",
  )}
<details><summary>Positions and all six load components</summary>
${table(
    ["Seat", "X, Y, Z m", "State", ...COMPONENTS.map((c, i) => c + (i < 3 ? " kN" : " kN·m"))],
    byNode.flatMap((s) => [["Initial", s.initialKn], ["Final", s.finalKn]].map(([label, load]) => ["N" + s.node, s.positionM.map((v) => fixed(v, 3)).join(", "), label, ...load.map((v) => fixed(v, 3))])),
    "components",
  )}</details></section>
</main></body></html>`;
}
