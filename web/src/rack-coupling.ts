import type { Issue } from "./types.ts";

interface Connection {
  pipeNode: number;
  rackNode: number;
  state: "anchor" | "seated" | "lifted";
  clearanceM: number;
  pipeMotion: number[];
  seatMotion: number[];
  onPipe: number[];
  onRack: number[];
}

interface RackCase {
  label: "SUS" | "OPE";
  iterations: number;
  connections: Connection[];
  maxForceResidualKn: number;
  maxMomentResidualKnm: number;
  maxTranslationResidualM: number;
  maxRotationResidualRad: number;
}

export interface RackReview {
  conditionId: string;
  networkFingerprint: string;
  studyFingerprint: string;
  rackNodes: number[];
  cases: RackCase[];
  warnings: string[];
}

export function showRackReview(root: HTMLElement, data: RackReview, row: (issue: Issue) => HTMLElement) {
  const value = (x: number) => Math.abs(x) < 5e-10 ? "0" : Math.abs(x) < 0.001 ? x.toExponential(2) : x.toFixed(3);
  const all = data.cases.flatMap(c => c.connections.map(p => ({label:c.label, p})));
  const lifted = all.filter(({p}) => p.state === "lifted").sort((a,b) => b.p.clearanceM - a.p.clearanceM);
  const largest = lifted[0];
  const summaryLine = document.createElement("div");
  summaryLine.className = "rack-summary";
  const focus = document.createElement("button");
  focus.className = "btn btn-xs";
  focus.type = "button";
  if (largest) {
    const {p, label} = largest;
    focus.textContent = `N${p.pipeNode} · ${label} · Lifted ${value(p.clearanceM*1000)} mm`;
    focus.title = "Select the support with the largest opening";
    summaryLine.append(focus, `Pipe Z ${value(p.pipeMotion[2]*1000)} mm · Seat Z ${value(p.seatMotion[2]*1000)} mm · Lift-off in ${lifted.length} of ${all.filter(a => a.p.state !== "anchor").length} rest checks`);
  } else {
    summaryLine.textContent = "No lift-off in SUS or OPE";
  }
  const scale = Math.max(1e-10, ...all.flatMap(({p}) => [Math.abs(p.pipeMotion[2]), Math.abs(p.seatMotion[2])]));
  const table = document.createElement("table");
  table.className = "data-table rack-coupling";
  const heading = table.createTHead().insertRow();
  for (const title of ["Pipe → rack", "Case", "Contact", "Z · ● Pipe  ■ Seat", "Pipe Z · mm", "Seat Z · mm", "Gap · mm", "Fz on rack · kN"]) {
    const th = document.createElement("th");
    th.textContent = title;
    th.scope = "col";
    if (title.startsWith("Z ·")) th.title = `Pipe (circle) and seat (square) on a common ±${value(scale*1000)} mm scale`;
    heading.append(th);
  }
  const tbody = table.createTBody();
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  const n = 6 * data.rackNodes.length;
  summary.textContent = `Equilibrium · ${n} × ${n} rack stiffness · ${data.studyFingerprint}`;
  details.append(summary);
  for (const c of data.cases) {
    const residual = document.createElement("div");
    residual.textContent = `${c.label} · ${c.iterations} contact set${c.iterations === 1 ? "" : "s"} · Max residuals ` +
      `${c.maxForceResidualKn.toExponential(2)} kN · ${c.maxMomentResidualKnm.toExponential(2)} kN·m · ` +
      `${c.maxTranslationResidualM.toExponential(2)} m · ${c.maxRotationResidualRad.toExponential(2)} rad`;
    details.append(residual);
    for (const p of c.connections) {
      const tr = tbody.insertRow();
      tr.dataset.contact = p.state;
      const select = document.createElement("button");
      select.className = "btn btn-xs";
      select.type = "button";
      select.textContent = `N${p.pipeNode} → ${p.rackNode}`;
      select.title = "Select pipe support";
      const issue = row({source: c.label, severity:"info", nodeId:p.pipeNode, message:
        `Force on pipe (kN) [${p.onPipe.slice(0,3).map(value).join(", ")}] · Moment (kN·m) [${p.onPipe.slice(3).map(value).join(", ")}]`});
      select.onclick = () => issue.click();
      if (p === largest?.p) focus.onclick = () => select.click();
      tr.insertCell().append(select);
      tr.insertCell().textContent = c.label;
      tr.insertCell().textContent = p.state;
      const plot = document.createElement("div");
      plot.className = "rack-travel";
      plot.setAttribute("aria-hidden","true");
      const position = (z: number) => 50 + 47*z/scale + "%";
      plot.style.setProperty("--pipe", position(p.pipeMotion[2]));
      plot.style.setProperty("--seat", position(p.seatMotion[2]));
      plot.title = `Pipe ● ${value(1000*p.pipeMotion[2])} mm · Seat ■ ${value(1000*p.seatMotion[2])} mm`;
      tr.insertCell().append(plot);
      for (const text of [value(p.pipeMotion[2]*1000), value(p.seatMotion[2]*1000),
        value(p.clearanceM*1000), value(p.onRack[2])]) tr.insertCell().textContent = text;
      details.append(issue);
    }
  }
  const scroll = document.createElement("div");
  scroll.style.overflowX = "auto";
  scroll.append(table);
  root.append(summaryLine, scroll, details);
  const host = root.closest("#structural-review");
  if (host && !host.hasAttribute("hidden")) host.scrollIntoView({block:"start"});
  for (const message of data.warnings) root.append(row({source:"Rack", severity:"warn",message}));
}
