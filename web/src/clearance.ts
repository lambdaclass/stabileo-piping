import {scanPiping,pipingItems,type PipingReview,type PipingItem} from "./piping-scan.ts";
import {envelopeParts} from "./catalog.ts";
import type {Envelope} from "./envelopes.ts";
import {arcDeviation,findingState,type RackReview} from "./rack-report.ts";
import {signature} from "./view-signature.ts";
import {scanRack,type RackFinding} from "./rack-scan.ts";
import type { PipingViewer3D } from "./viewer3d.ts";
import type { StructuralLayer } from "./structure.ts";
import type { Units } from "./units.ts";
import type { PipingNetwork, SelectionTarget } from "./types.ts";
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
  private compact=el("rack-compact") as HTMLButtonElement;
  private report=el("rack-report") as HTMLButtonElement;
  private issues=el("rack-issues") as HTMLInputElement;
  private volumes:Envelope[]=[];
  private active?:Envelope;
  private second?:Envelope;
  private rimEdge?:number;
  private secondRim?:number;
  private network?:PipingNetwork;
  private joints=el("include-joints") as HTMLInputElement;
  private outlines=el("rack-outlines") as HTMLInputElement;
  private drawVolumes() {
    const rim=this.rimEdge!==undefined;
    el("rack-volumes").hidden=!rim && !this.volumes.length && this.scope.value!=="volumes";
    this.outlines.closest("label")!.hidden=!this.volumes.length;
    const second=el("piping-edit-second");
    second.hidden=!this.second && this.secondRim===undefined;
    el("rack-edit").textContent=!second.hidden?"Edit A…":rim?"Edit handwheel…":"Edit dimensions…";
    const describe=(v?:Envelope)=>v ? "Edit "+envelopeParts[v.spec.part]+" "+(v.spec.anchor==="node"?"N":"E")+v.spec.id : "Edit dimensions";
    el("rack-edit").title=rim?"Edit handwheel":describe(this.active);
    second.title=this.secondRim!==undefined ? "Edit handwheel E"+this.secondRim : describe(this.second);
    this.viewer.showEnvelopes(this.outlines.checked ? this.volumes : [],this.active,this.second);
  }
  private resetVolumes() {
    delete this.review.dataset.compact;
    this.compact.disabled=true;
    this.compact.onclick=null;
    for(const key of ["rack-prev","rack-next","rack-expand"]) el(key).onclick=null;
    el("rack-current").textContent="";
    this.report.disabled=true;
    this.report.onclick=null;
    el("rack-filter").hidden=true;
    this.issues.onchange=null;
    this.volumes=[];
    this.active=this.second=undefined;
    this.rimEdge=this.secondRim=undefined;
    this.drawVolumes();
    el("rack-volumes").hidden=true;
  }
  private scope=select("rack-scope");
  private insulated=el("rack-insulated") as HTMLInputElement;
  private member=select("rack-member");
  private a=select("path-a");
  private b=select("path-b");
  private note=el("path-note");
  constructor(private viewer:PipingViewer3D,private units:Units,private selectRun:(target:SelectionTarget)=>void,
    private exportReport:(scan:RackReview,layer:StructuralLayer)=>void,
    private exportPiping:(scan:PipingReview)=>void) {
    this.outlines.onchange=()=>this.drawVolumes();
    const edit=(volume?:Envelope,rim?:number)=>{
      if(rim!==undefined) {
        this.selectRun({kind:"edge",id:rim});
        el("project-catalog").click();
        document.querySelector<HTMLButtonElement>('#catalog-editor [data-section="valves"]')?.click();
        return;
      }
      const part=volume?.spec.part;
      if(volume) this.selectRun({kind:volume.spec.anchor,id:volume.spec.id});
      el("project-catalog").click();
      document.querySelector<HTMLButtonElement>('#catalog-editor [data-section="envelopes"]')?.click();
      const select=document.querySelector<HTMLSelectElement>('#catalog-editor [name=part]');
      if(part && select) { select.value=part; select.dispatchEvent(new Event("change")); }
    };
    el("rack-edit").onclick=()=>edit(this.active,this.rimEdge);
    el("piping-edit-second").onclick=()=>edit(this.second,this.secondRim);
    this.member.onchange=()=>this.inspect(true);
    const rackBasis=el("clearance-basis").textContent;
    const open=(piping:boolean)=>{
      this.review.toggleAttribute("data-piping",piping);
      const title=piping ? "Piping clearances" : "Rack clearances";
      el("clearance-title").textContent=title;
      this.review.setAttribute("aria-label",title);
      el("joint-filter").hidden=!piping;
      el("clearance-basis").textContent=piping
        ? "Original model including hidden items. Check joint exclusions. Clear indicates a positive gap. Verify project limits."
        : rackBasis;
      (el("view-tools") as HTMLDetailsElement).open=false;
      this.review.hidden=false;
      void this.scan();
    };
    el("rack-check").onclick=()=>open(false);
    el("piping-check").onclick=()=>open(true);
    el("rack-close").onclick=el("rack-stop").onclick=()=>this.clear();
    el("rack-run").onclick=()=>void this.scan();
    this.joints.onchange=this.scope.onchange=this.margin.oninput=this.insulated.onchange=()=>{
      this.insulated.disabled=["rims","volumes"].includes(this.scope.value);
      this.resetVolumes();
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
    this.resetVolumes();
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
    this.network=network;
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
    this.resetVolumes();
    if(this.review.hasAttribute("data-piping")) return this.scanNetwork(revision);
    if(!layer?.visible) { summary.textContent="Show a structural reference first."; return; }
    const includeRims=["all","rims"].includes(this.scope.value);
    const rims=includeRims ? this.viewer.rackRims() : undefined;
    const includePipes=["all","pipes"].includes(this.scope.value);
    const ids=includePipes ? Array.from(this.a.options,o=>Number(o.value)) : [];
    const nPipes=ids.length;
    if(rims) for(const edge of rims.keys()) ids.push(edge);
    const margin=this.margin.valueAsNumber/this.units.value("displacement",1);
    const unit=this.units.label("displacement");
    try {
      if(["all","volumes"].includes(this.scope.value)) this.volumes=this.viewer.rackEnvelopes();
      const total=ids.length+this.volumes.length;
      el("rack-volumes").hidden=!this.volumes.length && this.scope.value!=="volumes";
      if(!total) {
        summary.textContent=this.scope.value==="rims" ? "No dimensioned rims. Select a manual valve in Visual catalog and enter its handwheel dimensions."
          : this.scope.value==="volumes" ? "No component envelopes. Use Edit dimensions to add one." : "No comparable geometry.";
        return;
      }
      summary.textContent="Checking "+total+" items…";
      const omittedPipes:number[]=[];
      const insulation=includePipes && this.insulated.checked;
      const result=await scanRack(layer,ids,id=>{
        const path=rims?.get(id) ?? this.viewer.runPath(id);
        if(!path) omittedPipes.push(id);
        return path;
      },margin,insulation,done=>{
        if(revision!==this.revision) return false;
        summary.textContent="Checking "+done+" / "+total+" items…";
        return true;
      },this.volumes);
      if(!result || revision!==this.revision) return;
      const {findings,omitted}=result;
      const skipped=layer.axes+layer.skipped;
      const count=(n:number,label:string)=>n+" "+label+(n===1?"":"s");
      const scope=[nPipes && count(nPipes-omitted,"pipe"), rims?.size && count(rims.size,"rim"),this.volumes.length && count(this.volumes.length,"envelope")].filter(Boolean).join(" + ");
      summary.textContent=count(findings.length,"pair")+" · "+scope+" × "+count(layer.profiles,"profile")+
        (skipped+omitted ? " · "+(skipped+omitted)+" omitted" : "")+
        (rims && this.valveCount ? " · "+rims.size+"/"+this.valveCount+" valves with rim data" : "");
      if(!layer.profiles || total===omitted) { summary.textContent+=" · No comparable geometry"; return; }
      const excluded=new Set(omittedPipes);
      const scan={scope:this.scope.value,marginM:margin,insulation,omittedPipes,
        pipes:ids.slice(0,nPipes).filter(id=>!excluded.has(id)),rims:Array.from(rims?.keys() ?? []),findings};
      this.report.disabled=false;
      this.report.onclick=()=>{ if(this.revision===revision) this.exportReport(scan,layer); };
      const fmt=(v:number)=>this.units.fmt("displacement",v)+" "+unit;
      const target=(item:RackFinding)=>item.edge!==undefined ? "E"+item.edge : "N"+item.volume!.spec.id;
      this.present(findings,findingState,item=>{
        const rim=item.rimError!==undefined;
        const prefix=item.volume ? envelopeParts[item.volume.spec.part]+" · " : rim ? "Rim · " : "";
        return {part:item.volume?.spec.part ?? (rim?"rim":"pipe"),labels:[prefix+target(item)+" / M"+item.member],
          value:item.overlap ? "—" : fmt(item.gap)};
      },(item,current,total)=>{
        const name=item.volume ? envelopeParts[item.volume.spec.part] : item.rimError!==undefined ? "Rim" : "Pipe";
        const compact=this.review.dataset.compact==="true";
        const brief=el("rack-current");
        brief.textContent=(current+1)+"/"+total+" · "+name+" "+target(item)+" / M"+item.member+
          " · "+(item.overlap ? "Overlap" : fmt(item.gap));
        brief.dataset.state=findingState(item);
        if(findingState(item)==="Review") brief.textContent+=" · Review";
        this.selectRun(item.edge!==undefined ? {kind:"edge",id:item.edge} : {kind:"node",id:item.volume!.spec.id});
        this.active=item.volume;
        this.rimEdge=item.rimError!==undefined ? item.edge : undefined;
        this.drawVolumes();
        this.viewer.resize();
        this.member.value=String(item.member);
        this.inspect(false);
        this.viewer.markDistance(item.hit);
        const margin=item.volume ? .31 : item.rimError===undefined ? .44 : .28;
        this.viewer.frameMember([item.hit.a,item.hit.b],margin,compact?0:this.review.offsetWidth+12);
        const view=this.viewer.captureView();
        const detail=item.volume
          ? envelopeParts[item.volume.spec.part]+" · "+(item.overlap ? "Envelope overlap" : "Gap ≈ "+fmt(item.gap))
          : item.rimError!==undefined
          ? "Rim gap ≈ "+fmt(item.gap)
          : "Steel "+fmt(item.bare)+" · Insulated "+fmt(item.insulated);
        const v=item.volume?.spec;
        const size=v ? (v.shape==="box" ? v.sizeM.map(n=>this.units.fmt("displacement",n,1)).join(" × ")+" "+unit
          : "Ø"+fmt(v.diameterM)+" × "+fmt(v.lengthM)) : "";
        this.note.textContent=target(item)+" / M"+item.member+" · "+detail+
          (arcDeviation(item) ? " · arc error ≈ "+this.units.fmt("displacement",arcDeviation(item),4)+" "+unit : "")+(size?" · "+size:"")+
          "\nOriginal · approximate · "+(item.edge!==undefined && view.hidden.includes(item.edge)?"element hidden":view.box?"section active":"all profiles");
        this.note.hidden=false;
      });
    } catch(err) {
      if(revision===this.revision) summary.textContent=String(err);
    }
  }
  private present<T>(findings:T[],stateOf:(item:T)=>string,
    describe:(item:T)=>{part:string;labels:string[];value:string},
    show:(item:T,current:number,total:number)=>void) {
    const list=el("rack-pairs");
    const flagged=findings.filter(item=>stateOf(item)!=="Clear");
    let current=-1;
    let rows=findings;
    const focus=(item:T)=>{
      current=rows.indexOf(item);
      show(item,current,rows.length);
    };
    const step=(delta:number)=>{
      if(rows.length) focus(rows[(current+delta+rows.length)%rows.length]);
    };
    this.compact.onclick=()=>{
      this.review.dataset.compact="true";
      step(current<0?1:0);
      el("rack-next").focus();
    };
    el("rack-prev").onclick=()=>step(-1);
    el("rack-next").onclick=()=>step(1);
    el("rack-expand").onclick=()=>{
      delete this.review.dataset.compact;
      if(current<0) return;
      while(list.children.length<=current+1) {
        const more=list.querySelector<HTMLButtonElement>("[data-more]");
        if(!more) break;
        more.click();
      }
      const button=list.children[current] as HTMLButtonElement;
      button.click();
      button.focus({preventScroll:true});
      button.scrollIntoView({block:"nearest"});
    };
    const append=(start:number)=>{
      for(const item of rows.slice(start,start+60)) {
        const button=document.createElement("button");
        const {part,labels,value}=describe(item);
        button.dataset.part=part;
        button.dataset.state=stateOf(item);
        const label=document.createElement("b"), verdict=document.createElement("span"), amount=document.createElement("strong");
        if(labels.length===1) label.textContent=labels[0];
        else for(const [index,text] of labels.entries()) {
          const line=document.createElement("span");
          line.textContent=(index===0?"A · ":"B · ")+text;
          label.append(line);
        }
        verdict.textContent=stateOf(item);
        amount.textContent=value;
        button.append(label,verdict,amount);
        button.onclick=()=>{
          list.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed","false");
          button.setAttribute("aria-pressed","true");
          focus(item);
        };
        list.append(button);
      }
      if(start+60<rows.length) {
        const more=document.createElement("button");
        more.dataset.more="";
        more.textContent="More pairs…";
        more.onclick=()=>{more.remove();append(start+60);};
        list.append(more);
      }
    };
    el("rack-filter").hidden=!findings.length;
    this.issues.checked=false;
    const filter=()=>{
      rows=this.issues.checked ? flagged : findings;
      current=-1;
      this.compact.disabled=!rows.length;
      el("rack-total").textContent=rows.length+" / "+findings.length;
      list.replaceChildren();
      this.active=this.second=undefined;
      this.rimEdge=this.secondRim=undefined;
      this.viewer.markDistance();
      this.note.hidden=true;
      this.drawVolumes();
      append(0);
    };
    this.issues.onchange=filter;
    filter();
  }
  private async scanNetwork(revision:number) {
    const net=this.network;
    if(!net) return;
    const summary=el("rack-count");
    const scope=this.scope.value;
    const settings={scope,insulation:!this.insulated.disabled && this.insulated.checked,
      includeJoints:this.joints.checked,marginM:this.margin.valueAsNumber/this.units.value("displacement",1)};
    try {
      if(scope==="all" || scope==="volumes") this.volumes=this.viewer.rackEnvelopes();
      el("rack-volumes").hidden=!this.volumes.length && scope!=="volumes";
      const {items,omittedPipes}=pipingItems(net,scope,id=>this.viewer.runPath(id),this.viewer.rackRims(),this.volumes);
      if(items.length<2) {
        summary.textContent="Need two comparable items. Check the scope and declared dimensions.";
        return;
      }
      summary.textContent="Checking "+items.length+" items…";
      const result=await scanPiping(net,items,settings,done=>{
        if(revision!==this.revision) return false;
        summary.textContent="Checking "+done+" / "+items.length+" items…";
        return true;
      });
      if(!result || revision!==this.revision) return;
      const {findings,excluded}=result;
      const skipped=excluded.sameAnchor+excluded.connectedPipes;
      const covered=new Set(items.filter(i=>i.target.kind==="edge").map(i=>i.target.id));
      const missing=net.edges.length-covered.size;
      summary.textContent=findings.length+" pairs · "+items.length+" items"+
        (skipped?" · "+skipped+" joint candidates skipped":"")+
        (missing?" · "+missing+" edges outside scope or without geometry":"");
      this.report.disabled=false;
      this.report.onclick=()=>{ if(this.revision===revision) this.exportPiping({...result,omittedPipes}); };
      const fmt=(value:number)=>this.units.fmt("displacement",value)+" "+this.units.label("displacement");
      const label=(item:PipingItem)=>{
        const name=item.volume ? envelopeParts[item.volume.spec.part] : item.part==="rim" ? "Rim" : "Pipe";
        return name+" "+(item.target.kind==="node"?"N":"E")+item.target.id;
      };
      this.present(findings,item=>item.state,item=>({
        part:items[item.i].part,labels:[label(items[item.i]),label(items[item.j])],
        value:item.overlap?"—":fmt(item.gap)
      }),(item,current,total)=>{
        const a=items[item.i],b=items[item.j],name=label(a)+" / "+label(b);
        const brief=el("rack-current");
        brief.textContent=(current+1)+"/"+total+" · "+name+" · "+item.state+(item.overlap?"":" "+fmt(item.gap));
        brief.dataset.state=item.state;
        // A pipe has no catalog editor. Offer a single handwheel action for pipe/rim.
        this.active=a.volume;
        this.second=b.volume;
        this.rimEdge=a.part==="rim" ? a.target.id : !a.volume && b.part==="rim" ? b.target.id : undefined;
        this.secondRim=b.part==="rim" && (a.volume || a.part==="rim") ? b.target.id : undefined;
        this.selectRun(a.target);
        this.drawVolumes();
        this.viewer.resize();
        this.viewer.markDistance(item.hit,[a.path,b.path]);
        this.viewer.frameMember([item.hit.a,item.hit.b],.42,this.review.dataset.compact?0:this.review.offsetWidth+12);
        const view=this.viewer.captureView();
        const hidden=[a,b].some(x=>x.target.kind==="edge" && view.hidden.includes(x.target.id));
        const detail=item.overlap?"Envelope overlap":item.insulated!==item.bare
          ? "Bare "+fmt(item.bare)+" · Insulated "+fmt(item.insulated) : "Gap ≈ "+fmt(item.gap);
        this.note.textContent=name+" · "+detail+"\nOriginal · "+item.state+
          (item.joint?" · Check intended joint":"")+(hidden?" · element hidden":"")+(view.box?" · section active":"");
        this.note.hidden=false;
      });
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
      const profileError=rack?this.layer!.profileError(+this.member.value):0;
      const gap=(v:number)=>(profileError && Math.abs(v)<=profileError+1e-6 ? "Review" : status(v))+" "+this.units.fmt("displacement",v)+" "+this.units.label("displacement");
      lines.push("Steel "+gap(bare)+" · Insulated "+gap(insulated));
      if(profileError) lines.push("Profile arc error ≈ "+this.units.fmt("displacement",profileError,4)+" "+this.units.label("displacement"));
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
