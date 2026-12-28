import { STANDARD_DNS, type PipingNetwork, type Vec3 } from "./types.ts";
import { splitCaseIssue } from "./split-case.ts";
import { declaredVertical } from "./vertical-model.ts";
import { pumpDeclaration } from "./pump-declaration.ts";
import "./pump-installation.css";

type Geometry = {shaftAxis?: Vec3; centerM?: Vec3};

export function editPumpInstallation(net: PipingNetwork, id: number,
  current: () => boolean, apply: (next: PipingNetwork) => void) {
  const edge = net.edges.find(e => e.id === id);
  if (!edge || edge.kind.kind !== "pump" || net.edges.filter(e => e.id === id).length !== 1)
    throw Error("Select a single pump.");
  const original = edge.kind;
  const old = (net.stressData?.pumps as Record<number, Geometry> | undefined)?.[id];
  const declaration = edge.verticalPump;
  const dialog = document.createElement("dialog");
  dialog.className = "pump-installation";
  dialog.setAttribute("aria-label", "Pump installation");
  dialog.innerHTML = `<form>
    <header><div><strong>Pump installation</strong><small></small></div>
      <button type="button" aria-label="Close installation">×</button></header>
    <section><h3>Flange faces</h3><div class="pi-pair">
      <label>Suction · N${edge.from}<select name="suction"></select></label>
      <label>Discharge · N${edge.to}<select name="discharge"></select></label>
    </div><p class="pi-dn"></p></section>
    <section><h3>Shaft and centre · Plant XYZ</h3>
      <div class="pi-pair">
        <label>Shaft direction<select name="axis"><option value="infer">Automatic from piping</option><option value="horizontal">Horizontal · Enter X and Y</option><option value="vertical">Vertical · Z</option></select></label>
        <div class="pi-grid pi-direction"></div>
      </div>
      <div class="pi-pair">
        <label>Centre position<select name="centre"><option value="infer">Automatic from piping</option><option value="explicit">Enter coordinates in m</option></select></label>
        <div class="pi-grid pi-centre"></div>
      </div>
    </section>
    <section>
      <label class="pi-check"><input type="checkbox" name="splitCase"> Double suction · horizontal split casing</label>
      <p>Drawing only. One suction and one discharge on opposite sides. Loads, nozzle sizes and the pump curve stay unchanged.</p>
    </section>
    <section class="pi-declaration">
      <label class="pi-check"><input type="checkbox" name="remember"> Store vertical in-line equipment details in this project</label>
      <div class="pi-fields"><div class="pi-pair">
        <label>Family<select name="family"><option value="">Choose…</option><option>OH3</option><option>OH6</option></select></label>
        <label>Support arrangement<select name="mounting"><option value="">Choose…</option><option value="anchored">Foundation anchored</option><option value="unanchored">Unanchored supports</option></select></label>
      </div>
      <label class="pi-check"><input type="checkbox" name="steel"> Steel or alloy-steel casing</label>
      </div>
    </section>
    <section aria-live="polite"><p class="pi-info"></p><p class="pi-issue" role="alert"></p></section>
    <footer><button type="button" class="pi-cancel">Cancel</button><button type="submit">Apply and solve</button></footer>
  </form>`;
  const at = <T extends HTMLElement = HTMLElement>(q: string) => dialog.querySelector<T>(q)!;
  const field = (name: string) => at<HTMLInputElement>(`[name="${name}"]`);
  const choice = (name: string) => at<HTMLSelectElement>(`[name="${name}"]`);
  const form = at<HTMLFormElement>("form");
  const message = at(".pi-issue");
  const commit = at<HTMLButtonElement>("[type=submit]");
  at("small").textContent = [edge.name, "E" + edge.id, "Pump DN " + original.dn].filter(Boolean).join(" · ");
  for (const [name, size] of [["suction", original.suctionDn], ["discharge", original.dischargeDn]] as const) {
    choice(name).add(new Option("Use pump DN " + original.dn, ""));
    for (const dn of [...new Set([...STANDARD_DNS, ...(size == null ? [] : [size])])].sort((a,b) => a-b))
      choice(name).add(new Option("DN " + dn, String(dn)));
    choice(name).value = size == null ? "" : String(size);
  }
  const addCoordinates = (container: string, prefix: string, labels: string[], v?: Vec3) => {
    labels.forEach((axis, i) => {
      const label = document.createElement("label");
      label.textContent = axis;
      const input = document.createElement("input");
      input.type = "number"; input.step = "any"; input.name = prefix + axis;
      input.setAttribute("aria-label", prefix + " " + axis);
      if (v) input.value = String(v[i]);
      label.append(input);
      at(container).append(label);
    });
  };
  addCoordinates(".pi-direction", "Shaft", ["X","Y"], old?.shaftAxis);
  addCoordinates(".pi-centre", "Centre", ["X","Y","Z"], old?.centerM);
  const vertical = declaredVertical(net, id);
  const axis = choice("axis"), centre = choice("centre");
  const mode = !old?.shaftAxis ? "infer" : vertical ? "vertical" :
    old.shaftAxis[2] === 0 && Math.hypot(old.shaftAxis[0], old.shaftAxis[1]) > 0 ? "horizontal" : "other";
  if (mode === "other") axis.add(new Option("Existing axis · review required", mode));
  axis.value = mode;
  centre.value = old?.centerM ? "explicit" : "infer";
  const splitCase = field("splitCase");
  splitCase.checked = edge.pumpDrawing === "doubleSuction";
  const remember = field("remember");
  remember.checked = !!declaration;
  choice("family").value = declaration?.family ?? "";
  choice("mounting").value = declaration?.mounting ?? "";
  field("steel").checked = declaration?.steelCasing === true;
  const coordinates = (prefix: string, count: number) => {
    const values = ["X","Y","Z"].slice(0,count).map(a => field(prefix+a).valueAsNumber);
    if (!values.every(Number.isFinite)) throw Error("Complete all " + prefix.toLowerCase() + " coordinates.");
    return values;
  };
  const pipeDn = (node: number) => net.edges.filter(e => e.id !== id && (e.from === node || e.to === node))
    .map(e => e.kind.dn);
  const suctionPipes = pipeDn(edge.from), dischargePipes = pipeDn(edge.to);
  const bothFlexible = [edge.from,edge.to].every(i => net.nodes.find(n => n.id === i)?.support.kind === "flexible");
  const read = () => {
    const geometry = {...old};
    const isVertical = axis.value === "vertical";
    at(".pi-direction").hidden = axis.value !== "horizontal";
    at(".pi-centre").hidden = centre.value !== "explicit";
    at(".pi-declaration").hidden = !isVertical && !remember.checked;
    at(".pi-fields").hidden = !remember.checked;
    const sizes = [choice("suction"), choice("discharge")].map(s => s.value === "" ? undefined : Number(s.value));
    const mismatch = [suctionPipes,dischargePipes].some((list,i) => list.some(dn => dn !== (sizes[i] ?? original.dn)));
    at(".pi-dn").textContent = "Connected DN · " + [suctionPipes,dischargePipes].map(d => d.join(", ") || "—").join(" → ") +
      (mismatch ? " · Size change. Confirm each flange DN against the equipment drawing." : "");
    at(".pi-dn").classList.toggle("pi-warn", mismatch);
    at(".pi-info").textContent = isVertical
      ? "The horizontal check will be unevaluated. Review eligible pairs separately in Results → Pump loads. Confirm the actual flange faces there."
      : "The automatic horizontal check uses the shaft direction and centre for the nozzle loads. Confirm both against the equipment drawing.";
    if (sizes.some(d => d != null && d > 400)) at(".pi-info").textContent += " A nozzle above DN 400 is outside Table 5.";
    if (axis.value === "infer") delete geometry.shaftAxis;
    else if (axis.value === "other") throw Error("The existing shaft is tilted or invalid. Choose a supported direction before applying changes.");
    else if (isVertical) geometry.shaftAxis = vertical ? old!.shaftAxis : [0,0,1];
    else {
      const [x,y] = coordinates("Shaft",2);
      const length = Math.hypot(x,y);
      if (!(length > 0 && Number.isFinite(length))) throw Error("Enter a finite, nonzero horizontal direction.");
      geometry.shaftAxis = [x,y,0];
    }
    if (centre.value === "infer") delete geometry.centerM;
    else geometry.centerM = coordinates("Centre",3) as Vec3;
    if (splitCase.checked) {
      const problem = splitCaseIssue(net, edge, geometry);
      if (problem) throw Error(problem);
    }
    if (remember.checked && !isVertical) throw Error("Clear the vertical equipment details before changing shaft orientation.");
    if (remember.checked && (!choice("family").value || !choice("mounting").value || !field("steel").checked))
      throw Error("Choose family and support arrangement, then confirm the casing material.");
    if (remember.checked && choice("mounting").value === "unanchored" && !bothFlexible)
      throw Error("The unanchored model review requires two flexible connections. Check the actual supports first.");
    const updated = remember.checked ? pumpDeclaration({
      family: choice("family").value, mounting: choice("mounting").value, steelCasing: field("steel").checked,
    }) : undefined;
    if (!current()) throw Error("The model changed. Reopen the pump editor.");
    return {geometry, sizes, updated};
  };
  const refresh = () => {
    try {
      const pending = read();
      const [s,d] = pending.sizes;
      const changed = splitCase.checked !== (edge.pumpDrawing === "doubleSuction") ||
        JSON.stringify(pending.geometry) !== JSON.stringify(old ?? {}) ||
        JSON.stringify(pending.updated) !== JSON.stringify(declaration) || s !== original.suctionDn || d !== original.dischargeDn;
      commit.disabled = !changed;
      message.textContent = "";
      return pending;
    } catch (e) {
      message.textContent = e instanceof Error ? e.message : String(e);
      commit.disabled = true;
    }
  };
  form.oninput = refresh;
  form.onsubmit = e => {
    e.preventDefault();
    const data = refresh();
    if (!data || commit.disabled) return;
    const next = structuredClone(net);
    const pump = next.edges.find(e => e.id === id)!;
    if (pump.kind.kind !== "pump") return;
    const [s,d] = data.sizes;
    if (s === undefined) delete pump.kind.suctionDn; else pump.kind.suctionDn = s;
    if (d === undefined) delete pump.kind.dischargeDn; else pump.kind.dischargeDn = d;
    if (data.updated) pump.verticalPump = data.updated; else delete pump.verticalPump;
    if (splitCase.checked) pump.pumpDrawing = "doubleSuction"; else delete pump.pumpDrawing;
    const stress = next.stressData ??= {};
    const pumps = (stress.pumps ??= {}) as Record<number, Geometry>;
    if (Object.keys(data.geometry).length) pumps[id] = data.geometry;
    else delete pumps[id];
    if (!Object.keys(pumps).length) delete stress.pumps;
    if (!Object.keys(stress).length) delete next.stressData;
    dialog.close();
    apply(next);
  };
  at("header button").onclick = at(".pi-cancel").onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  refresh();
  document.body.append(dialog);
  dialog.showModal();
}
