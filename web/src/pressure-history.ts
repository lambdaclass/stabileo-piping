import type { PressureCycle } from "./pressure-cycle.ts";
import type { PipingNetwork } from "./types.ts";

const fmt = (value:number) => String(+value.toPrecision(4));
type Trace = { title:string; color:string; unit:string; values:number[] };

/** One actual face at a time. Anchors without a sampled contact have no
 * recorded face reaction. A pipe peak need not be at the selected node. */
export function nodeTraces(data:PressureCycle, net:PipingNetwork, node:number, gap:number|undefined, axis:number, edgeId?:number) {
  const traces:Trace[]=[];
  const value=(v:number[])=>axis===3 ? Math.hypot(...v) : v[axis];
  const u=data.steps.map(s=>s.motions.find(m=>m.nodeId===node));
  if (u.every(m=>m!==undefined)) traces.push({title:"Pipe motion", color:"#6ae1db", unit:"mm",
    values:u.map(m=>1000*value(m.displacementM))});
  const faces=data.steps.map(s=>s.contacts.find(c=>c.nodeId===node && c.gapId===gap));
  if (faces.every(c=>c!==undefined)) {
    traces.push({title:"Pipe − seat",color:"#8ebaff",unit:"mm",values:faces.map(c=>1000*value(c.relativeM))});
    traces.push({title:"Face → pipe",color:"#ffc469",unit:"kN",
      values:faces.map(c=>value(c.normal.map((n,i)=>n*c.normalKn+c.frictionKn[i])))});
  }
  const edges=net.edges.filter(e=>e.from===node || e.to===node);
  if (edges.some(e=>e.id===edgeId)) {
    const peaks=data.steps.map(s=>s.stresses.find(m=>m.edgeId===edgeId));
    if (peaks.every(m=>m!==undefined)) traces.push({title:"E"+edgeId+" peak",color:"#ff98ae",unit:"MPa",
      values:peaks.map(m=>m.vonMisesMpa)});
  }
  return traces;
}

export function nodeHistory(host:HTMLElement,data:PressureCycle,net:PipingNetwork,
  seek:(step:number)=>void, pickFace:(index:number)=>void, invalidate:()=>void) {
  const root=document.createElement("section");
  root.className="cycle-history";
  root.hidden=true;
  root.setAttribute("aria-label","Pressure node history");
  root.innerHTML=`<header><strong>NODE HISTORY</strong><span></span><button type="button" aria-label="Close node history">×</button></header>
    <div><select aria-label="History node"></select><select aria-label="History axis"></select>
    <select aria-label="History face"></select><select aria-label="Adjacent pipe"></select></div>
    <article></article><small></small>`;
  host.append(root);
  const [node,axis,gap,pipe]=root.querySelectorAll("select");
  const fields=root.querySelector("article")!, hint=root.querySelector("small")!;
  const s=data.steps[0], last=data.steps.length-1;
  for(const m of s.motions) node.add(new Option("N"+m.nodeId,String(m.nodeId)));
  ["X","Y","Z","Norm"].forEach((a,i)=>axis.add(new Option(a,String(i))));
  axis.value="3";
  let step=0, activeFace=0;
  let refreshers:((i:number)=>void)[]=[];
  function update(i:number) {
    step=i;
    if(root.hidden) return;
    root.querySelector("header span")!.textContent="Step "+i+" / "+last;
    for(const refresh of refreshers) refresh(i);
  }
  function plot() {
    fields.replaceChildren();
    refreshers=[];
    const traces=nodeTraces(data,net,Number(node.value),gap.value?Number(gap.value):undefined,
      Number(axis.value),pipe.value?Number(pipe.value):undefined);
    for (const trace of traces) {
      const row=document.createElement("div");
      const lo=Math.min(...trace.values),hi=Math.max(...trace.values);
      const x=(k:number)=>252*k/last;
      const y=(v:number)=>hi===lo?15:27-24*(v-lo)/(hi-lo);
      const pts=trace.values.map((v,i)=>x(i)+","+y(v)).join(" ");
      row.innerHTML=`<div>${trace.title}<b></b></div>
        <svg viewBox="-4 -2 260 34" role="img" aria-label="${trace.title} by step">
        <title>Min ${fmt(lo)} · Max ${fmt(hi)} ${trace.unit} · Click to seek</title>
        <path d="${Array.from({length:data.cycles*2+1},(_,k)=>"M"+x(k*data.stepsPerLeg)+" 0v30").join(" ")}" stroke="#456076"/>
        <polyline points="${pts}" fill="none" stroke="${trace.color}" stroke-width="1.7"/>
        <line y1="0" y2="30" stroke="#fff" opacity=".7"/><circle r="3.2" fill="${trace.color}"/></svg>`;
      const svg=row.querySelector("svg")!, dot=row.querySelector("circle")!, cursor=row.querySelector("line")!;
      const readout=row.querySelector("b")!;
      svg.onclick=e=>{
        const matrix=svg.getScreenCTM();
        if (!matrix) return;
        const px=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse()).x;
        seek(Math.round(Math.max(0,Math.min(1,px/252))*last));
      };
      refreshers.push(i=>{
        readout.textContent=fmt(trace.values[i])+" "+trace.unit;
        dot.setAttribute("cx",String(x(i))); dot.setAttribute("cy",String(y(trace.values[i])));
        cursor.setAttribute("x1",String(x(i))); cursor.setAttribute("x2",String(x(i)));
      });
      fields.append(row);
    }
    hint.textContent=(gap.hidden?"No sampled face. ":"")+(pipe.hidden?"":"Peak over pipe, not nodal. ")+"Each trace uses its own range.";
    update(step);
    invalidate();
  }
  let selectedNode:number|undefined;
  function select(id:number,faceIndex?:number) {
    const previousPipe=selectedNode===id ? pipe.value : undefined;
    selectedNode=id;
    node.value=String(id);
    if (!node.value) { close(); return; }
    root.hidden=false;
    gap.replaceChildren(); pipe.replaceChildren();
    s.contacts.forEach(c=>{if(c.nodeId===id) gap.add(new Option("G"+c.gapId,String(c.gapId)));});
    gap.hidden=!gap.options.length;
    const current=s.contacts[faceIndex??activeFace];
    if(current?.nodeId===id) gap.value=String(current.gapId);
    for (const e of net.edges) if((e.from===id || e.to===id) && s.stresses.some(p=>p.edgeId===e.id))
      pipe.add(new Option("E"+e.id,String(e.id)));
    if (previousPipe && [...pipe.options].some(o=>o.value===previousPipe)) pipe.value=previousPipe;
    pipe.hidden=!pipe.options.length;
    if (!gap.hidden && current?.nodeId!==id) return pickFace(s.contacts.findIndex(c=>c.nodeId===id));
    plot();
  }
  function close(){root.hidden=true; invalidate();}
  node.onchange=()=>select(Number(node.value));
  // pickFace synchronously calls sync and redraws the selected face.
  gap.onchange=()=>pickFace(s.contacts.findIndex(c=>c.nodeId===Number(node.value)&&c.gapId===Number(gap.value)));
  axis.onchange=pipe.onchange=plot;
  root.querySelector("button")!.onclick=close;
  return {
    select, toggle:()=>root.hidden?select(s.contacts[activeFace].nodeId):close(),
    selected:()=>root.hidden?undefined:Number(node.value),
    sync(i:number,j:number) {
      const changed=j!==activeFace;
      activeFace=j;
      if(changed&&!root.hidden) select(s.contacts[j].nodeId,j);
      update(i);
    },
    dispose:()=>root.remove(),
  };
}
