import { el, stats, table, seismic } from "./station-studies.ts";
import { seatLayout } from "./seat-layout.ts";
import type { PipingNetwork } from "./types.ts";
import type { Study, Inputs, Report } from "./project-studies.worker.ts";
import { warningText } from "./import-warnings.ts";
import "./project-studies.css";

const labels = {
  thermal: "Thermal cycles",
  moving: "Moving seats",
  lateral: "Wind & inertia",
  spring: "Anchor stiffness",
  dynamic: "Seismic spectrum",
};
type Kind = keyof typeof labels;
const f = (x: number) => x.toFixed(3);
const ids = (nodes: number[]) => nodes.map((n) => "N" + n).join(", ") || "—";
function notes(parent: HTMLElement, title: string, lines: string[]) {
  if (!lines.length) return;
  const details = el(parent, "details");
  el(details, "summary", title + " · " + lines.length);
  const list = el(details, "ul");
  for (const line of lines) el(list, "li", line);
}
function chart(root: HTMLElement, values: number[], interval: number) {
  const max = Math.max(...values),
    y = (x: number) => 130 - (110 * x) / (max || 1),
    x = (i: number) => 62 + (i * 790) / (values.length - 1);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 890 162");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Peak pipe travel from installation, in millimetres at each step");
  const points = values.map((v, i) => x(i) + "," + y(v)).join(" ");
  let lines = "";
  for (let i = 0; i < values.length; i += interval) {
    lines +=
      '<path stroke="currentColor" opacity=".16" d="M' +
      x(i) +
      ' 16v114"/><text text-anchor="middle" y="150" x="' +
      x(i) +
      '">' +
      (i === 0 ? "Installed" : ((i / interval) % 2 ? "OPE " : "Return ") + Math.ceil(i / (2 * interval))) +
      "</text>";
  }
  svg.innerHTML =
    lines +
    '<text x="2" y="24">' +
    f(max) +
    '</text><text x="2" y="132">0 mm</text><polygon fill="var(--accent)" opacity=".11" points="62,130 ' +
    points +
    ' 852,130"/><polyline fill="none" stroke="var(--accent)" stroke-width="2.5" points="' +
    points +
    '"/>';
  root.append(svg);
}
function render(root: HTMLElement, report: Report) {
  const r = report.result;
  if ("schema" in r) {
    const steps = r.steps,
      peak = Math.max(...steps.map((s) => s.maxTravelM)) * 1000;
    stats(root, {
      "Peak travel": f(peak) + " mm",
      "Final residual": f(steps.at(-1)!.maxTravelM * 1000) + " mm",
      "Open / close events": String(r.events.length),
      "Path states": String(steps.length),
    });
    el(root, "h3", "Maximum pipe travel from installation · mm");
    chart(
      root,
      steps.map((s) => s.maxTravelM * 1000),
      r.path.stepsPerLeg,
    );
    if (r.events.length)
      table(
        root,
        ["Face", "Node", "Cycle", "Leg", "Change", "Load factor interval"],
        r.events.map((e) => [
          e.gapId,
          "N" + e.nodeId,
          e.cycle,
          e.leg,
          e.event === "lift" ? "Opened" : "Closed",
          f(e.factorFrom) + " – " + f(e.factorTo),
        ]),
      );
    else el(root, "p", "No face opened or closed during the path.");
    table(
      root,
      ["State", "Cycle", "Closed faces", "Sliding faces", "Travel mm"],
      steps
        .filter((_, i) => i % r.path.stepsPerLeg === 0)
        .map((s) => [s.leg, s.cycle, s.closedContacts, s.slidingContacts, f(s.maxTravelM * 1000)]),
    );
  } else if (r.format === "project-lateral/1") {
    stats(root, {
      "Cases solved": 8 - r.unsolved.length + " / 8",
      "Reference supports": String(r.reference.supports.length),
      "Load spacing": r.settings.spacingM + " m",
      "Initial open seats": String(r.reference.openNodes.length),
    });
    el(root, "h3", "Static actions on the pipe and changes from operating support loads");
    table(
      root,
      ["Case", "Applied X / Y · kN", "Opened", "Reseated", "Peak change · kN"],
      r.cases.map((c) =>
        c.solved
          ? [
              c.id,
              c.appliedKn.slice(0, 2).map(f).join(" / "),
              ids(c.lifted),
              ids(c.reseated),
              "N" + c.largestChange.node + " · " + f(c.largestChange.kn),
            ]
          : [c.id, "Withheld", "—", "—", c.reason],
      ),
    );
  } else if (r.format === "project-moving/1") {
    const h = r.history;
    stats(root, {
      "Steel seats": String(r.seats.length),
      "Separate restraints": String(r.external.length),
      "Path states": String(h.steps.length),
      "Refinement Δ": f(h.maxRefinementChangeKn) + " kN",
    });
    if (r.changes.length) {
      el(root, "h3", "Contact changes when the step size is halved");
      table(
        root,
        ["Seat", "Step", "Load factor", "Original", "Refined"],
        r.changes.map((c) => ["N" + c.node, c.step, f(c.factor), c.original, c.refined]),
      );
    } else el(root, "p", "All sampled contact states agree with the half-step run.");
    el(root, "h3", "Coupled pipe and steel · thermal cycle endpoints");
    table(
      root,
      ["State", "Peak seat motion · mm", "Lifted seats", "Force residual · kN"],
      r.cases.map((c, i) => {
        const peak = c.seats
          .map((s) => ({ n: s.pipeNode, d: Math.hypot(...s.seatMotion.slice(0, 3)) * 1000 }))
          .sort((a, b) => b.d - a.d)[0];
        return [
          c.label + (i ? " · " + Math.ceil(i / 2) : ""),
          "N" + peak.n + " · " + f(peak.d),
          ids(c.seats.filter((s) => s.state === "lifted").map((s) => s.pipeNode)),
          c.maxForceResidualKn.toExponential(2),
        ];
      }),
    );
    notes(
      root,
      "Supports outside the steel frame",
      r.external.map((s) => "N" + s.node + " · " + s.basis),
    );
    el(root, "h3", "First operating state · pipe on steel");
    table(
      root,
      ["Seat", "Member", "Contact", "Z motion · mm", "Fz · kN"],
      r.cases[1].seats.map((s, i) => [
        "N" + s.pipeNode,
        "M" + r.seats[i].member,
        s.state,
        f(1000 * s.seatMotion[2]),
        f(s.onRack[2]),
      ]),
    );
  } else if (r.format === "project-spring/1") {
    const c = r.cases[0];
    stats(root, {
      "Trial translation": f(1000 * Math.hypot(...c.motion.slice(0, 3))) + " mm",
      "Trial rotation": f(1000 * Math.hypot(...c.motion.slice(3))) + " mrad",
      "Peak force change": f(c.rows[0].changeKn) + " kN",
      "At support": "N" + c.rows[0].node,
    });
    for (const cs of r.cases) {
      el(root, "h3", cs.id + " · raw pipe loads on supports · global axes");
      table(
        root,
        ["Node", "Original Fz · kN", "Trial Fz · kN", "ΔFx / ΔFy / ΔFz · kN", "|ΔF| · kN"],
        cs.rows.map((s) => [
          "N" + s.node,
          f(s.original[2]),
          f(s.trial[2]),
          s.delta.slice(0, 3).map(f).join(" / "),
          f(s.changeKn),
        ]),
      );
    }
  } else seismic(root, r);
  notes(root, "Solver warnings", r.warnings);
  notes(root, "Scope and limitations", r.limitations);
  el(root, "p", "Engine " + report.engine + " · Model SHA-256 " + report.networkSha256);
}
// Only the read-only results are copied. User labels and source notes use text nodes.
function printable(report: Report) {
  const page = document.createElement("main");
  el(page, "strong", "STABILEO PIPING   /   ON HOLD   /   NO DESIGN APPROVAL");
  el(page, "h1", report.project + " · " + labels[report.study.kind]);
  const c = report.condition;
  el(
    page,
    "p",
    report.source.format.toUpperCase() +
      " · " +
      c.id +
      " · " +
      c.temperatureC +
      " °C · " +
      (c.pressurePa / 1e5).toFixed(3) +
      " bar(g)",
  );
  if (report.steel) el(page, "p", report.steel.name + " · Steel SHA-256 " + report.steel.sha256);
  el(page, "h3", "Inputs");
  el(page, "pre", JSON.stringify(report.study.options, null, 2));
  notes(
    page,
    "Import warnings",
    report.source.warnings.length ? report.source.warnings : report.source.records.map(warningText),
  );
  render(page, report);
  for (const details of page.querySelectorAll("details")) details.open = true;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
 <title>Project studies · Review only</title><style>
 :root{--accent:#007587}body{margin:3% auto;padding:0 3%;max-width:1050px;color:#183244;font:14px/1.5 Arial,sans-serif;overflow-wrap:anywhere}main>strong{letter-spacing:.1em;color:#985000}h3,summary{font-weight:bold;break-after:avoid}summary{margin:16px 0}
 pre{white-space:pre-wrap;background:#f0f4f7;padding:10px}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:6px;border-bottom:1px solid #c5d7df}th{background:#edf5f6}svg{display:block;width:100%;font:12px Arial;fill:currentColor}
 .hx-stats{display:flex;flex-wrap:wrap;gap:20px;margin:20px 0;padding:14px 0;border-block:1px solid #aac4cc}.hx-stats strong{display:block;font-size:18px;color:var(--accent)}tr,svg,.hx-stats{break-inside:avoid}@media print{body{font-size:10pt}}
 </style><body>${page.outerHTML}</body></html>`;
}

export function openProjectStudies(
  net: PipingNetwork,
  input: Inputs,
  valid: () => boolean,
  save: (name: string, data: string, mime: string) => void,
) {
  const d = document.createElement("dialog");
  d.className = "modal-card";
  d.id = "project-studies";
  d.setAttribute("aria-labelledby", "ps-title");
  d.innerHTML =
    '<header class="modal-head"><h2 id="ps-title"></h2><button class="icon-close" aria-label="Close project studies">×</button></header><div class="modal-body"><nav aria-label="Project studies"></nav><div class="ps-info"></div><p></p><form></form><output role="status"></output><div role="alert"></div><section></section></div><footer class="modal-foot"><span><b>On hold</b> · Sensitivity study only · No design approval</span><button class="btn" data-print hidden>Report HTML</button><button class="btn" data-save hidden>Export JSON</button><button class="btn btn-primary" data-run>Run study</button></footer>';
  const get = <T extends HTMLElement = HTMLElement>(s: string) => d.querySelector<T>(s)!;
  const form = get<HTMLFormElement>("form"),
    root = get("section"),
    error = get("[role=alert]"),
    info = get(".ps-info"),
    note = get("p"),
    run = get<HTMLButtonElement>("[data-run]"),
    print = get("[data-print]"),
    download = get("[data-save]"),
    status = get("output");
  get("h2").textContent = "Project studies · " + net.name;
  const cond = el(el(info, "label", "Condition "), "select");
  cond.setAttribute("aria-label", "Condition");
  net.conditions.forEach((c, i) =>
    cond.add(
      new Option(
        c.id + " · " + c.temperatureC + " °C · " + (c.pressurePa / 1e5).toFixed(2) + " bar(g)",
        String(i),
      ),
    ),
  );
  el(info, "strong", input.format.toUpperCase() + " · " + net.edges.length + " runs");
  notes(info, "Import warnings", input.warnings.length ? input.warnings : input.records.map(warningText));
  let kind: Kind = "thermal",
    worker: Worker | undefined,
    report: Report | undefined;
  function reset() {
    worker?.terminate();
    worker = undefined;
    report = undefined;
    print.hidden = download.hidden = true;
    root.replaceChildren();
    error.textContent = status.textContent = "";
    run.textContent = "Run study";
  }
  const field = (id: string, label: string, value: number | string) => {
    const a = el(el(form, "label", label), "input");
    a.type = typeof value === "number" ? "number" : "text";
    a.step = "any";
    a.name = id;
    a.value = String(value);
    a.required = true;
    return a;
  };
  const drafts = new Map<Kind, ChildNode[]>();
  function select(k: Kind) {
    if (form.childNodes.length) drafts.set(kind, [...form.childNodes]);
    reset();
    kind = k;
    form.replaceChildren();
    run.disabled = false;
    for (const b of d.querySelectorAll("nav button"))
      b.setAttribute("aria-pressed", String(b.getAttribute("data-kind") === k));
    note.textContent = {
      thermal:
        "Follow contact and sliding during heating and cooling on fixed supports. Travel is relative to installation.",
      moving:
        "Use the visible steel reference. Confirm the proposed fixed bases and illustrative material and friction inputs. Other supports stay on separate near-rigid stubs.",
      lateral:
        "Apply static wind and inertia separately in ±X and ±Y, with operating loads. Illustrative inputs assume grade at plant Z = 0.",
      spring:
        "Replace one anchor with springs on a copy of the model. The rates apply equally to each axis. Record the source or identify the trial as synthetic.",
      dynamic:
        "Illustrative 5% damped spectrum · 0.10 g rigid response and 0.25 g plateau. Horizontal axes are assessed separately with linear supports.",
    }[k];
    try {
      if (k === "moving") {
        if (!input.steel)
          throw Error(
            "Load and show a geometry-only Stabileo steel file in plant coordinates. Clear any placement offset.",
          );
        const l = seatLayout(net, input.steel.text);
        note.textContent +=
          " " +
          input.steel.name +
          " · " +
          l.seats.length +
          " beam seats · " +
          l.external.length +
          " separate supports.";
        if (!drafts.has(k)) {
          const bases = el(el(form, "label", "Fixed base IDs"), "textarea");
          bases.name = "bases";
          bases.value = l.bases.join(", ");
          bases.required = true;
          bases.rows = 2;
          field("eMPa", "E · MPa", 200000);
          field("density", "Density · kg/m³", 7850);
          field("shear", "Tangential · kN/m", 100000);
        }
      }
      if (drafts.has(k)) {
        form.replaceChildren(...drafts.get(k)!);
        return;
      }
      if (k === "thermal" || k === "moving") {
        field("stepsPerLeg", "Steps per leg", 8);
        field("cycles", "Cycles", 2);
      }
      if (k === "lateral") {
        field("windSpeedMS", "Wind · m/s", 30);
        field("accelerationG", "Inertia · g", 0.1);
      }
      if (k === "spring") {
        const nodes = net.nodes.filter((n) => n.support.kind === "anchor");
        if (!nodes.length) throw Error("No anchors in the current model.");
        const a = el(el(form, "label", "Anchor"), "select");
        a.name = "node";
        for (const n of nodes) a.add(new Option("N" + n.id, String(n.id)));
        field("k", "Translation · kN/m", 50000);
        field("kr", "Rotation · kN·m/rad", 5000);
        field("source", "Source", "Synthetic trial");
      }
    } catch (e) {
      run.disabled = true;
      error.textContent = String(e);
    }
  }
  for (const k of Object.keys(labels) as Kind[]) {
    const b = el(get("nav"), "button", labels[k]);
    b.dataset.kind = k;
    b.onclick = () => select(k);
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    run.click();
  };
  form.oninput = reset;
  cond.onchange = () => select(kind);
  function current() {
    if (valid() && d.open) return true;
    reset();
    error.textContent = "Project or steel changed. Reopen Project studies.";
    return false;
  }
  run.onclick = () => {
    if (worker) {
      reset();
      return;
    }
    if (!current() || !form.reportValidity()) return;
    reset();
    const fields = new FormData(form),
      conditionIndex = Number(cond.value);
    const num = (key: string) => Number(fields.get(key)),
      path = { conditionIndex, cycles: num("cycles"), stepsPerLeg: num("stepsPerLeg") };
    const study: Study =
      kind === "thermal"
        ? { kind, options: path }
        : kind === "moving"
          ? {
              kind,
              options: {
                ...path,
                bases: String(fields.get("bases")).trim().split(/[ ,]+/).map(Number),
                density: num("density"),
                eMPa: num("eMPa"),
                shear: num("shear"),
              },
            }
          : kind === "spring"
            ? {
                kind,
                options: {
                  conditionIndex,
                  node: num("node"),
                  k: num("k"),
                  kr: num("kr"),
                  source: String(fields.get("source")).trim(),
                },
              }
            : kind === "lateral"
              ? {
                  kind,
                  options: {
                    conditionIndex,
                    windSpeedMS: num("windSpeedMS"),
                    accelerationG: num("accelerationG"),
                  },
                }
              : { kind, options: { conditionIndex } };
    const w = (worker = new Worker(new URL("./project-studies.worker.ts", import.meta.url), {
      type: "module",
    }));
    run.textContent = "Cancel";
    status.textContent = "Solving " + labels[kind].toLowerCase() + "…";
    w.onmessage = (e) => {
      if (w !== worker || !current()) return;
      reset();
      try {
        if (e.data.error) throw Error(e.data.error);
        const r: Report = e.data.report;
        render(root, r);
        report = r;
        print.hidden = download.hidden = false;
      } catch (e) {
        root.replaceChildren();
        error.textContent = String(e);
      }
    };
    w.onerror = () => {
      if (w === worker) {
        reset();
        error.textContent = "Study worker failed. Check the installation.";
      }
    };
    w.postMessage({ net, input, study });
  };
  print.onclick = () => {
    if (current() && report) save("project-" + kind + ".html", printable(report), "text/html");
  };
  download.onclick = () => {
    if (current() && report)
      save("project-" + kind + ".json", JSON.stringify(report, null, 2), "application/json");
  };
  get(".icon-close").onclick = () => d.close();
  d.onclose = () => {
    reset();
    d.remove();
  };
  document.body.append(d);
  select("thermal");
  d.showModal();
}
