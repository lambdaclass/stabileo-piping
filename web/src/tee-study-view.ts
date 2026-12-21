import type { PipingNetwork } from "./types.ts";
import { checkTeeStudy, crossing, type TeeStudy } from "./tee-study.ts";

const pct = (r: number) => (100 * r).toFixed(3) + "%";
const num = (x: number) => Number(x.toPrecision(5)).toString();
function el<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = "", cls = "") {
  const item = document.createElement(tag);
  item.textContent = text;
  item.className = cls;
  parent.append(item);
  return item;
}
function table(parent: HTMLElement, labels: string[]) {
  const scroll = el(parent, "div", "", "td-scroll");
  const t = el(scroll, "table");
  const header = t.createTHead().insertRow();
  for (const label of labels) el(header, "th", label);
  const body = t.createTBody();
  return (cols: string[]) => {
    const row = body.insertRow();
    for (const text of cols) row.insertCell().textContent = text;
    return row;
  };
}

function render(host: HTMLElement, s: TeeStudy, rows: TeeStudy["edges"]) {
  const changes = rows.filter(crossing);
  const overview = el(host, "div", "", "td-overview");
  const peak = (key: "base" | "directional", name: string) => {
    const edge = rows.reduce((a, b) => (a[key].seRatio >= b[key].seRatio ? a : b));
    const card = el(overview, "div", "", "td-" + key);
    el(card, "span", name + " · E" + edge.edgeId);
    el(card, "strong", pct(edge[key].seRatio));
  };
  peak("base", "Previous · in-plane only");
  peak("directional", "Current · directional");
  const summary = el(overview, "div", "", "td-change");
  el(summary, "span", "Expansion · 100% threshold");
  el(
    summary,
    "strong",
    changes.length ? changes.length + " " + (changes.length === 1 ? "run crosses" : "runs cross") : "No crossings",
  );
  const add = table(host, [
    "Run",
    "Base Sᴇ / Sᴀ",
    "Directional Sᴇ / Sᴀ",
    "Δ percentage points",
    "Base Sᴇ · MPa",
    "Dir. Sᴇ · MPa",
    "Base Sᴀ · MPa",
    "Dir. Sᴀ · MPa",
  ]);
  for (const edge of rows) {
    const { base: b, directional: d } = edge,
      delta = 100 * (d.seRatio - b.seRatio);
    const tr = add([
      "E" + edge.edgeId,
      pct(b.seRatio),
      pct(d.seRatio),
      Math.abs(delta) < 0.0005 ? "≈ 0" : (delta > 0 ? "+" : "") + delta.toFixed(3),
      num(b.seMpa),
      num(d.seMpa),
      num(b.saMpa),
      num(d.saMpa),
    ]);
    if (crossing(edge)) {
      tr.className = "td-crossing";
      tr.cells[0].textContent += delta > 0 ? " ↑" : " ↓";
    }
  }
  if (s.reactions.length) {
    const reactions = el(host, "details");
    el(reactions, "summary", "Support reactions on pipe · global axes · kN and kN·m");
    const add = table(reactions, ["Node", "Case", "Model", "Fx", "Fy", "Fz", "Mx", "My", "Mz"]);
    for (const r of s.reactions)
      for (const key of ["ope", "sus"] as const)
        for (const law of ["base", "directional"] as const) {
          const a = r[law];
          add([
            "N" + r.nodeId,
            key.toUpperCase(),
            law === "base" ? "Base" : "Directional",
            ...[
              ...a[key === "ope" ? "opeForceKn" : "susForceKn"],
              ...a[key === "ope" ? "opeMomentKnm" : "susMomentKnm"],
            ].map(num),
          ]);
        }
  }
  const notes = el(host, "details");
  el(notes, "summary", "Connector stiffness, residuals and warnings (" + s.warnings.length + ")");
  el(notes, "div", s.scope);
  for (const j of s.joints)
    el(
      notes,
      "div",
      "N" +
        j.nodeId +
        " · E" +
        j.branchEdgeId +
        " · In-plane / out-of-plane / torsion = " +
        j.stiffnessKnmPerRad.map(num).join(" / ") +
        " kN·m/rad",
    );
  el(
    notes,
    "div",
    "Maximum connector residual · SUS " + num(s.susResidualKnm) + " · OPE " + num(s.opeResidualKnm) + " kN·m",
  );
  for (const w of s.warnings) el(notes, "div", w);
}

export function teeStudyView(
  panel: HTMLElement,
  net: PipingNetwork,
  hash: string,
  valid: () => boolean,
  download: (name: string, content: string, mime: string) => void,
) {
  const box = el(panel, "details", "", "td-panel");
  el(box, "summary", "Compare directional flexibility");
  el(
    box,
    "p",
    "Compare the previous and current tee models at one specified pressure and temperature. The main report uses coupled conditions. This comparison gives no design verdict.",
  );
  const controls = el(box, "div", "", "td-controls");
  const label = el(controls, "label", "Condition");
  const cases = el(label, "select");
  for (const id of net.conditions.length ? net.conditions.map((c) => c.id) : ["DEFAULT"])
    cases.add(new Option(id, id));
  const loss = el(el(controls, "label", "Fallback corrosion · mm"), "input");
  loss.type = "number";
  loss.min = "0";
  loss.step = "any";
  loss.value = "0";
  loss.title = "Used only where the section and line have no assigned allowance.";
  const run = el(controls, "button", "Compare", "btn btn-sm btn-primary");
  const save = el(controls, "button", "Study JSON", "btn btn-sm");
  const out = el(box, "div", "", "td-output");
  out.setAttribute("aria-live", "polite");
  let job: Worker | undefined;
  function reset() {
    job?.terminate();
    job = undefined;
    run.disabled = false;
    save.hidden = true;
    save.onclick = null;
    out.replaceChildren();
  }
  reset();
  const observer = new MutationObserver(() => {
    if (!box.isConnected) {
      reset();
      observer.disconnect();
    }
  });
  observer.observe(document.body, { subtree: true, childList: true });
  loss.oninput = cases.onchange = reset;
  run.onclick = () => {
    reset();
    if (!valid()) return;
    const allowance = loss.valueAsNumber,
      conditionId = cases.value;
    if (!Number.isFinite(allowance) || allowance < 0) {
      out.textContent = "Enter a nonnegative corrosion allowance.";
      return;
    }
    const w = (job = new Worker(new URL("./tee-study.worker.ts", import.meta.url), { type: "module" }));
    run.disabled = true;
    out.textContent = "Solving both joint models…";
    w.onerror = () => {
      if (job === w) {
        reset();
        out.textContent = "The tee study could not run.";
      }
    };
    w.onmessage = ({ data }) => {
      if (w !== job || !box.isConnected || !valid()) return;
      reset();
      try {
        if (data.error) throw Error(data.error);
        if (data.networkSha256 !== hash) throw Error("Network changed. Reopen Code trace.");
        const rows = checkTeeStudy(data.study, conditionId, allowance);
        render(out, data.study, rows);
        save.hidden = false;
        save.onclick = () => {
          if (valid())
            download(
              "tee-direction-" + hash.slice(0, 12) + ".json",
              JSON.stringify(data, null, 2),
              "application/json",
            );
        };
      } catch (e) {
        out.textContent = e instanceof Error ? e.message : String(e);
      }
    };
    w.postMessage({ network: net, conditionId, allowance });
  };
}
