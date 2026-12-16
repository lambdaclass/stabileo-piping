import type { PipingViewer3D } from "./viewer3d.ts";
import type { StructuralLayer } from "./structure.ts";
import type { Units } from "./units.ts";
import type { PipingNetwork } from "./types.ts";
import { between, clearance, status } from "./spatial.ts";

const el=(id:string)=>document.getElementById(id)!;
const select=(id:string)=>el(id) as HTMLSelectElement;

export class ClearanceReview {
  private layer?: StructuralLayer;
  private member=select("rack-member");
  private a=select("path-a");
  private b=select("path-b");
  private note=el("path-note");
  constructor(private viewer:PipingViewer3D,private units:Units) {
    this.member.onchange=()=>this.inspect(true);
    el("rack-focus").onclick=()=>{
      const entry=this.layer?.inspect(+this.member.value);
      if(entry) this.viewer.frameMember(entry.points);
    };
    el("path-measure").onclick=()=>this.measure();
    el("path-clear").onclick=()=>this.clear();
    el("view-tools").addEventListener("toggle",()=>{
      if (!(el("view-tools") as HTMLDetailsElement).open) return;
      this.b.querySelectorAll("[data-rack]").forEach(o=>o.remove());
      if (this.layer?.visible && this.member.value) {
        const opt=new Option("Rack M"+this.member.value,"rack");
        opt.dataset.rack="";
        this.b.add(opt);
      }
    });
  }
  clear() {
    this.note.hidden=true;
    this.viewer.markDistance();
  }
  setUnits(u:Units) {
    this.units=u;
    this.inspect(false);
    if (!this.note.hidden) this.clear();
  }
  reset(network:PipingNetwork) {
    this.clear();
    this.a.replaceChildren();
    this.b.replaceChildren(new Option("Run only",""));
    for (const edge of network.edges) if(edge.kind.kind==="pipe") {
      for(const list of [this.a,this.b]) list.add(new Option("E"+edge.id+" · "+(edge.name || "DN"+edge.kind.dn),String(edge.id)));
    }
  }
  reference(layer?:StructuralLayer) {
    this.layer=layer;
    this.clear();
    this.member.replaceChildren(new Option("Inspect member…",""));
    for (const m of layer?.data.members ?? []) this.member.add(new Option("M"+m.id+" · N"+m.nodeI+" – N"+m.nodeJ,String(m.id)));
    this.inspect(false);
  }
  inspect(changed:boolean) {
    if(changed) this.clear();
    const id=this.member.value ? +this.member.value : NaN;
    const info=this.layer?.inspect(id);
    this.layer?.highlight(id);
    el("rack-detail").textContent=info ? [info.shape, info.material, info.profile?"Profile":"Axis only",
      this.length(info.points[0].distanceTo(info.points[1]))].join(" · ") : "";
    (el("rack-focus") as HTMLButtonElement).disabled=!info;
  }
  private length(v:number) { return this.units.fmt("length",v)+" "+this.units.label("length"); }
  private measure() {
    this.clear();
    const a=this.viewer.runPath(+this.a.value);
    const message=el("view-message");
    if(!a || !this.a.value) { message.textContent="Choose a pipe."; return; }
    const lines=["E"+this.a.value+" · Developed "+this.length(a.length)+" · Bottom Z ≈ "+this.length(Math.min(...a.points.map(p=>p.z))-a.radius)];
    if(this.b.value) {
      const rack=this.b.value==="rack";
      const b=rack ? undefined : this.viewer.runPath(+this.b.value);
      if(this.a.value===this.b.value) { message.textContent="Choose two different runs."; return; }
      const hit=b ? between(a,b) : rack && this.layer?.visible && this.member.value ? this.layer.approach(a,+this.member.value) : undefined;
      if (!hit) { message.textContent="Choose a visible member with a resolved profile."; return; }
      const {bare,insulated}=clearance(a,hit.distance,b);
      lines.push((rack?"M"+this.member.value+" · Axis to face":"E"+this.b.value+" · Axes")+" ≈ "+this.length(hit.distance));
      const gap=(v:number)=>status(v)+" "+this.units.fmt("displacement",v)+" "+this.units.label("displacement");
      lines.push("Steel "+gap(bare)+" · Insulated "+gap(insulated));
      if(rack) lines.push("Selected profile only · omitted axes "+this.layer!.axes+" · skipped "+this.layer!.skipped);
      this.viewer.markDistance(hit);
    }
    lines.push("Original · swept OD · half adjacent bends · approximate");
    this.note.textContent=lines.join("\n");
    this.note.hidden=false;
    (el("view-tools") as HTMLDetailsElement).open=false;
  }
}
