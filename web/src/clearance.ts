import {signature} from "./view-signature.ts";
import {scanRack,type RackFinding} from "./rack-scan.ts";
import type { PipingViewer3D } from "./viewer3d.ts";
import type { StructuralLayer } from "./structure.ts";
import type { Units } from "./units.ts";
import type { PipingNetwork } from "./types.ts";
import { between, clearance, status } from "./spatial.ts";

const el=(id:string)=>document.getElementById(id)!;
const select=(id:string)=>el(id) as HTMLSelectElement;

type Pin = {run:number; other?:number; member?:number; rack?:string};
const pinLabel=(p:Pin)=>"E"+p.run+(p.member!=null?" / M"+p.member:p.other!=null?" / E"+p.other:" · length");
export class ClearanceReview {
  private pins:Pin[]=[];
  private key="";
  private list=select("pin-list");
  private rackKey(id:number) {
    const m=this.layer?.inspect(id);
    const section=m?.member.attrs.sectionId;
    return signature([m?.member,section!=null && this.layer?.data.sections[section],this.layer?.matrixWorld.elements]);
  }
  private updatePins() {
    this.list.replaceChildren(...this.pins.map((p,i)=>new Option(pinLabel(p),String(i))));
    for(const id of ["pin-list","pin-open","pin-drop"]) el(id).toggleAttribute("disabled",!this.pins.length);
  }
  private storePins() {
    this.updatePins();
    try { localStorage.setItem(this.key,JSON.stringify(this.pins)); return true; }
    catch { return false; }
  }
  private refreshMemberOption(){
    this.b.querySelectorAll("[data-rack]").forEach(o=>o.remove());
    if (this.layer?.visible && this.member.value) {
      const opt=new Option("Rack M"+this.member.value,"rack");
      opt.dataset.rack="";
      this.b.add(opt);
    }
  }
  private layer?: StructuralLayer;
  private revision=0;
  private valveCount=0;
  private review=el("rack-review");
  private margin=el("rack-margin") as HTMLInputElement;
  private scope=select("rack-scope");
  private insulated=el("rack-insulated") as HTMLInputElement;
  private member=select("rack-member");
  private a=select("path-a");
  private b=select("path-b");
  private note=el("path-note");
  constructor(private viewer:PipingViewer3D,private units:Units,private selectRun:(id:number)=>void) {
    this.member.onchange=()=>this.inspect(true);
    el("rack-check").onclick=()=>{
      (el("view-tools") as HTMLDetailsElement).open=false;
      this.review.hidden=false;
      void this.scan();
    };
    el("rack-close").onclick=()=>this.clear();
    el("rack-run").onclick=()=>void this.scan();
    this.scope.onchange=this.margin.oninput=this.insulated.onchange=()=>{
      this.insulated.disabled=this.scope.value==="rims";
      this.revision++;
      el("rack-count").textContent="Settings changed · scan again";
      el("rack-pairs").replaceChildren();
      this.viewer.markDistance();
      this.note.hidden=true;
    };
    el("rack-focus").onclick=()=>{
      const entry=this.layer?.inspect(+this.member.value);
      if(entry) this.viewer.frameMember(entry.points);
    };
    el("path-measure").onclick=()=>this.measure();
    el("path-clear").onclick=()=>this.clear();
    el("view-tools").addEventListener("toggle",()=>{
      if((el("view-tools") as HTMLDetailsElement).open) this.refreshMemberOption();
    });
    el("pin-drop").onclick=()=>{
      this.pins.splice(this.list.selectedIndex,1);
      this.clear();
      el("view-message").textContent=this.storePins()?"Measurement removed.":"Browser storage unavailable.";
    };
    el("pin-open").onclick=()=>{
      const pin=this.pins[this.list.selectedIndex];
      if(!pin) return;
      if(pin.member!=null) {
        if(!this.layer?.visible || !this.layer.inspect(pin.member) || this.rackKey(pin.member)!==pin.rack) {
          el("view-message").textContent="Restore the original rack and placement to recall this measurement.";
          return;
        }
        this.member.value=String(pin.member);
        this.inspect(false);
        this.refreshMemberOption();
      }
      this.a.value=String(pin.run);
      this.b.value=pin.member!=null?"rack":String(pin.other??"");
      if(!this.a.value || (pin.other!=null && !this.b.value)) {
        el("view-message").textContent="Run unavailable in this network.";
        return;
      }
      this.measure(false);
    };
  }
  clear() {
    this.revision++;
    this.review.hidden=true;
    el("rack-pairs").replaceChildren();
    this.note.hidden=true;
    this.viewer.markDistance();
  }
  setUnits(u:Units) {
    if(this.units.system!==u.system) {
      this.margin.value=String(+u.value("displacement",this.margin.valueAsNumber/this.units.value("displacement",1)).toFixed(5));
      this.clear();
    }
    el("rack-unit").textContent=u.label("displacement");
    this.units=u;
    this.inspect(false);
    if (!this.note.hidden) this.clear();
  }
  reset(network:PipingNetwork) {
    this.clear();
    this.key="piping.pins.v1."+signature([network.name,network.nodes.map(n=>[n.id,n.position]),network.edges.map(e=>[e.id,e.from,e.to,e.kind.kind])]);
    try {
      const pins=JSON.parse(localStorage.getItem(this.key)??"[]");
      this.pins=Array.isArray(pins)?pins.filter(p=>Number.isInteger(p?.run) && [p.other,p.member].every(v=>v==null||Number.isInteger(v))):[];
    } catch {this.pins=[];}
    this.updatePins();
    this.valveCount=network.edges.filter(e=>e.kind.kind==="valve").length;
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
  private async scan() {
    const revision=++this.revision;
    const layer=this.layer;
    const summary=el("rack-count"), list=el("rack-pairs");
    list.replaceChildren();
    this.viewer.markDistance();
    this.note.hidden=true;
    if(!layer?.visible) { summary.textContent="Show a structural reference first."; return; }
    const includeRims=this.scope.value!=="pipes";
    const rims=includeRims ? this.viewer.rackRims() : undefined;
    const ids=this.scope.value==="rims" ? [] : Array.from(this.a.options,o=>Number(o.value));
    const nPipes=ids.length;
    if(rims) for(const edge of rims.keys()) ids.push(edge);
    if(!ids.length) {
      summary.textContent=this.scope.value==="rims" ? "No dimensioned rims. Select a manual valve in Visual catalog and enter its handwheel dimensions." : "No comparable geometry.";
      return;
    }
    const margin=this.margin.valueAsNumber/this.units.value("displacement",1);
    const unit=this.units.label("displacement");
    summary.textContent="Checking "+ids.length+" items…";
    try {
      const result=await scanRack(layer,ids,id=>rims?.get(id) ?? this.viewer.runPath(id),margin,this.insulated.checked,done=>{
        if(revision!==this.revision) return false;
        summary.textContent="Checking "+done+" / "+ids.length+" items…";
        return true;
      });
      if(!result || revision!==this.revision) return;
      const {findings,omitted}=result;
      const skipped=layer.axes+layer.skipped;
      const count=(n:number,label:string)=>n+" "+label+(n===1?"":"s");
      const scope=[nPipes && count(nPipes-omitted,"pipe"), rims?.size && count(rims.size,"rim")].filter(Boolean).join(" + ");
      summary.textContent=count(findings.length,"pair")+" · "+scope+" × "+count(layer.profiles,"profile")+
        (skipped+omitted ? " · "+(skipped+omitted)+" omitted" : "")+
        (rims && this.valveCount ? " · "+rims.size+"/"+this.valveCount+" valves with rim data" : "");
      if(!layer.profiles || ids.length===omitted) { summary.textContent+=" · No comparable geometry"; return; }
      const fmt=(v:number)=>this.units.fmt("displacement",v)+" "+unit;
      const focus=(item:RackFinding)=>{
        this.selectRun(item.edge);
        this.viewer.resize();
        this.member.value=String(item.member);
        this.inspect(false);
        this.viewer.markDistance(item.hit);
        this.viewer.frameMember([item.hit.a,item.hit.b],item.rimError===undefined ? .44 : .28);
        const view=this.viewer.captureView();
        const detail=item.rimError!==undefined
          ? "Rim gap ≈ "+fmt(item.gap)+" · arc error ≈ "+this.units.fmt("displacement",item.rimError,4)+" "+unit
          : "Steel "+fmt(item.bare)+" · Insulated "+fmt(item.insulated);
        this.note.textContent="E"+item.edge+" / M"+item.member+" · "+detail+
          "\nOriginal · approximate · "+(view.hidden.includes(item.edge)?"element hidden":view.box?"section active":"all profiles");
        this.note.hidden=false;
      };
      const append=(start:number)=>{
        for(const item of findings.slice(start,start+60)) {
          const button=document.createElement("button");
          const rim=item.rimError!==undefined;
          const state=item.rimError!==undefined && Math.abs(item.gap)<=item.rimError+1e-6 ? "Review" : status(item.gap);
          button.dataset.part=rim?"rim":"pipe";
          button.dataset.state=state;
          button.innerHTML='<b>'+(rim?'Rim · ':'')+'E'+item.edge+' / M'+item.member+'</b><span>'+state+'</span><strong>'+fmt(item.gap)+'</strong>';
          button.onclick=()=>{
            list.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed","false");
            button.setAttribute("aria-pressed","true");
            focus(item);
          };
          list.append(button);
        }
        if(start+60<findings.length) {
          const more=document.createElement("button");
          more.textContent="More pairs…";
          more.onclick=()=>{more.remove();append(start+60);};
          list.append(more);
        }
      };
      append(0);
    } catch(err) {
      if(revision===this.revision) summary.textContent=String(err);
    }
  }
  private length(v:number) { return this.units.fmt("length",v)+" "+this.units.label("length"); }
  private measure(save=true) {
    this.clear();
    const a=this.viewer.runPath(+this.a.value);
    const message=el("view-message");
    if(!a || !this.a.value) { message.textContent="Choose a constant-diameter pipe."; return; }
    const pin:Pin={run:+this.a.value};
    const lines=["E"+this.a.value+" · Developed "+this.length(a.length)+" · Bottom Z ≈ "+this.length(Math.min(...a.points.map(p=>p.z))-a.radius)];
    if(this.b.value) {
      const rack=this.b.value==="rack";
      const b=rack ? undefined : this.viewer.runPath(+this.b.value);
      if(this.a.value===this.b.value) { message.textContent="Choose two different runs."; return; }
      const hit=b ? between(a,b) : rack && this.layer?.visible && this.member.value ? this.layer.approach(a,+this.member.value) : undefined;
      if (!hit) { message.textContent="Choose a constant-diameter pipe or visible resolved profile."; return; }
      if(rack) { pin.member=+this.member.value; pin.rack=this.rackKey(pin.member); }
      else pin.other=+this.b.value;
      const {bare,insulated}=clearance(a,hit.distance,b);
      lines.push((rack?"M"+this.member.value+" · Axis to face":"E"+this.b.value+" · Axes")+" ≈ "+this.length(hit.distance));
      const gap=(v:number)=>status(v)+" "+this.units.fmt("displacement",v)+" "+this.units.label("displacement");
      lines.push("Steel "+gap(bare)+" · Insulated "+gap(insulated));
      if(rack) lines.push("Selected profile only · omitted axes "+this.layer!.axes+" · skipped "+this.layer!.skipped);
      this.viewer.markDistance(hit);
    }
    lines.push("Original · swept OD · half adjacent bends · approximate");
    if(save) {
      this.pins=[pin,...this.pins.filter(p=>pinLabel(p)!==pinLabel(pin) || pin.rack!==p.rack)];
      if(!this.storePins()) lines.push("Browser storage unavailable · session only");
    }
    this.note.textContent=lines.join("\n");
    this.note.hidden=false;
    (el("view-tools") as HTMLDetailsElement).open=false;
  }
}
