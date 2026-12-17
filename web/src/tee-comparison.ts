import type { Issue } from "./types.ts";

type Factors = { inPlane: number; outPlane: number };
type Contact = {
  nodeId: number; gapId: number;
  flexibleSusClosed: boolean; flexibleOpeClosed: boolean;
  rigidSusClosed: boolean; rigidOpeClosed: boolean;
};
type Range = { seMpa: number; bendingMpa: number; nominalZM3: number; deltaMxyzKnm: number[] };
type Leg = {
  nodeId: number; edgeId: number; side: "run" | "branch";
  runOdM: number; runWallM: number; h: number;
  b31j: Factors; appendixD: Factors;
  edgeSeMpa: number; edgeSupportState: "operating" | "installed" | null;
  historicalRun: Range | null; flexibleRun: Range | null;
};

export interface TeeComparison {
  networkFingerprint: string;
  conditionId: string;
  referenceBasis: string;
  historicalBasis: string;
  legs: Leg[];
  contacts: Contact[];
  warnings: string[];
}

function contactText(c: Contact): string {
  const state = (closed: boolean) => closed ? "closed" : "open";
  return `N${c.nodeId} · gap ${c.gapId} · flexible ${state(c.flexibleSusClosed)} → ${state(c.flexibleOpeClosed)} · rigid ${state(c.rigidSusClosed)} → ${state(c.rigidOpeClosed)}`;
}

// Keep all three bases and full precision regardless of the display selection.
function csv(data: TeeComparison): string {
  const contacts = data.contacts.map(contactText).join(" | ");
  const header = ["Network","Condition","Node","Edge","Side","Run OD (m)","Run wall (m)","h",
    "B31J-2017 in","B31J-2017 out","Appendix D in","Appendix D out",
    "B31J edge SE (MPa)","Governing SUS","Historical run SE (MPa)","Historical run SE with flexible tees (MPa)",
    "Reference scope","Historical scope","Contact states (installed SUS to OPE)"];
  const rows = data.legs.map(l => [data.networkFingerprint,data.conditionId,l.nodeId,l.edgeId,l.side,
    l.runOdM,l.runWallM,l.h,l.b31j.inPlane,l.b31j.outPlane,l.appendixD.inPlane,l.appendixD.outPlane,
    l.edgeSeMpa,l.edgeSupportState,l.historicalRun?.seMpa,l.flexibleRun?.seMpa,data.referenceBasis,data.historicalBasis,contacts]);
  const cell = (x: string | number | null | undefined) => {
    if (typeof x !== "string") return x ?? "";
    const safe = /^[\s]*[=+@-]/.test(x) ? "'" + x : x;
    return '"' + safe.replaceAll('"','""') + '"';
  };
  return [header,...rows].map(r => r.map(cell).join(",")).join("\r\n");
}

export function showTees(root: HTMLElement, data: TeeComparison, row: (issue: Issue) => HTMLElement,
  download: (name: string, text: string, mime: string) => void) {
  const button = (label: string, action: () => void) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "btn btn-xs";
    el.textContent = label;
    el.onclick = action;
    return el;
  };
  const tools = document.createElement("div");
  tools.className = "rack-summary";
  const basis = document.createElement("select");
  basis.setAttribute("aria-label","Stress range basis");
  basis.add(new Option("B31J-2017 · Edge envelope","standard"));
  basis.add(new Option("Appendix D · Tutorial A","historical"));
  basis.add(new Option("Appendix D · Flexible tees","flexible"));
  const unit = document.createElement("select");
  unit.setAttribute("aria-label","Stress range units");
  for (const name of ["MPa","psi"]) unit.add(new Option(name,name));
  tools.append("Show Sᴇ", basis, unit,
    button("Export tee CSV", () => download("welding-tees.csv",csv(data),"text/csv;charset=utf-8")),
    button("Export tee JSON", () => download("welding-tees.json",JSON.stringify(data,null,2),"application/json")));
  const note = document.createElement("div");
  note.setAttribute("role","status");
  const scroll = document.createElement("div");
  scroll.className = "tee-scroll";
  const table = document.createElement("table");
  table.className = "data-table tee-comparison";
  table.setAttribute("aria-label","Welding tee factors and stress ranges");
  scroll.append(table);
  const render = () => {
    const standard = basis.value === "standard";
    const flexible = basis.value === "flexible";
    const psi = unit.value === "psi";
    note.textContent = `${data.conditionId} only. Excludes ranges between conditions. ` + (standard
      ? "B31J-2017 · Sᴇ governs anywhere on the edge. The factors shown are local to the tee. Select Appendix D for the historical run end."
      : (flexible ? "Sensitivity only · B31J frame with historical factors." : "Tutorial A · Rigid tees with historical factors.") +
        " Run end only, OPE − installed SUS. Nominal section, bending and torsion. Branch stress excluded.");
    table.replaceChildren();
    const header = table.createTHead().insertRow();
    for (const label of ["Tee / edge","Leg","h","B31J in","B31J out","App. D in","App. D out","SUS", (standard ? "Edge" : "Run end") + " Sᴇ · " + unit.value]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = label;
      header.append(th);
    }
    table.dataset.basis = basis.value;
    const body = table.createTBody();
    for (const leg of data.legs) {
      const tr = body.insertRow();
      const select = button(`N${leg.nodeId} / E${leg.edgeId}`, () => row({edgeId:leg.edgeId,
        severity:"info",source:"Tee",message:`Select E${leg.edgeId} at N${leg.nodeId}`}).click());
      select.title = "Select this leg in the model";
      tr.insertCell().append(select);
      tr.insertCell().textContent = leg.side;
      const h = tr.insertCell();
      h.textContent = leg.h.toFixed(5);
      h.title = `Run Ø ${(leg.runOdM*1000).toFixed(2)} mm · nominal wall ${(leg.runWallM*1000).toFixed(2)} mm`;
      for (const s of [leg.b31j, leg.appendixD]) {
        tr.insertCell().textContent = s.inPlane.toFixed(4);
        tr.insertCell().textContent = s.outPlane.toFixed(4);
      }
      const range = flexible ? leg.flexibleRun : leg.historicalRun;
      const se = standard ? leg.edgeSeMpa : range?.seMpa;
      tr.insertCell().textContent = standard ? (leg.edgeSupportState === "operating" ? "held" : leg.edgeSupportState ?? "single") : range ? "installed" : "—";
      tr.insertCell().textContent = se == null ? "—" : psi ? (se / 0.006894757293168).toFixed(1) : se.toFixed(3);
    }
  };
  basis.onchange = unit.onchange = render;
  render();
  root.append(tools,note);
  if (data.contacts.length) {
    const changed = data.contacts.filter(c => c.flexibleOpeClosed !== c.rigidOpeClosed || c.flexibleSusClosed !== c.rigidSusClosed);
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = changed.length
      ? `Contact differs at ${changed.length} of ${data.contacts.length} gaps. Differences include support redistribution.`
      : `Matching contact states (${data.contacts.length} gaps)`;
    details.open = changed.length > 0;
    details.append(summary);
    for (const contact of changed.length ? changed : data.contacts) {
      const line = document.createElement("div");
      line.textContent = "Installed SUS → OPE · " + contactText(contact);
      details.append(line);
    }
    root.append(details);
  }
  root.append(scroll);
  if (data.warnings.length) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = `Solver notes (${data.warnings.length}) · ${data.networkFingerprint}`;
    details.append(summary, ...data.warnings.map(message => row({severity:"warn", source:"Tee", message})));
    root.append(details);
  }
}
