import {profileStudy,type SourceRack} from "./bypass-profile-view.ts";
import { sizedBypass } from "./bypass-reducers.ts";
import { obstacleSections } from "./bypass-sections.ts";
import { checkRules,readMembers,type RouteRack,type RackSeat,type StationRules } from "./bypass-rack.ts";
import { bypass, corridor, type Bypass, type BypassOptions } from "./bypass.ts";
import type { RouteRow,StationSearch } from "./bypass.worker.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";
import { parseRouteStudy, type RouteStudy, type RackCheck } from "./bypass-structure.ts";
import { externalEnds,tieInBreakEven,comparePrice,eligible,routePrice,priceWindow,beamAlternatives,rankedUsd } from "./bypass-cost.ts";
import { DEFAULT_CONSTRAINTS,STANDARD_DNS,STANDARD_SCHEDULES } from "./types.ts";
import { fingerprint } from "./offline/snapshot.ts";
import type { ImportNotes } from "./history.ts";
import "./bypass.css";

const fmt = (v: number, digits = 3) => String(+v.toFixed(digits));
const money = (v?: number) => v === undefined ? "—" : v.toLocaleString("en-US",{maximumFractionDigits:2,minimumFractionDigits:2});

function utilization(r: RackCheck | undefined) {
  if (!r || r.status==="unavailable") return "Unavailable";
  const x=r.critical.ratio;
  const pct=(100*x).toFixed(1);
  const sign=pct==="100.0" && x!==1 ? (x>1?">":"<") : "";
  return sign+pct+"%"+(r.status==="lifted"?" · Lift":"");
}

function demand(check:Exclude<RackCheck,{status:"unavailable"}>) {
  const c=check.critical;
  const limits=check.reviews.find(r=>r.conditionId===c.condition)!.memberScreen!.inputs.limits.find(l=>l.members.includes(c.member))!;
  const [n,vy,vz,t,my,mz]=c.actions;
  if (c.criterion==="axialBending")
    return "N "+fmt(n)+" kN · My "+fmt(my)+" · Mz "+fmt(mz)+" kN·m";
  const [v,limit]=c.criterion==="shearY"?[vy,limits.shearYKn]:c.criterion==="shearZ"?[vz,limits.shearZKn]:[t,limits.torsionKnm];
  return fmt(Math.abs(v))+" / "+fmt(limit)+(c.criterion==="torsion"?" kN·m":" kN");
}

function drawing(svg: SVGSVGElement, net: PipingNetwork, original: Vec3[], draft: Bypass | undefined, view: string,rack?: RouteRack,lifted:number[]=[],rules?:StationRules) {
  const route = draft?.path ?? original;
  const project = ([x,y,z]:Vec3) => view === "XY" ? [x,-y] : view === "XZ" ? [x,-z] :
    view === "YZ" ? [y,-z] : [(x-y)*0.866,(x+y)*0.45-z];
  const all = [...route,...original].map(project);
  const lo = [0,1].map(i=>Math.min(...all.map(p=>p[i])));
  const hi = [0,1].map(i=>Math.max(...all.map(p=>p[i])));
  const scale = Math.min(680 / Math.max(hi[0]-lo[0],0.1), 162 / Math.max(hi[1]-lo[1],0.1));
  const xy = (p:Vec3) => project(p).map((v,i)=> (i ? 110 : 400) + (v-(lo[i]+hi[i])/2)*scale);
  // Only numeric coordinates are interpolated. Clip distant obstacles to the view.
  const bits: string[] = [];
  const bounds = [0,1,2].map(i=>[Math.min(...route.map(p=>p[i])),Math.max(...route.map(p=>p[i]))]);
  for (const {min,max} of net.obstacles) {
    if (bounds.some(([a,b],i)=>max[i]<a-1 || min[i]>b+1)) continue;
    const points = Array.from({length:8},(_,n)=>xy([0,1,2].map(i=>n&(1<<i)?max[i]:min[i]) as Vec3));
    for (const face of [[0,1,3,2],[0,2,6,4],[4,5,7,6],[1,3,7,5]]) {
      bits.push('<polygon points="'+face.map(i=>points[i].join(",")).join(" ")+'" />');
    }
  }
  if (rack) for (const beam of rack.beams) {
    if (bounds.some(([a,b],i)=>Math.max(beam.a[i],beam.b[i])<a-1 || Math.min(beam.a[i],beam.b[i])>b+1)) continue;
    const [a,b]=[beam.a,beam.b].map(xy);
    const mark=rules?.required.includes(beam.id)?"bp-required":rules?.excluded.includes(beam.id)?"bp-excluded":"";
    bits.push('<path class="bp-beam '+mark+'" d="M'+a+' L'+b+'"/>');
    if (view==="XY" && Math.abs(a[0]-b[0])<0.01 && Math.abs(a[1]-b[1])>28) {
      const y=Math.min(213,Math.max(20,Math.max(a[1],b[1])-6));
      bits.push('<text class="bp-member '+mark+'" x="'+(a[0]+20)+'" y="'+y+'">M'+beam.id+'</text>');
    }
  }
  if (draft) bits.push('<polyline points="'+original.map(xy).join(" ")+'" />');
  const pts = route.map(xy);
  const line = "M"+(draft ? draft.curve.map(xy) : pts).join(" L");
  bits.push('<path class="bp-halo" d="'+line+'"/><path d="'+line+'"/>');
  for (const [i,p] of pts.entries()) {
    const end = i === 0 || i === pts.length-1;
    const rest = draft?.supports.find(id=>draft.network.nodes.find(n=>n.id===id)?.position===route[i]);
    if (draft?.reducers && (i===1 || i===pts.length-2)) {
      const node=draft.reducers.nodes[i===1?0:1];
      bits.push('<path class="bp-reducer" d="M'+p+' m0 -8 l8 8 -8 8 -8 -8 Z"><title>Reducer N'+node+'</title></path>');
    }
    if (draft && !end && !rest) continue;
    bits.push('<circle cx="'+p[0]+'" cy="'+p[1]+'" r="'+(end ? 5 : 3)+'"/>');
    if (rest && lifted.includes(rest)) {
      const y=p[1]>26?p[1]-14:p[1]+33;
      bits.push('<path class="bp-rest bp-lift" d="M'+p+' m0 5 l-9 15 h18 Z"/>');
      bits.push('<text class="bp-lift" x="'+p[0]+'" y="'+y+'">N'+rest+' · Lift</text>');
    } else if (rest) bits.push('<path class="bp-rest" d="M'+p+' l-9 15 h18 Z"/>');
    if (end) {
      const same=Math.hypot(pts[0][0]-pts.at(-1)![0],pts[0][1]-pts.at(-1)![1])<30;
      const neighbor=pts[i===0?1:i-1];
      const labelY=p[1]+(neighbor[1]<p[1]?20:-12);
      if (!same || i===0) bits.push('<text class="bp-end" x="'+p[0]+'" y="'+labelY+'">'+(same?"IN / OUT":i===0?"IN":"OUT")+'</text>');
    }
  }
  if (draft?.closest) {
    const {point,target}=draft.closest;
    bits.push('<path class="bp-measure" d="M'+xy(point)+' L'+xy(target)+'"/>');
  }
  svg.innerHTML = bits.join("");
}

export function openBypass(net:PipingNetwork, ids:number[], notes: ImportNotes, current:()=>PipingNetwork|undefined,
  apply:(n:PipingNetwork,seats?:RackSeat[])=>void, download:(name:string,text:string,mime:string)=>void, readRack:()=>RouteRack|undefined, source:SourceRack=()=>undefined) {
  const dialog = document.createElement("dialog");
  dialog.id = "bypass";
  dialog.className = "modal-card";
  dialog.setAttribute("aria-labelledby","bp-title");
  dialog.innerHTML = `
    <header class="modal-head"><h2 id="bp-title">Reroute selected pipes</h2><span id="bp-ids"></span>
      <button class="icon-close" aria-label="Close reroute">×</button></header>
    <div class="modal-body">
      <form>
        <label class="field">Min. offset · m<input type="number" min="0.001" step="any" required value="1"></label>
        <label class="field">Clearance · mm<input type="number" min="50" step="any" required value="50"></label>
        <label class="field">Max. new rests · 0–4<input id="bp-count" type="number" min="0" max="4" step="1" value="2" required></label>
        <button class="btn" type="submit">Compare routes</button>
        <div class="bp-rack" hidden>
          <strong id="bp-rack-name"></strong>
          <button type="button" class="btn btn-xs" id="bp-load" title="Load frame, existing attachments and project member limits in plant coordinates">Load rack study…</button>
          <button type="button" class="btn btn-xs" id="bp-remove" hidden>Remove study</button>
          <label>Max. gap above beam · mm <input type="number" min="0" step="any" value="250" required></label>
        </div>
        <div id="bp-stations" hidden>
          <label>Station limit <input id="bp-limit" type="number" min="4" max="8" step="1" value="6" required></label>
          <label>Require rests on <input id="bp-required" type="text" placeholder="e.g. M7, M8" autocomplete="off"></label>
          <label>Keep clear of rests <input id="bp-excluded" type="text" placeholder="Beam IDs" autocomplete="off"></label>
          <button class="btn btn-xs" type="button" id="bp-reset">Reset beams</button>
        </div>
        <label class="bp-spatial" title="Straight chains only. Try both orders of two perpendicular offsets."><input id="bp-spatial" type="checkbox"> Two-axis detours <small>6 elbows</small></label>
        <div id="bp-sizes" role="group" aria-label="Nominal diameters"><strong>Compare DN</strong></div>
        <div class="bp-price">
          <div id="bp-walls" role="group" aria-label="Additional schedules"><strong>Also try Sch</strong></div>
          <label>Extra shoe · USD/rest <input type="number" min="0" required value="0" step="any" id="bp-shoe"></label>
          <label>Extra steel · USD/rest <input type="number" min="0" required value="0" step="any" id="bp-steel"></label>
        </div>
        <div id="bp-ties" class="bp-price" hidden>
          <label class="bp-keep"><input id="bp-keep" type="checkbox"> Keep end sizes · 2 reducers</label>
          <label hidden>Axial cone · mm <input id="bp-length" type="number" min="1" step="any" required disabled></label>
          <label hidden>Extra USD/reducer <input id="bp-rate" type="number" min="0" step="0.01" required disabled></label>
          <div id="bp-ends" role="group" aria-label="External tie-ins"></div>
          <label>DN change · USD/end <input id="bp-tie" type="number" min="0" step="0.01" required value="0" disabled></label>
        </div>
      </form>
      <input type="file" id="bp-file" accept=".json" hidden>
      <div class="bp-progress"><div id="bp-status" role="status"></div>
        <button type="button" class="btn btn-xs" id="bp-stop" hidden>Stop search</button>
      </div>
      <section id="bp-profiles" aria-label="Rack profile comparison" hidden></section>
      <div class="bp-grid" hidden>
        <div class="bp-scene">
          <div class="bp-strip"><strong id="bp-selection"></strong><select aria-label="Projection">
            <option>Iso</option><option>XY</option><option>XZ</option><option>YZ</option><option hidden>Sections</option></select></div>
          <div id="bp-coverage" hidden></div>
          <svg viewBox="0 0 800 220" role="img" aria-label="Bypass and original centrelines"></svg>
          <div class="bp-strip"><span id="bp-symbols">━━ Proposed　┄┄ Original　▲ New rest　▧ Obstacle</span><span><span id="bp-key">48 chords per elbow</span></span></div>
        </div>
        <div id="bp-fallbacks" hidden></div>
        <div id="bp-range" hidden></div>
        <div id="bp-filter" hidden></div>
        <div class="bp-scroll"><table><thead><tr><th>Route</th><th>DN</th><th>Sch</th><th>Offset · m</th><th>New rests</th><th>Total USD</th><th>Max m/s</th><th>Stress</th><th id="bp-column" hidden>Rack limit</th><th>Network</th></tr></thead><tbody></tbody></table></div>
        <div id="bp-screen" hidden></div>
        <div id="bp-detail"></div>
      </div>
      <details><summary>Scope and excluded routes</summary>
        <p>Each detour adds four long-radius elbows, or six for two-axis routes, with one hydraulic loss per elbow. Two-axis search tests a limited set of offsets on straight chains and retains the first clear path per direction pair. Endpoints stay fixed. New rests are frictionless on the longest horizontal leg. The original DN and schedule are always included. Each extra DN changes the selected chain and all new elbows. Existing bend radii stay fixed. Only check terminals that connect to an external line of the original DN. The allowance applies once per checked terminal on changed-DN routes. External allowances cover cost only. Instead, Keep end sizes inserts two concentric reducers on changed-DN routes. Both end stubs keep their DN and schedule. Supply the axial cone length for hydraulic losses and clearance, plus the installation premium over pipe cost for each reducer. Stress uses default junction geometry. Check actual dimensions and welds. Equipment is never resized. Verify material specification, pressure rating and tie-ins before changing wall. Extra shoe and steel costs apply once per new rest on top of the network estimate including basic rests. These study allowances are not stored in the model. Clearance uses obstacle margins and the insulated sweep at internal elbows. Visible file-based rack profiles use conservative bounding boxes. With a rack, new rests require transverse beams under the pipe. Try up to eight distinct positions per route. Required beams take priority. Excluded beams still count for clearance. A station limit below the available count samples the remaining positions across the span. Each backup excludes one beam from the best route and uses only eligible alternatives already compared. Rerun with an exclusion to resample the span. Clearance between pipes includes nearby elbow arcs and insulation, excluding directly connected runs. An optional rack study evaluates all declared conditions and combinations against project member limits. New rests require matching structural nodes. The shortlist requires contact at all existing and new bearing seats at reported endpoints. Supply rack weight in frame loads. Network results use the original support assumptions. Check stability, rack design, shoe geometry, equipment envelopes and maintenance space separately.</p>
        <div id="bp-rejected"></div></details>
    </div>
    <footer class="modal-foot">
      <button class="btn" id="bp-save" disabled>Study JSON</button>
      <label hidden><input type="checkbox"><span id="bp-confirm"></span></label>
      <button class="btn" id="bp-cancel">Cancel</button><button id="bp-apply" class="btn btn-primary" disabled>Apply &amp; solve</button>
    </footer>`;
  const get = <T extends HTMLElement = HTMLElement>(id:string) => dialog.querySelector<T>("#bp-"+id)!;
  const form = dialog.querySelector("form")!;
  const [minimum,clearance,count,maxGap] = form.querySelectorAll("input");
  const spatial=get<HTMLInputElement>("spatial");
  let ends:number[]=[], inlet:number|undefined;
  try {
    const corridorInfo=corridor(net,ids);
    spatial.disabled=corridorInfo.directions.length!==4;
    ends=externalEnds(net,corridorInfo.chain);
    inlet=corridorInfo.chain[0].from;
  }
  catch { spatial.disabled=true; }
  const initialDn=net.edges.find(e=>e.id===ids[0])?.kind.dn;
  const sizes=STANDARD_DNS.map(dn=>{
    const label=document.createElement("label");
    const box=document.createElement("input");
    box.type="checkbox";
    box.value=String(dn);
    box.checked=box.disabled=dn===initialDn;
    if (box.disabled) label.title="Original DN · always included";
    label.append(box,String(dn));
    get("sizes").append(label);
    return box;
  });
  const ties=get("ties"), endList=get("ends"), tieRate=get<HTMLInputElement>("tie");
  endList.textContent=ends.length ? "External line stays DN "+initialDn+" at" : "No external terminals. Check adjoining pipe and equipment sizes.";
  const terminals=ends.map(id=>{
    const label=document.createElement("label");
    const input=document.createElement("input");
    input.type="checkbox";
    input.value=String(id);
    label.append(input,"N"+id+(id===inlet?" · IN":" · OUT"));
    endList.append(label);
    return input;
  });
  const keep=get<HTMLInputElement>("keep"), length=get<HTMLInputElement>("length"), rate=get<HTMLInputElement>("rate");
  function syncTies() {
    ties.hidden=!sizes.some(box=>box.checked && !box.disabled);
    endList.hidden=keep.checked;
    tieRate.parentElement!.hidden=keep.checked || !ends.length;
    tieRate.disabled=ties.hidden || keep.checked || !terminals.some(box=>box.checked);
    for (const input of [length,rate]) {
      input.parentElement!.hidden=!keep.checked;
      input.disabled=ties.hidden || !keep.checked;
    }
  }
  const originalWalls = new Set(net.edges.filter(e=>ids.includes(e.id)).map(e=>e.kind.schedule));
  const wallLabel = originalWalls.size===1 ? [...originalWalls][0] : "Mixed";
  const walls = STANDARD_SCHEDULES.filter(s=>originalWalls.size!==1 || !originalWalls.has(s)).map(s=>{
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type="checkbox"; box.value=s;
    label.append(box,s);
    get("walls").append(label);
    return box;
  });
  let rack:RouteRack|undefined;
  try {rack=readRack();} catch(e) {
    get("status").textContent=String(e);
    form.hidden=true;
  }
  const rackState=JSON.stringify(rack);
  const reference=source()?.preview;
  if (rack) {
    form.querySelector<HTMLElement>(".bp-rack")!.hidden=get("stations").hidden=false;
    get("reset").onclick=()=>{
      get<HTMLInputElement>("required").value=get<HTMLInputElement>("excluded").value="";
      form.dispatchEvent(new Event("input"));
    };
    get("key").textContent="Brown · Rack beams";
    get("rack-name").textContent=rack.name+" · "+rack.boxes.length+" profiles · "+rack.omitted+" omitted";
  } else maxGap.disabled=true;
  const grid = dialog.querySelector<HTMLElement>(".bp-grid")!;
  const svg = dialog.querySelector("svg")!, view = dialog.querySelector("select")!;
  const symbols=get("symbols"), standardSymbols=symbols.textContent;
  const sectionOption=view.querySelector<HTMLOptionElement>("option:last-child")!;
  const table = dialog.querySelector("tbody")!, detail = get("detail"), status = get("status");
  const consent = dialog.querySelector("footer label")! as HTMLLabelElement, accept = consent.querySelector("input")!;
  const submit = get<HTMLButtonElement>("apply"), save = get<HTMLButtonElement>("save");
  get("ids").textContent = ids.map(id=>"E"+id).join(" · ");
  const snapshot = JSON.stringify(net);
  let job:Worker | undefined, selected:RouteRow | undefined, draft:Bypass | undefined, report:object|undefined;
  let study:RouteStudy|undefined, studyName="", reading=0, studyError="";
  const input=get<HTMLInputElement>("file"), load=get<HTMLButtonElement>("load"), remove=get<HTMLButtonElement>("remove");
  const compare=form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  load.onclick=()=>input.click();
  function resetStudy() {
    ++reading;
    clear();
    study=undefined;
    studyError=studyName="";
    compare.disabled=false;
    remove.hidden=true;
    load.textContent="Load rack study…";
    status.textContent="Rack study removed. Compare routes again.";
  }
  remove.onclick=resetStudy;
  input.onchange=async()=>{
    const file=input.files?.[0];
    if (!file || !rack) return;
    input.value="";
    resetStudy();
    const token=reading;
    remove.hidden=false;
    compare.disabled=true;
    status.textContent="Reading rack study…";
    try {
      if (file.size>4*1024*1024) throw Error("Rack study exceeds 4 MiB.");
      const text=await file.text();
      if (token!==reading || !valid()) return;
      study=parseRouteStudy(text,rack);
      studyName=file.name;
      load.textContent=studyName;
      status.textContent="Rack limits loaded. Compare routes to solve all conditions.";
      compare.disabled=false;
    } catch (e) {
      if (token!==reading) return;
      studyError=String(e)+" Replace or remove the study.";
      status.textContent=studyError;
    }
  };
  type SolvedRoutes = {searches:StationSearch[];version:string;rows:RouteRow[];rejected:string[]};
  let cache:{key:string;data:SolvedRoutes}|undefined;
  let comparing=false;
  const profiles=profileStudy(get("profiles"),source,valid,active=>{
    if (active===comparing) return;
    comparing=active;
    grid.hidden=active;
    dialog.querySelector("footer")!.hidden=active;
    dialog.querySelector<HTMLDetailsElement>(".modal-body > details")!.hidden=active;
    status.hidden=active;
    accept.checked=false;
    save.disabled=active || !report;
    // Returning to A always needs a fresh acknowledgement for a screened row.
    submit.disabled=true;
  },download,wallLabel);
  function clear(keepSolves=false) {
    profiles.clear();
    if (!keepSolves) cache=undefined;
    compare.textContent=cache?"Update costs":"Compare routes";
    get("stop").hidden=true;
    job?.terminate();
    job = undefined;
    draft = selected = undefined;
    report = undefined;
    submit.disabled = save.disabled = consent.hidden = grid.hidden = true;
    accept.checked = false;
    table.replaceChildren();
    get("rejected").replaceChildren();
  }
  function valid() {
    try {
      if (dialog.open && current() === net && JSON.stringify(net) === snapshot &&
          source()?.preview===reference && JSON.stringify(readRack())===rackState) return true;
    } catch { /* Invalid placement or duplicate IDs invalidate the whole comparison. */ }
    clear();
    status.textContent = "Model or rack changed. Select the pipes again.";
    return false;
  }
  get("stop").onclick=()=>{
    if (!job) return;
    clear();
    status.textContent="Stopped. No partial ranking or model changes.";
  };
  const close = () => dialog.close();
  dialog.onclose = () => { clear(); dialog.remove(); };
  dialog.querySelector("button")!.onclick = get("cancel").onclick = close;
  document.body.append(dialog);
  dialog.showModal();
  function refresh() {
    clear(true);
    if (compare.disabled || !valid() || !form.reportValidity()) return;
    try {
      const {path,chain,radius} = corridor(net,ids);
      const options: BypassOptions = {minimum:minimum.valueAsNumber, clearance:clearance.valueAsNumber/1000, rests:count.valueAsNumber>0,maxRests:count.valueAsNumber,
        diameters:sizes.filter(s=>!s.disabled && s.checked).map(s=>Number(s.value)),rack,maxGap:rack?maxGap.valueAsNumber/1000:undefined};
      if (spatial.checked && !spatial.disabled) options.spatial=true;
      if (rack) {
        options.stations={limit:get<HTMLInputElement>("limit").valueAsNumber,
          required:readMembers(get<HTMLInputElement>("required").value,rack),
          excluded:readMembers(get<HTMLInputElement>("excluded").value,rack)};
        checkRules(options.stations,count.valueAsNumber);
      }
      if (!length.disabled) options.reducerLengthM=length.valueAsNumber/1000;
      const reducers=rate.disabled ? undefined : {existingDn:chain[0].kind.dn,usdEach:rate.valueAsNumber};
      const externalTieIns=tieRate.disabled ? undefined : {
        nodes:terminals.filter(box=>box.checked).map(box=>Number(box.value)),
        existingDn:chain[0].kind.dn, usdPerEnd:tieRate.valueAsNumber
      };
      const pricing = {externalTieIns,reducers,schedules:walls.filter(el=>el.checked).map(el=>el.value),
        shoeExtraUsd:get<HTMLInputElement>("shoe").valueAsNumber,steelExtraUsd:get<HTMLInputElement>("steel").valueAsNumber};
      // Installation allowances and confirmed external ends never affect the engineering solve.
      // File changes always discard the cache. valid() checks both model snapshots.
      const key=JSON.stringify([options,pricing.schedules]);
      const present=(data:SolvedRoutes)=>{
        const priced=data.rows.map(row=>({...row,...routePrice(row.result.cost,row.rests,pricing,row.dn)}));
        const [base,...alternatives] = priced;
        const screening=!!study;
        get("column").hidden=get("screen").hidden=!screening;
        alternatives.sort((a,b)=>comparePrice(a,b,screening));
        const rows = [base,...alternatives];
        const best = alternatives.find(r=>eligible(r,screening));
        const fallbacks=best ? beamAlternatives(best,alternatives,screening,options.stations?.required??[]) : [];
        const range=get("range");
        const window=best && priceWindow(best,alternatives,screening);
        const limits=[];
        for (const [label,bound] of [["Below",window?.lower],["Above",window?.upper]] as const) {
          if (!bound || (!bound.usd && label==="Below")) continue;
          const r=bound.route;
          limits.push(label+" ≈ USD "+bound.usd.toFixed(2)+"/rest → DN "+r.dn+" Sch "+(r.schedule??wallLabel)+" · "+r.rests+(r.rests===1?" rest":" rests"));
        }
        const breakEven=tieInBreakEven(alternatives,externalTieIns??reducers,screening);
        const sensitivity=limits.length ? ["Shoe + steel · "+limits.join("   /   ")] : [];
        if (breakEven!==undefined)
          sensitivity.push((reducers?"Reducers":"External tie-ins")+" · DN "+initialDn+" becomes cheaper above ≈ USD "+money(breakEven)+(reducers?"/reducer":"/end"));
        range.hidden=!sensitivity.length;
        range.textContent=sensitivity.join("     |     ");
        compare.textContent="Compare routes";
        status.textContent = alternatives.length + " detours compared · " + (best ? (screening?"Lowest cost in linear screen · ":"Lowest passing detour · ") + best.direction +
          " · DN "+best.dn+" · Sch "+(best.schedule??wallLabel)+" · USD " + money(best.total)
          : screening?"No eligible detour. Check network results, rack limits and contact.":"No passing detour. Review the excluded routes and network checks.") +
          (eligible(base,screening) && best && rankedUsd(base.total!) <= rankedUsd(best.total!)
            ? " Current route costs less or the same." : "");
        if (screening) status.textContent+=" · Linear endpoints only. Stability and second-order checks pending.";
        if (data.searches.some(s=>s.considered.length<s.distinct.length))
          status.textContent+=" Sampled stations · see coverage.";
        if (rack?.omitted) status.textContent+=" Incomplete rack geometry.";
        if (notes.importWarnings?.length) status.textContent += " Check the original import assumptions.";
        const add = (el:HTMLElement,text:string) => { const div=document.createElement("div"); div.textContent=text; el.append(div); };
        for (const s of data.searches) {
          if (!s.available.length && !s.missing.length) continue;
          add(get("rejected"),"DN "+s.dn+" · "+s.direction+" · "+s.considered.length+"/"+s.distinct.length+" stations · "+
            s.compared+" of "+s.layouts*s.schedules+" proposals compared"+(s.considered.length?" · M"+s.considered.join(", M"):""));
        }
        for (const item of data.rejected) add(get("rejected"),item);
        dialog.querySelector("details")!.open = !alternatives.length && !!data.rejected.length;
        report = {format:"piping-bypass/1",version:data.version,ids,options,...notes,
          constraints:{...DEFAULT_CONSTRAINTS,hydraulicOptions:{
            useFluidProperties:net.fluid.propertyModel!==undefined,includeLossDetails:true,
          }},stationSearches:data.searches,unitCost:"USD",lengthUnit:"m",radius,pricing,originalSchedules:chain.map(e=>e.kind.schedule),
          beamSensitivity:best && fallbacks.length ? {
            scope:"Exclude one rest location at a time. Eligible detours already compared only. Zero-based indices into rows.",
            bestRow:rows.indexOf(best), alternatives:fallbacks.map(({member,status,alternative,extraUsd})=>({
              member,status,backupRow:alternative ? rows.indexOf(alternative):undefined,extraUsd
            }))
          }:undefined,
          reducerBreakEvenUsdEach:reducers && breakEven,
          reducerScope:reducers && "Two concentric reducer junctions per changed DN. User cone length for space and hydraulic losses. Default stress geometry. Premium over centreline pipe cost. BOM mass uses its own length estimate.",
          tieInBreakEvenUsdPerEnd:externalTieIns && breakEven,
          tieInScope:externalTieIns && "USD per selected external terminal when route DN differs from existing DN. Cost only. Transition geometry and losses excluded.",
          rankCostsToUsd:0.01,costTies:screening?"Lower governing member ratio first":"Search order",
          extraUsdPerRest:{lower:window?.lower?.usd,upper:window?.upper?.usd},
          rackStudy:study?{name:studyName,study,designVerdict:null,scope:"Linear member limits and existing and new bearing contact at reported endpoints only. Independent network checks. Stability and second-order checks pending."}:undefined,rows,rejected:data.rejected};
        save.disabled = grid.hidden = false;
        if (study && rack) profiles.bind({net,ids,rack,study,studyName,options,requestedSchedules:pricing.schedules,data});
        const backups=get("fallbacks");
        backups.replaceChildren();
        backups.hidden=!fallbacks.length;
        const pick = (index:number) => {
          if (!valid()) return;
          const row = rows[index];
          for (const b of backups.querySelectorAll("button"))
            b.setAttribute("aria-pressed",String(b.dataset.row===String(index)));
          draft = row.direction ? bypass(net,ids,row.direction,options,row.rests,row.sites,row.dn) : undefined;
          if (draft) draft.network=sizedBypass(draft,row.schedule);
          selected = row;
          for (const [i,tr] of [...table.rows].entries()) {
            tr.classList.toggle("bp-picked",i===index);
            tr.querySelector("button")!.setAttribute("aria-pressed",String(i===index));
          }
          get("selection").textContent = "N"+chain[0].from+" → N"+chain.at(-1)!.to+" · "+(draft ?
            draft.direction+" · DN "+(row.reducers?initialDn+" → "+row.dn+" → "+initialDn:row.dn)+" · +"+fmt(draft.addedLength)+" m · "+(draft.secondOffset==null?4:6)+" elbows R"+fmt(draft.radius*1000)+" mm" : "Original");
          const check=row.rackCheck;
          const coverage=get("coverage");
          const search=data.searches.find(s=>s.direction===row.direction && s.dn===row.dn);
          coverage.hidden=!search?.available.length;
          coverage.replaceChildren();
          if (search?.available.length) {
            const all=search.distinct.length===search.considered.length;
            const caption=document.createElement("strong");
            caption.textContent=(all?"All "+search.distinct.length:search.considered.length+" of "+search.distinct.length)+" stations · "+
              search.compared+"/"+search.layouts*search.schedules+" compared";
            coverage.append(caption);
            for (const id of search.available) {
              const label=document.createElement("span");
              const chosen=row.sites.some(s=>s.member===id);
              const excluded=options.stations!.excluded.includes(id);
              const pinned=options.stations!.required.includes(id);
              const skipped=!search.considered.includes(id);
              label.dataset.state=chosen?"chosen":excluded?"excluded":skipped?"skipped":"available";
              label.textContent=(pinned?"◆ ":chosen?"▲ ":excluded?"× ":"")+"M"+id;
              label.title=pinned?"Required rest":chosen?"Selected rest":excluded?"Excluded from new rests":skipped?"Not sampled or coincident":"Available station";
              coverage.append(label);
            }
          }
          const cuts=draft ? obstacleSections(draft,options.clearance) : [];
          sectionOption.hidden=!cuts.length;
          if (!cuts.length && view.value==="Sections") view.value="Iso";
          const render=()=>{
            const section=view.value==="Sections" && cuts.length>0;
            symbols.textContent=section?"● Insulated OD　○ Original centre　┄ Required gap　▧ Obstacle + margin":standardSymbols+(row.reducers?"　◆ Reducer":"");
            get("key").textContent=section?"Sample planes · Obstacles only":rack?"Brown · Rack beams":"48 chords per elbow";
            svg.setAttribute("aria-label",section?"Offset leg at obstacle sections":"Bypass and original centrelines");
            if (!section) return drawing(svg,net,path,draft,view.value,rack,check && check.status!=="unavailable" ? check.lifted : [],options.stations);
            svg.innerHTML=cuts.map(c=>c.svg).join("");
            svg.querySelectorAll("[data-label]").forEach((node,i)=>{
              const name=cuts[i].name;
              node.textContent=name.length>40?name.slice(0,39)+"…":name;
            });
          };
          view.onchange=render;
          render();
          detail.replaceChildren();
          const blocked=screening && !eligible(row,true);
          const panel=get("screen");
          panel.replaceChildren();
          if (screening) {
            panel.dataset.level=check?.status??"unavailable";
            if (!check || check.status==="unavailable") {
              add(panel,check?.reason??"Missing rack study result.");
            } else {
              const c=check.critical;
              const names={axialBending:"Axial + bending",shearY:"Shear Y",shearZ:"Shear Z",torsion:"Torsion"};
              const tag=check.status==="above"?"Over limit":check.status==="lifted"?"Lifted seat":"Within linear limits";
              add(panel,tag+" · Frame M"+c.member+" · "+names[c.criterion]+" "+utilization(check)+" · "+c.condition+" / "+c.label+" · "+c.combination+" · "+demand(check));
              for (const id of check.lifted) {
                const cases=check.reviews.flatMap(review=>review.memberScreen!.cases
                  .filter(s=>s.liftedPipeNodes.includes(id))
                  .map(s=>review.conditionId+" / "+s.label+" · "+s.combination+(s.cycle?" · cycle "+s.cycle:"")));
                add(panel,"N"+id+" lifted · "+cases.slice(0,2).join("   /   ")+(cases.length>2?" · +"+(cases.length-2)+" in Study JSON":""));
              }
              const warnings=new Set(check.reviews.flatMap(r=>[...r.warnings,...r.memberScreen!.warnings]));
              const notes=document.createElement("details"), caption=document.createElement("summary");
              const stability=[...warnings].some(w=>w.includes("LIN-SECOND-ORDER-UNBOUNDED"));
              caption.textContent="Project limits only · "+(stability?"Second-order effects unresolved":"Review stability separately")+" · "+warnings.size+" solver notes";
              notes.append(caption);
              for (const w of warnings) add(notes,w);
              panel.append(notes);
            }
          }
          if (draft) {
            if (row.secondOffset!=null) {
              const [first,second]=draft.direction.split("/");
              add(detail,first+" "+fmt(row.offset,6)+" m  →  "+second+" "+fmt(row.secondOffset,6)+" m · Reverse both offsets at the outlet");
            }
            const diff = row.total!==undefined && base.total!==undefined ? row.total-base.total : undefined;
            if (pricing.steelExtraUsd || pricing.shoeExtraUsd || externalTieIns || reducers)
              add(detail,"USD · Network "+money(row.result.cost)+" + shoes "+money(row.shoes)+" + steel "+money(row.steel)+
                (externalTieIns?" + tie-ins "+money(row.tieIns):reducers?" + reducers "+money(row.reducerExtra):"")+" = "+money(row.total));
            if (row.reducers) {
              add(detail,"2 concentric reducers · "+row.reducers.map(r=>"N"+r.nodeId+" · "+fmt(r.includedAngleDeg,2)+"° · K "+
                (r.kOnStub===undefined?"— (no flow)":fmt(r.kOnStub,4))+" on E"+r.edgeId).join("   /   "));
              add(detail,"Stress uses default reducer geometry. BOM mass uses its own length estimate.");
            }
            if (externalTieIns && row.dn!==externalTieIns.existingDn)
              add(detail,"N"+externalTieIns.nodes.join(", N")+" · External DN "+externalTieIns.existingDn+" ↔ DN "+row.dn+" · Cost only. No reducer modeled.");
            add(detail,(diff!==undefined ? "Δ USD "+(diff>0?"+":"")+fmt(diff,2)+" · " : "") +
              (draft.supports.length ? "New rests "+draft.supports.map(id=>"N"+id).join(", ") : "Keep existing supports") +
              (row.closest ? " · Min. box gap ≥ "+Math.floor(1000*row.closest.gapM)+" mm · "+row.closest.name : ""));
            if (row.sites.length) add(detail,row.sites.map((s,i)=>"N"+draft!.supports[i]+" over M"+s.member+" · "+fmt(s.gapM*1000,1)+" mm").join("    /    ")+(check?" · Check shoes and connections.":" · Check shoe and rack capacity."));
            else if (draft.supports.length) add(detail,"No rack reference checked. Verify support locations.");
          }
          for (const issue of row.result.issues) if (issue.severity==="fail") add(detail, issue.message);
          for (const w of [...row.result.review,...notes.importWarnings??[]]) add(detail,w);
          for (const issue of row.result.issues) if (issue.severity==="warn") add(detail,issue.message);
          detail.scrollTop=0;
          accept.checked=false;
          get("confirm").textContent=row.reducers ? " Accept central DN "+row.dn+" Sch "+(row.schedule??wallLabel)+" and review both reducers" : row.dn!==initialDn ? " Accept DN "+row.dn+" Sch "+(row.schedule??wallLabel)+" and review tie-ins" : row.schedule ? " Accept Sch "+row.schedule+" and review open checks" : " Apply as a model edit with open checks";
          if (screening) get("confirm").textContent+=" · Stability review pending";
          consent.hidden = blocked || !draft || row.result.status==="unavailable" || (!screening && row.dn===initialDn && !row.schedule && row.result.status==="pass" && !notes.importWarnings?.length && !rack?.omitted);
          submit.disabled = blocked || !draft || row.result.status==="unavailable" || !consent.hidden;
        };
        for (const [i,row] of rows.entries()) {
          const tr=table.insertRow(), button=document.createElement("button");
          button.textContent=row.direction ?? "Current";
          button.onclick=()=>pick(i);
          tr.insertCell().append(button);
          for (const v of [row.dn,row.schedule??wallLabel,row.secondOffset==null?fmt(row.offset):fmt(row.offset)+" / "+fmt(row.secondOffset),row.sites.length ? row.sites.map(s=>"M"+s.member).join(" + ") : row.rests,money(row.total),row.result.velocity===undefined?"—":fmt(row.result.velocity,2),row.result.ratio===undefined?"—":fmt(row.result.ratio*100,2)+"%",row.result.status])
            tr.insertCell().textContent=String(v);
          if (screening) {
            const cell=tr.insertCell(tr.cells.length-1);
            cell.textContent=utilization(row.rackCheck);
            cell.dataset.limit=row.rackCheck?.status??"unavailable";
          }
          tr.dataset.status=row.result.status;
          tr.onclick=e=>{if(e.target!==button) button.click();};
        }
        const filters=get("filter");
        filters.hidden=!options.spatial && !options.diameters?.length && count.valueAsNumber<=2;
        filters.replaceChildren();
        function filter(label:string,include:(r:RouteRow)=>boolean,active=false) {
          const matches=rows.map(include);
          const button=document.createElement("button");
          button.type="button";
          button.textContent=label+" · "+matches.filter(Boolean).length;
          button.disabled=!matches.some(Boolean);
          button.setAttribute("aria-pressed",String(active));
          button.onclick=()=>{
            for (const b of filters.children) b.setAttribute("aria-pressed",String(b===button));
            for (const [i,tr] of [...table.rows].entries()) tr.hidden=!matches[i];
            pick(matches.indexOf(true));
            dialog.querySelector(".bp-scroll")!.scrollTop=0;
          };
          filters.append(button);
        }
        const allFilter=()=>{
          for (const b of filters.children) b.setAttribute("aria-pressed",String(b===filters.firstElementChild));
          for (const tr of table.rows) tr.hidden=false;
        };
        if (best && fallbacks.length) {
          const title=document.createElement("strong");
          title.textContent="Backups in this study";
          backups.append(title);
          function addBackup(label:string,r?:typeof rows[number]) {
            const b=document.createElement("button");
            b.type="button";
            b.textContent=label;
            b.disabled=!r;
            if (r) {
              const index=rows.indexOf(r);
              b.dataset.row=String(index);
              b.onclick=()=>{
                if (!valid()) return;
                allFilter();
                pick(index);
                table.rows[index].scrollIntoView({block:"nearest"});
              };
            }
            backups.append(b);
          }
          addBackup("Best",best);
          for (const f of fallbacks) {
            if (f.status==="required") addBackup("M"+f.member+" required");
            else addBackup("Without M"+f.member+" · "+(f.status==="available" ?
              (f.extraUsd===0?"same cost":"+USD "+money(f.extraUsd)) : "none eligible"),f.alternative);
          }
        }
        filter("All",()=>true,true);
        if(options.spatial) filter("Two axes",r=>r.secondOffset!=null);
        filter("Eligible",r=>!!r.direction && eligible(r,screening));
        if (screening) {
          filter("Over limit",r=>!!r.direction && r.rackCheck?.status==="above");
          filter("Lifted",r=>!!r.direction && !!r.rackCheck && r.rackCheck.status!=="unavailable" && !!r.rackCheck.lifted.length);
          filter("Unresolved",r=>!!r.direction && r.rackCheck?.status==="unavailable");
        }
        const initial = best ? rows.indexOf(best) : alternatives.length ? 1 : 0;
        pick(initial);
        const scroller = dialog.querySelector<HTMLElement>(".bp-scroll")!;
        const bottom = table.rows[initial].getBoundingClientRect().bottom;
        scroller.scrollTop += Math.max(0, bottom - scroller.getBoundingClientRect().bottom + 2);
      };
      if (cache?.key===key) { present(cache.data); return; }
      cache=undefined;
      const worker = new Worker(new URL("./bypass.worker.ts",import.meta.url),{type:"module"});
      job = worker;
      get("stop").hidden=false;
      status.textContent = "Solving the current network…";
      worker.onerror = () => {
        if (job === worker) { clear(); status.textContent = "Route comparison failed. No changes applied."; }
      };
      worker.onmessage = ({data}) => {
        if (job !== worker || !valid()) return;
        if (data.progress) { status.textContent = "Solving " + data.progress; return; }
        get("stop").hidden=true;
        worker.terminate();
        job = undefined;
        if (data.error) { status.textContent = data.error; return; }
        cache={key,data};
        try { present(data); }
        catch (e) { clear(); status.textContent=String(e); }
      };
      worker.postMessage({net,ids,options,requestedSchedules:pricing.schedules,study});
    } catch (e) { clear(); status.textContent=String(e); }
  }
  form.oninput = event => {
    syncTies();
    clear(event.target===get("shoe") || event.target===get("steel") || (ties.contains(event.target as Node) && event.target!==length && event.target!==keep));
    status.textContent=studyError||(cache?"Installation costs changed. Update prices using the solved routes.":"Inputs changed. Compare routes again.");
  };
  form.onsubmit = e => {e.preventDefault(); refresh();};
  accept.onchange=()=>{submit.disabled=consent.hidden || !accept.checked;};
  save.onclick=()=>{
    if (comparing || !valid() || !report) return;
    try { download("bypass-study.json",JSON.stringify(report,null,2),"application/json"); }
    catch { status.textContent="Cannot export this study. Try a smaller set of alternatives."; }
  };
  submit.onclick=async()=>{
    if (comparing || !valid() || !draft || !selected || (study && !eligible(selected,true)) || selected.result.status==="unavailable" || (!consent.hidden && !accept.checked)) return;
    const proposal = draft;
    const hash = await fingerprint(JSON.stringify(proposal.network));
    if (comparing || !valid() || proposal!==draft || selected?.result.networkSha256!==hash || submit.disabled) return;
    const seats=selected.sites.map((site,i)=>{
      const node=proposal.supports[i];
      const position=proposal.network.nodes.find(n=>n.id===node)!.position;
      return {node,position,topM:site.topM};
    });
    close();
    apply(proposal.network,seats);
  };
  if (!form.hidden) refresh();
  return close;
}
