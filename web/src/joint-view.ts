import type { PipingEdge, PipingNetwork } from "./types.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { jointScene, type JointFrame } from "./joint-scene.ts";
import "./joint-view.css";

const axes = ["axial","lateral","angular"] as const;
type Axis = typeof axes[number];
const limits = ["axialMm","lateralMm","angularMrad"] as const;
const metrics = ["lengthMm","bellowsOdMm",...limits] as const;
const units = ["mm","mm","mrad"];
const fmt = (v: number) => +v.toPrecision(12);
const field = (key: string, title: string, unit: string, hint = "Optional") =>
  `<label><span>${title}</span><input type="number" step="any" name="${key}" placeholder="${hint}"><small>${unit}</small></label>`;

export function viewJoint(net: PipingNetwork, edge: PipingEdge, kind: string) {
  if (kind !== "singleBellows" && kind !== "tiedUniversal" || edge.kind.kind !== "pipe")
    throw Error("Select a pipe and a supported joint type.");
  const od = net.stressData?.sections?.[edge.id]?.odM ?? exactPipeOdM(edge.kind.dn);
  if (!od || !Number.isFinite(od) || od < .001 || od > 10)
    throw Error("The drawing needs a known outside diameter between 1 and 10,000 mm.");
  const pipeOdMm = od * 1000;
  const site = { edgeId: edge.id, from: edge.from, to: edge.to, kind, pipeOdMm };
  const tied = kind === "tiedUniversal";
  const title = tied ? "Tied universal" : "Single bellows";
  let layer: Axis | "all" = "all";
  const dialog = document.createElement("dialog");
  dialog.className = "joint-view";
  dialog.setAttribute("aria-labelledby","joint-name");
  dialog.innerHTML = `
    <header><div><small>EXPANSION JOINT &nbsp; / &nbsp; 3D INSPECTION</small>
      <h2 id="joint-name">${title}</h2></div><span id="joint-site"></span>
      <button class="btn" data-close>Close</button></header>
    <div class="joint-body">
      <div class="joint-stage">
        <div class="joint-tools"><span>Neutral position</span><button data-iso>Isometric</button><button data-side>Side</button><button data-face>Right face</button></div>
        <div class="joint-foot"><div class="joint-keys" role="group" aria-label="Visible travel guides">
          <button data-layer="all">All</button>
          ${axes.map(axis=>`<button data-layer="${axis}"><i></i>${axis} <b></b></button>`).join("")}
        </div><span class="joint-help">Drag or use arrow keys to rotate · Scroll or +/− to zoom · Home to reset</span></div>
      </div>
      <section>
        <h3>Drawing dimensions</h3>
        <p>Illustrative starting sizes. Enter supplier dimensions for your review.</p>
        <div class="joint-od">Pipe OD <b>${fmt(pipeOdMm)} mm</b></div>
        ${field("lengthMm","Face to face","mm","Required")}
        ${field("bellowsOdMm","Bellows OD","mm","Required")}
        <h3>Independent travel limits</h3>
        <p>Enter one-way amplitudes. Blank limits stay unknown. Select a guide to isolate it.</p>
        ${field("axialMm","Axial ±","mm")}
        ${field("lateralMm","Lateral radius","mm")}
        ${field("angularMrad","Bending ±","mrad")}
        <p data-explain></p>
        <p role="alert" hidden></p>
      </section>
    </div>
    <footer><p><strong>Drawing only.</strong> Movement and tie-rod loads are unevaluated. ${tied ? "Check axial restraint with the supplier. " : ""}No joint is inserted in the pipe. Save separately to keep these entries.</p>
    <input type="file" accept=".json" hidden><button class="btn" data-open>Open drawing</button><button class="btn btn-primary" data-save>Save drawing</button></footer>`;
  const get = <E extends HTMLElement = HTMLElement>(q:string) => dialog.querySelector<E>(q)!;
  get("#joint-site").textContent = "E" + edge.id + " · N" + edge.from + " → N" + edge.to + " · DN " + edge.kind.dn;
  const stage = get(".joint-stage");
  const notice = get('[role="alert"]');
  const save = get<HTMLButtonElement>("[data-save]");
  const input = (k:string) => get<HTMLInputElement>(`[name="${k}"]`);
  const number = (k:string) => input(k).valueAsNumber;
  input("lengthMm").value = String(Math.round(pipeOdMm * (tied ? 4.5 : 2.5)));
  input("bellowsOdMm").value = String(fmt(pipeOdMm * 1.35));
  const scene = jointScene(stage);
  const validate = (f:JointFrame) => {
    if (!(f.lengthMm >= fmt(1.5*pipeOdMm) && f.lengthMm <= fmt(12*pipeOdMm)))
      throw Error(`Drawing range for length is ${fmt(1.5*pipeOdMm)} to ${fmt(12*pipeOdMm)} mm.`);
    if (!(f.bellowsOdMm >= fmt(1.05*pipeOdMm) && f.bellowsOdMm <= fmt(2*pipeOdMm)))
      throw Error(`Drawing range for bellows OD is ${fmt(1.05*pipeOdMm)} to ${fmt(2*pipeOdMm)} mm.`);
    for (const k of limits) {
      const max = k === "angularMrad" ? 1000 : f.lengthMm;
      if (f[k] !== undefined && !(f[k] > 0 && f[k] <= max))
        throw Error(`For this drawing, enter a positive limit up to ${fmt(max)} ${k==="angularMrad"?"mrad":"mm"}, or leave it blank.`);
    }
  };
  const read = () => {
    const f:JointFrame = {kind,pipeOdMm,lengthMm:number("lengthMm"),bellowsOdMm:number("bellowsOdMm")};
    for (const k of limits) if (input(k).value || input(k).validity.badInput) f[k] = number(k);
    validate(f);
    return f;
  };
  const problem = (error:unknown) => {
    notice.textContent = error instanceof Error ? error.message : String(error);
    notice.hidden = false;
  };
  function draw() {
    try {
      const f = read();
      scene.update(f,layer);
      axes.forEach((axis,i)=>{
        const value = f[limits[i]];
        get(`[data-layer="${axis}"] b`).textContent = value ? value+" "+units[i] : "—";
      });
      const explain = {
        all:"Guides share the right face. Check combined travel separately.",
        axial:"Two planes at equal distances from the neutral right face.",
        lateral:"Radius traced by the centre of the right face.",
        angular:"Bending angle either side of neutral in one plane. Torsion excluded.",
      };
      get("[data-explain]").textContent = layer !== "all" && !f[limits[axes.indexOf(layer)]]
        ? "Enter a limit to show this guide." : explain[layer];
      for (const b of dialog.querySelectorAll<HTMLButtonElement>("[data-layer]"))
        b.setAttribute("aria-pressed",String(b.dataset.layer===layer));
      notice.hidden = true;
      stage.classList.remove("invalid");
      save.disabled = false;
    } catch (err) {
      problem(err);
      stage.classList.add("invalid");
      save.disabled = true;
    }
  }
  get("[data-iso]").onclick = () => scene.view();
  get("[data-side]").onclick = () => scene.view(true);
  get("[data-face]").onclick = () => scene.view(false, true);
  for (const k of metrics) input(k).oninput = draw;
  for (const b of dialog.querySelectorAll<HTMLButtonElement>("[data-layer]"))
    b.onclick = () => { layer = b.dataset.layer as Axis | "all"; draw(); };
  const format = "piping-joint-drawing/v1";
  save.onclick = () => {
    const record = {format,site,drawing:read(),scope:"Schematic only. Independent guide limits. No movement or rod-load verification."};
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(record,null,2)],{type:"application/json"}));
    a.download = "joint-E"+site.edgeId+".json";
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  const file = get<HTMLInputElement>('input[type="file"]');
  get("[data-open]").onclick = () => file.click();
  file.onchange = async () => {
    const source = file.files?.[0];
    file.value = "";
    if (!source) return;
    try {
      if (source.size > 65536) throw Error("Choose a joint drawing under 64 KiB.");
      const record = JSON.parse(await source.text());
      if (!dialog.open) return;
      const f = record?.drawing;
      if (record?.format !== format || Object.entries(site).some(([k,v])=>record.site?.[k]!==v)
        || f?.kind!==kind || f.pipeOdMm!==pipeOdMm)
        throw Error("Choose a drawing for this pipe, orientation, OD and joint type.");
      if (Object.keys(f).some(k=>!["kind","pipeOdMm",...metrics].includes(k))
        || metrics.some(k=>k in f && !Number.isFinite(f[k]))) throw Error("Invalid drawing fields.");
      validate(f);
      for (const k of metrics) input(k).value = String(f[k] ?? "");
      layer = "all";
      draw();
    } catch (err) {
      problem(err instanceof SyntaxError ? "Could not read the drawing JSON." : err);
    }
  };
  get("[data-close]").onclick = () => dialog.close();
  dialog.onclose = () => {scene.dispose();dialog.remove();};
  document.body.append(dialog);
  dialog.showModal();
  draw();
}
