/** CAESAR XML lacks reducer records. A geometric match is only a proposal. */
export interface ReducerCandidate {
  from: number;
  to: number;
  inletOdMm: number;
  outletOdMm: number;
  lengthMm: number;
  eccentric: boolean;
}

/** A cancelled review must leave the current project and its undo stack intact. */
export function reviewReducers(candidates: ReducerCandidate[]): Promise<[number, number][] | null> {
  const dialog = document.createElement("dialog");
  dialog.id = "reducer-review";
  dialog.setAttribute("aria-labelledby", "reducer-heading");
  dialog.innerHTML = `<form method="dialog">
    <header>CAESAR II XML · Import</header>
    <h2 id="reducer-heading">Review possible reducers</h2>
    <p>The XML omits fitting records. These dimensions match ASME B16.9 lengths.
    Select only confirmed reducers. Unchecked runs stay as pipe.</p>
    <div class="reducer-scroll"><table class="data-table">
      <thead><tr><th>Reducer</th><th>Source nodes</th><th>OD in → out (mm)</th><th>Length (mm)</th><th>Geometry</th></tr></thead>
      <tbody></tbody></table></div>
    <footer><button type="button" id="reducer-all">Select all</button>
    <output aria-live="polite"></output>
    <button value="cancel">Cancel</button><button class="btn btn-primary" value="apply" autofocus>Import as pipe</button></footer>
    </form>`;
  const body = dialog.querySelector("tbody")!;
  const inputs = candidates.map(c => {
    const row = body.insertRow();
    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("aria-label", `Reducer ${c.from} to ${c.to}`);
    row.insertCell().append(input);
    row.insertCell().textContent = `${c.from} → ${c.to}`;
    row.insertCell().textContent = `${c.inletOdMm.toFixed(1)} → ${c.outletOdMm.toFixed(1)}`;
    row.insertCell().textContent = c.lengthMm.toFixed(1);
    row.insertCell().textContent = c.eccentric ? "Eccentric" : "Concentric";
    row.onclick = event => { if (event.target !== input) input.click(); };
    return input;
  });
  const all = dialog.querySelector<HTMLButtonElement>("#reducer-all")!;
  const update = () => {
    const n = inputs.filter(input => input.checked).length;
    all.textContent = n === inputs.length ? "Clear all" : "Select all";
    dialog.querySelector("output")!.value = `${n} of ${inputs.length} selected`;
    dialog.querySelector<HTMLButtonElement>('[value="apply"]')!.textContent = n ? "Import selection" : "Import as pipe";
  };
  all.onclick = () => {
    const check = inputs.some(input => !input.checked);
    for (const input of inputs) input.checked = check;
    update();
  };
  dialog.onchange = update;
  update();
  return new Promise(resolve => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === "apply"
        ? candidates.filter((_, i) => inputs[i].checked).map(c => [c.from, c.to] as [number, number])
        : null);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
