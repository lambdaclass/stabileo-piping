import { caseCombination, type LoadCase } from "./load-cases.ts";

export type CaseOutput = "stress" | "displacements" | "restraints";

interface Review {
  name: string;
  live: boolean;
  status: string;
  warning: string;
  cases: LoadCase[];
  active?: string;
  openResult: (key: string, kind: CaseOutput) => void;
}

/** Keep a provisional case local to the guide. Only opening an available
 * result changes the active case. All actions use the workbench controls. */
export function openStressSteps(review: Review) {
  const d = document.createElement("dialog");
  d.className = "modal-card";
  d.id = "stress-guide";
  d.setAttribute("aria-labelledby", "steps-title");
  d.innerHTML = `<div class="modal-head">
    <h2 id="steps-title">Pipe stress · Review steps</h2>
    <button type="button" class="icon-close" aria-label="Close review steps">×</button>
  </div>
  <div class="modal-body">
    <header><strong></strong><div id="steps-status"></div><div id="steps-warning"></div></header>
    <section>
      <h3>1 &nbsp; Enter or open a line</h3>
      <p>New → Paste offsets for ΔX, ΔY, ΔZ. Open a file for CAESAR II, PCF or a saved project.</p>
      <div data-row="start"></div>
    </section>
    <section>
      <h3>2 &nbsp; Check the inputs</h3>
      <p>Read From → To in metres, Z up. Check restraints, temperatures and pressures.</p>
      <div data-row="inputs"></div>
    </section>
    <section>
      <h3>3 &nbsp; Calculate and inspect issues</h3>
      <div data-row="solve"></div>
    </section>
    <section>
      <h3><label for="steps-case">4 &nbsp; Review a load case</label></h3>
      <div id="steps-results">
        <select id="steps-case"></select>
        <div aria-live="polite">
          <p id="steps-description"></p>
          <div data-row="outputs"></div>
          <div id="steps-reasons"></div>
        </div>
        <p>Case numbers are local to this model. Reactions act on the pipe in global axes.</p>
      </div>
      <p id="steps-empty">No current case results. Check Issues and solve the model before selecting a result.</p>
    </section>
  </div>`;
  const find = <T extends HTMLElement = HTMLElement>(sel: string) => d.querySelector<T>(sel)!;
  const row = (key: string) => find(`[data-row="${key}"]`);
  find("header strong").textContent = review.name;
  find("#steps-status").textContent = review.status;
  find("#steps-warning").textContent = review.warning;
  const close = () => { d.close(); d.remove(); };
  find(".icon-close").onclick = close;
  d.onclose = () => d.remove();
  const action = (group: string, label: string, run: () => void, disabled: boolean) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-xs";
    button.textContent = label;
    button.disabled = disabled;
    button.onclick = () => {
      if (!d.open || button.disabled) return;
      close();
      run();
    };
    row(group).append(button);
  };
  const link = (group: string, label: string, id: string) => {
    const target = document.getElementById(id) as HTMLButtonElement;
    const needsEngine = id === "btn-new" || id === "btn-solve";
    action(group, label, () => target.click(), target.disabled || (needsEngine && !review.live));
  };
  link("start", "New", "btn-new");
  link("start", "Open", "btn-import");
  link("start", "Import review", "btn-import-audit");
  link("inputs", "Elements", "stress-elements");
  link("inputs", "Nodes", "stress-nodes");
  link("inputs", "Restraints", "stress-restraints");
  link("inputs", "Conditions", "stress-conditions");
  link("solve", "Check", "btn-model-check");
  link("solve", "Solve", "btn-solve");
  link("solve", "Issues", "tab-button-issues");
  if (review.cases.length) link("solve", "Load cases", "stress-cases");

  const select = find<HTMLSelectElement>("#steps-case");
  const results = find("#steps-results");
  results.hidden = !review.cases.length;
  find("#steps-empty").hidden = !results.hidden;
  const showCase = () => {
    const lc = review.cases.find(c => c.key === select.value);
    row("outputs").replaceChildren();
    if (!lc) return;
    find("#steps-description").textContent = lc.description;
    const missing: string[] = [];
    function output(kind: CaseOutput, label: string, count?: number, reason?: string) {
      if (!count) missing.push(label + " · " + (reason || "Unavailable for this case."));
      action("outputs", label, () => review.openResult(select.value, kind), !count);
    }
    output("stress", "Stresses", lc.stresses?.length, lc.stressNA ?? lc.stressStatus);
    output("displacements", "Displacements", lc.displacements?.length, lc.displacementsNA);
    output("restraints", "Reactions", lc.reactions?.length, lc.reactionsNA);
    find("#steps-reasons").textContent = missing.join("\n");
  };
  for (const lc of review.cases) {
    select.add(new Option(`${lc.name} ${lc.type} · ${caseCombination(lc)}`, lc.key, false, lc.key === review.active));
  }
  select.onchange = showCase;
  showCase();
  document.body.append(d);
  d.showModal();
}
