import {engine} from "./engine.ts";
import {StructuralLayer, type StructuralPreview} from "./structure.ts";
import {routeRack, type RouteRack} from "./bypass-rack.ts";
import type {PipingNetwork} from "./types.ts";
import type {BypassOptions} from "./bypass.ts";
import {fingerprint} from "./offline/snapshot.ts";
import {parseRouteStudy,type RouteStudy} from "./bypass-structure.ts";
import type {RouteRow,StationSearch} from "./bypass.worker.ts";
import {checkProfilePreviews,compareProfiles,same} from "./bypass-profiles.ts";
import {pairRoutes} from "./bypass-pairs.ts";

export type SourceRack=()=>{model:string;preview:StructuralPreview}|undefined;
interface Search {version:string; rows:RouteRow[]; searches:StationSearch[]; rejected:string[]}
interface Base {
  net:PipingNetwork;
  ids:number[];
  rack:RouteRack;
  study:RouteStudy;
  studyName:string;
  options:BypassOptions;
  requestedSchedules:string[];
  data:Search;
}
type Download=(name:string,text:string,mime:string)=>void;

function limit(row?:RouteRow) {
  if (!row) return "—";
  const check=row.rackCheck;
  if (!check || check.status==="unavailable") return "Unavailable";
  const c=check.critical;
  const pct=100*c.ratio;
  const label=pct.toFixed(2);
  const sign=label==="100.00" && pct!==100 ? (pct>100?">":"<") : "";
  const lift=check.lifted.map(id=>"N"+id).join(", ");
  return sign+label+"% · M"+c.member+(lift?" · Lift "+lift:"");
}

function display(host:HTMLElement, a:Search, b:Search, pairs:ReturnType<typeof pairRoutes>, wall:string) {
  const summary=document.createElement("strong");
  const both=pairs.filter(p=>p.a!==undefined && p.b!==undefined).length;
  summary.textContent=both+" shared layouts including original · "+(a.rows.length-both)+" only A · "+
    (b.rows.length-both)+" only B";
  const control=document.createElement("select");
  control.setAttribute("aria-label","Layouts to show");
  for (const name of ["All layouts","Pipe pass","Only A or B"]) control.add(new Option(name));
  const table=document.createElement("table");
  table.setAttribute("aria-label","Pipe layouts by rack profile");
  table.innerHTML="<thead><tr><th>Route · DN · Sch</th><th>New rests</th><th>Pipe</th><th>A gap mm</th><th>B gap mm</th><th>A limit</th><th>B limit</th></tr></thead>";
  const body=table.createTBody();
  const gap=(r?:RouteRow)=>r?.sites.length?r.sites.map(s=>(s.gapM*1000).toFixed(2)).join(" / "):"—";
  for (const pair of pairs) {
    const x=pair.a===undefined?undefined:a.rows[pair.a], y=pair.b===undefined?undefined:b.rows[pair.b];
    const r=(x??y)!;
    const tr=body.insertRow();
    tr.dataset.pipe=r.result.status;
    tr.dataset.shared=String(!!x && !!y);
    const fields=[r.direction?r.direction+" · "+r.dn+" · "+(r.schedule??wall):"Original",
      r.sites.map(s=>"M"+s.member).join(" + ")||"None",r.result.status,gap(x),gap(y),limit(x),limit(y)];
    fields.forEach((text,i)=>{
      const cell=tr.insertCell();
      cell.textContent=text;
      if (i===2) cell.dataset.state=text;
      if (i<5) return;
      const check=(i===5?x:y)?.rackCheck;
      if (!check) return;
      cell.dataset.state=check.status;
      if (check.status==="unavailable") cell.title=check.reason;
      else {
        const c=check.critical;
        cell.title=[c.condition,c.label,c.combination,c.criterion,c.side+" at "+c.stationM+" m"].join(" · ");
      }
    });
  }
  const wrap=document.createElement("div");
  wrap.className="bp-profile-rows";
  wrap.append(table);
  const scope=document.createElement("div");
  scope.className="bp-profile-actions";
  const counter=document.createElement("span");
  counter.textContent=pairs.length+" shown";
  scope.append(summary,counter,control);
  control.onchange=()=>{
    let count=0;
    for(const tr of body.rows) {
      tr.hidden=(control.selectedIndex===1 && tr.dataset.pipe!=="pass") ||
        (control.selectedIndex===2 && tr.dataset.shared!=="false");
      if(!tr.hidden) count++;
    }
    counter.textContent=count+" shown";
    wrap.scrollTop=0;
  };
  const note=document.createElement("p");
  note.textContent="Gap from jacket or bare pipe to each beam. A dash in a limit column means the layout was not found on that rack. "+
    "Linear endpoint screen only. Check loads, section properties, member limits, connections and stability separately. Use the JSON study loads. Check rack weight separately. No steel pricing or design verdict.";
  const detail=document.createElement("details");
  const caption=document.createElement("summary");
  const sampled=[a,b].some(batch=>batch.searches.some(s=>s.considered.length<s.distinct.length));
  caption.textContent=(sampled?"Sampled stations · ":"")+"Search notes · A "+a.rejected.length+" · B "+b.rejected.length;
  detail.append(caption);
  for(const [side,batch] of [["A",a],["B",b]] as const) for(const message of batch.rejected) {
    const row=document.createElement("div");
    row.textContent=side+" · "+message;
    detail.append(row);
  }
  host.replaceChildren(scope,wrap,note,detail);
}

// The second search owns a separate worker and never enters the editable
// route list. Cancel, project replacement and any baseline edit retire it.
export function profileStudy(host:HTMLElement,source:SourceRack,valid:()=>boolean,
    setComparing:(active:boolean)=>void,download:Download,wall:string) {
  host.innerHTML=`<div class="bp-profile-actions">
    <button type="button" class="btn btn-xs" data-other>Compare rack profiles…</button>
    <input type="file" accept=".txt,.json" multiple hidden>
    <span>Choose a second rack TXT and study JSON together.</span>
    <button type="button" class="btn btn-xs" data-out hidden>Comparison JSON</button>
    <button type="button" class="btn btn-xs" data-back hidden>Return to A</button>
    </div><div aria-live="polite"></div><div class="bp-profile-report"></div>`;
  const field=host.querySelector("input")!;
  const other=host.querySelector<HTMLButtonElement>("[data-other]")!;
  const back=host.querySelector<HTMLButtonElement>("[data-back]")!;
  const out=host.querySelector<HTMLButtonElement>("[data-out]")!;
  const status=host.querySelector<HTMLElement>("[aria-live]")!;
  const results=host.querySelector<HTMLElement>(".bp-profile-report")!;
  let token=0, job:Worker|undefined;
  function reset() {
    ++token;
    job?.terminate();
    job=undefined;
    out.hidden=back.hidden=true;
    out.onclick=null;
    status.textContent="";
    results.replaceChildren();
    setComparing(false);
  }
  function clear(){
    reset();
    field.onchange=null;
    host.hidden=true;
  }
  back.onclick=()=>{if(valid()) reset();};
  other.onclick=()=>{if(valid()) field.click();};
  function bind(base:Base) {
    const original=source();
    if (!original) return;
    host.hidden=false;
    field.onchange=async()=>{
      const files=[...field.files??[]];
      if(!files.length || !valid()) return;
      field.value="";
      reset();
      setComparing(true);
      const id=token;
      const current=()=>id===token && valid();
      back.hidden=false;
      const fail=(e:unknown)=>{
        if(!current()) return;
        job?.terminate(); job=undefined;
        results.replaceChildren();
        status.textContent=String(e);
      };
      try {
        const txt=files.find(f=>/\.txt$/i.test(f.name)), json=files.find(f=>/\.json$/i.test(f.name));
        if(files.length!==2 || !txt || !json || files.some(f=>f.size>4*1024*1024))
          throw Error("Choose one rack TXT and one study JSON, each at most 4 MiB.");
        status.textContent="Checking both rack models…";
        const [model,studyText]=await Promise.all([txt.text(),json.text()]);
        if(!current()) return;
        const preview=engine.structuralPreview(model);
        const layer=new StructuralLayer(preview);
        let rack:RouteRack;
        try {rack=routeRack(layer,txt.name);} finally {layer.dispose();}
        const study=parseRouteStudy(studyText,rack);
        const changes=compareProfiles(base.rack,base.study,rack,study);
        checkProfilePreviews(original.preview,preview,changes);
        const [aHash,bHash]=await Promise.all([fingerprint(original.model),fingerprint(model)]);
        if(!current()) return;
        const loads=(s:RouteStudy)=>(s.frame as {loads?:unknown}).loads;
        const frameLoadsChanged=!same(loads(base.study),loads(study));
        const limitRecordsChanged=!same(base.study.memberScreen.limits,study.memberScreen.limits);
        const options={...base.options,rack};
        const worker=new Worker(new URL("./bypass.worker.ts",import.meta.url),{type:"module"});
        job=worker;
        status.textContent="Solving B · "+txt.name;
        worker.onerror=()=>fail("Second rack study failed.");
        worker.onmessage=({data})=>{
          if(!current() || job!==worker) return;
          if(data.progress){status.textContent="B · "+data.progress;return;}
          worker.terminate(); job=undefined;
          try {
            if(data.error) throw Error(data.error);
            if(base.data.version!==data.version) throw Error("Engine changed. Rerun both studies.");
            const pairs=pairRoutes(base.data.rows,data.rows);
            status.textContent="A "+base.rack.name+" → B "+txt.name+" · "+
              changes.map(c=>"M"+c.member+" "+(1000*c.heightA).toFixed(1)+" → "+(1000*c.heightB).toFixed(1)+" mm").join(" · ");
            if(frameLoadsChanged || limitRecordsChanged)
              status.textContent+=" · Review differences in "+[frameLoadsChanged?"frame loads":"",limitRecordsChanged?"member limit records":""].filter(Boolean).join(" and ")+".";
            display(results,base.data,data,pairs,wall);
            const report={format:"piping-rack-layouts/1",designVerdict:null,ids:base.ids,
              scope:"Linear endpoints. Check profile properties, loads, limits and stability independently. No steel pricing.",
              lengthUnit:"m",actions:["kN","kN·m"],requestedSchedules:base.requestedSchedules,changes,frameLoadsChanged,limitRecordsChanged,
              a:{rackSha256:aHash,options:base.options,studyName:base.studyName,study:base.study,...base.data},
              b:{rackSha256:bHash,options,studyName:json.name,study,...data},pairs,
              pairIndex:"Zero-based positions in a.rows and b.rows. An absent side has no matching pipe proposal."};
            out.hidden=false;
            out.onclick=()=>{
              if(!current()) return;
              try {download("rack-layouts.json",JSON.stringify(report,null,2),"application/json");}
              catch {status.textContent="Cannot export this comparison. Try fewer alternatives.";}
            };
          } catch(e){fail(e);}
        };
        worker.postMessage({net:base.net,ids:base.ids,options,requestedSchedules:base.requestedSchedules,study});
      } catch(e){fail(e);}
    };
  }
  return {bind,clear};
}
