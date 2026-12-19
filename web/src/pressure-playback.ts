import * as THREE from "three";
import { nodeHistory } from "./pressure-history.ts";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import type { PressureCycle } from "./pressure-cycle.ts";
import type { PipingNetwork } from "./types.ts";
import type { PipingViewer3D } from "./viewer3d.ts";
import "./pressure-playback.css";

const stateColor: Record<string,string> = {open:"#ff88c8", slide:"#ffbb5b", stick:"#50e4b0", frictionless:"#a4bcce"};
const fmt = (n:number) => String(Number(n.toPrecision(4)));
const palette = ["#418cff","#23d2d7","#ffe170","#ff674f"];
const vector = () => new THREE.Vector3();

function path(points: THREE.Vector3[]) {
  const arc = [0];
  for (let i=1;i<points.length;i++) arc.push(arc[i-1]+points[i].distanceTo(points[i-1]));
  const length = arc[arc.length-1];
  return {points, fractions: arc.map(x=>length ? x/length : 0)};
}

function layer(scene: THREE.Scene, viewer: PipingViewer3D, net: PipingNetwork, data: PressureCycle) {
  const nodes = new Map(net.nodes.map(n=>[n.id,vector().fromArray(n.position)]));
  const bounds = new THREE.Box3().setFromPoints([...nodes.values()]);
  const origin = bounds.getCenter(vector());
  let count = 0, peakStress = 0, peakMotion = 0;
  const omitted:number[] = [];
  const runs = net.edges.flatMap(e=>{
    const points = viewer.runPath(e.id)?.points;
    if (!points?.length) {
      if (e.kind.kind === "pipe") omitted.push(e.id);
      return [];
    }
    nodes.set(e.from,points[0]);
    nodes.set(e.to,points[points.length-1]);
    count += points.length-1;
    return [{...path(points), edge:e, visible:true}];
  });
  for (const step of data.steps) {
    for (const s of step.stresses ?? []) peakStress = Math.max(peakStress,s.vonMisesMpa);
    for (const m of step.motions ?? []) peakMotion = Math.max(peakMotion,Math.hypot(...m.displacementM));
  }
  // Keep sub-micrometre motions at true scale. Never magnify a tiny
  // contact penetration into a macroscopic kink on a long line.
  const auto = peakMotion >= 1e-6
    ? Math.min(1000,Math.max(1,Math.round(.06 * bounds.getSize(vector()).length()/peakMotion))) : 1;
  const colors = new Float32Array(6*count), positions = new Float32Array(6*count);
  const geometry = new LineSegmentsGeometry().setPositions(positions).setColors(colors);
  const material = new LineMaterial({linewidth:6, vertexColors:true, transparent:true,
    depthTest:false, depthWrite:false, toneMapped:false});
  const line = new LineSegments2(geometry,material);
  line.position.copy(origin);
  line.frustumCulled = false;
  line.renderOrder = 1000;
  scene.add(line);
  const stops = palette.map(c=>new THREE.Color(c));
  const point = vector(), color = new THREE.Color(), neutral = new THREE.Color("#a6b9cb");
  const motions = new Map<number,number[]>();
  let frame = -1, scale = 0;
  return {
    auto,peakStress,peakMotion,omitted,
    midpoint(id:number) {
      const run=runs.find(r=>r.edge.id===id);
      if (!run?.visible) return;
      const {edge,points,fractions}=run;
      const i=fractions.findIndex(f=>f>=.5);
      if (i<1) return;
      const f=(.5-fractions[i-1])/(fractions[i]-fractions[i-1]);
      const pos=vector().lerpVectors(points[i-1],points[i],f);
      for (const id of [edge.from,edge.to]) {
        const m=motions.get(id);
        if (m) pos.addScaledVector(point.fromArray(m),.5*scale);
      }
      return pos;
    },
    location(id:number) {
      const pos = nodes.get(id)?.clone();
      const m = motions.get(id);
      if (pos && m) pos.addScaledVector(point.fromArray(m),scale);
      return pos;
    },
    update(index:number, amplification:number, hidden:Set<number>, isolated:Set<string>|null) {
      let dirty = frame !== index || scale !== amplification;
      for (const run of runs) {
        const visible = !hidden.has(run.edge.id) && (!isolated || isolated.has("edge:"+run.edge.id));
        if (run.visible !== visible) dirty = true;
        run.visible = visible;
      }
      if (!dirty) return false;
      frame = index;
      scale = amplification;
      const sample = data.steps[index];
      motions.clear();
      for (const m of sample.motions ?? []) motions.set(m.nodeId,m.displacementM);
      const stresses = new Map(sample.stresses?.map(s=>[s.edgeId,s.vonMisesMpa]));
      let offset = 0;
      for (const {edge,points,fractions,visible} of runs) {
        if (!visible) continue;
        const a = motions.get(edge.from), b = motions.get(edge.to);
        const value = stresses.get(edge.id);
        if (value === undefined && (!a || !b)) continue;
        const fraction = value === undefined || !peakStress ? 0 : value/peakStress;
        const k = Math.min(2,Math.floor(3*fraction));
        if (value === undefined) color.copy(neutral);
        else color.copy(stops[k]).lerp(stops[k+1],3*fraction-k);
        // The overlay connects measured nodal motions. The stress colour is
        // the pipe maximum at this step, never an interpolated point stress.
        for (let i=1;i<points.length;i++) for (const j of [i-1,i]) {
          const f = fractions[j];
          point.copy(points[j]).sub(origin);
          if (a && b) for (let d=0;d<3;d++) point.setComponent(d,
            point.getComponent(d) + scale*((1-f)*a[d]+f*b[d]));
          point.toArray(positions,offset);
          color.toArray(colors,offset);
          offset+=3;
        }
      }
      geometry.instanceCount = offset/6;
      geometry.getAttribute("instanceStart").needsUpdate = true;
      geometry.getAttribute("instanceColorStart").needsUpdate = true;
      return true;
    },
    dispose() { line.removeFromParent(); geometry.dispose(); material.dispose(); },
  };
}

export interface PressurePlayback {
  overlay: HTMLCanvasElement;
  sync(index:number, face:number): void;
  update(now:number, hidden:Set<number>, isolated:Set<string>|null): void;
  selectEdge(id:number):void;
  selectNode(id:number):void;
  labels(camera:THREE.Camera, invalidate:boolean, inSection:(p:THREE.Vector3)=>boolean, visible:(id:number,p:THREE.Vector3)=>boolean): void;
  pressureLegend(): {title:string; items:{label:string;color:string}[]};
  dispose(): void;
}

export function pressurePlayback(scene:THREE.Scene, viewer:PipingViewer3D, network:PipingNetwork,
  data:PressureCycle, start:number, selected:number, seek:(index:number)=>void, pickFace:(index:number)=>void, onClear:()=>void):PressurePlayback {
  const stage = document.getElementById("viewport-stage")!;
  const pipes = layer(scene,viewer,network,data);
  const overlay = document.createElement("canvas");
  overlay.className = "cycle-labels";
  stage.append(overlay);
  const bar = document.createElement("div");
  bar.className = "cycle-bar";
  bar.setAttribute("role","group");
  bar.setAttribute("aria-label","Pressure cycle playback");
  bar.innerHTML = `<button type="button" aria-label="Previous pressure step">‹</button>
    <button type="button" class="cycle-play">Play</button>
    <button type="button" aria-label="Next pressure step">›</button>
    <output></output><div class="cycle-track"><div></div>
    <input type="range" min="0" step="1" aria-label="Playback pressure step"></div>
    <button type="button" title="Jump to the next state change of the selected contact">Next change</button>
    <label>Motion <select aria-label="Pressure motion scale"></select></label>
    <button type="button" aria-label="Close pressure playback">×</button>`;
  const [prev,play,next,change,close] = bar.querySelectorAll("button");
  const slider = bar.querySelector("input")!, scale = bar.querySelector("select")!;
  const time = bar.querySelector("output")!, track = bar.querySelector(".cycle-track div")!;
  const last = data.steps.length-1;
  slider.max = String(last);
  for (const v of new Set([pipes.auto,1,0])) scale.add(new Option(v ? "×"+v : "Off",String(v)));
  scale.disabled = !pipes.peakMotion;
  stage.closest(".model-frame")!.after(bar);
  const key = document.createElement("div");
  key.className = "cycle-key";
  key.innerHTML = `<b>PRESSURE CYCLE</b><span>Diagnostic only</span>
    <section><strong>Nominal von Mises · MPa</strong><i></i><div>0<span>${fmt(pipes.peakStress)}</span></div></section>
    <div class="cycle-max"></div><div class="cycle-travel"></div>`;
  const missing = pipes.omitted;
  const omission = missing.length ? "No 3D trace for "+missing.slice(0,3).map(id=>"E"+id).join(", ")+
    (missing.length>3 ? " +"+(missing.length-3) : "") : "";
  if (omission) {
    const notice=document.createElement("div");
    notice.className="cycle-omitted";
    notice.textContent=omission+" · Check geometry and catalogue reducers. Peaks include all solved pipes.";
    notice.title=missing.map(id=>"E"+id).join(", ");
    bar.append(notice);
  }
  stage.append(key);
  key.querySelector("section")!.hidden = !data.steps[0].stresses?.length;
  const stress = key.querySelector<HTMLElement>(".cycle-max")!;
  const motion = key.querySelector<HTMLElement>(".cycle-travel")!;
  const ctx=overlay.getContext("2d")!;
  const cameraKey=new THREE.Matrix4();
  const transform=new THREE.Matrix4();
  let frame=start, face=-1, dirty=true, playedAt:number|undefined, ticking=false;
  const history = nodeHistory(stage,data,network,seek,pickFace,()=>{dirty=true;});
  const historyButton = document.createElement("button");
  historyButton.type="button";
  historyButton.textContent="Node history";
  historyButton.onclick=history.toggle;
  close.before(historyButton);
  let transitions:number[]=[];
  let selectedEdge:number|undefined;
  const faceCounts=new Map<number,number>();
  for (const c of data.steps[0].contacts) faceCounts.set(c.nodeId,1+(faceCounts.get(c.nodeId)??0));
  const pause = () => { playedAt=undefined; play.textContent="Play"; };
  function sync(index:number,j:number) {
    if (!ticking) pause();
    frame=index;
    dirty=true;
    history.sync(index,j);
    if (j!==face) {
      face=j;
      transitions=[];
      const segments = data.steps.map((s,i)=>{
        const state=s.contacts[j].state;
        if (i && state!==data.steps[i-1].contacts[j].state) transitions.push(i);
        const segment=document.createElement("span");
        segment.style.background=stateColor[state] ?? "#a6b9cb";
        segment.title="Step "+i+" · "+state;
        return segment;
      });
      track.replaceChildren(...segments);
      change.disabled = !transitions.length;
    }
    const s=data.steps[index];
    time.textContent=fmt(s.pressurePa/1e6)+" MPa · "+index+"/"+last;
    slider.value=String(index);
    slider.setAttribute("aria-valuetext",time.textContent+" · "+s.contacts[j].state);
    prev.disabled=!index;
    next.disabled=index===last;
    const peak=s.stresses?.reduce((a,b)=>a.vonMisesMpa>=b.vonMisesMpa?a:b,s.stresses[0]);
    stress.textContent=peak ? "Peak  ·  E"+peak.edgeId+" · "+fmt(peak.vonMisesMpa)+" MPa" : "";
    const u=s.motions?.reduce((a,b)=>Math.hypot(...a.displacementM)>=Math.hypot(...b.displacementM)?a:b,s.motions[0]);
    motion.textContent=u ? "Max |u|  ·  N"+u.nodeId+" · "+fmt(1000*Math.hypot(...u.displacementM))+" mm" : "";
  }
  prev.onclick=()=>seek(frame-1);
  next.onclick=()=>seek(frame+1);
  slider.oninput=()=>seek(slider.valueAsNumber);
  change.onclick=()=>seek(transitions.find(i=>i>frame) ?? transitions[0]);
  close.onclick=()=>viewer.clearMode();
  play.onclick=()=>{
    if (playedAt!==undefined) return pause();
    if (frame===last) seek(0);
    playedAt=performance.now();
    play.textContent="Pause";
  };
  sync(start,selected);
  return {
    sync,overlay,
    update(now,hidden,isolated) {
      // Quasi-static samples have no physical time base. Visit each solved
      // step even on slow frames, without synthesising intermediate states.
      if (playedAt!==undefined && now-playedAt>=Math.max(65,2200/data.stepsPerLeg)) {
        ticking=true;
        seek(frame+1);
        ticking=false;
        if (frame===last) pause();
        else playedAt=now;
      }
      if (pipes.update(frame,Number(scale.value),hidden,isolated)) dirty=true;
    },
    selectEdge(id) { selectedEdge=id; dirty=true; },
    selectNode(id) { history.select(id); },
    labels(camera,invalidate,inSection,visible) {
      const w=stage.clientWidth,h=stage.clientHeight;
      if (!w || !h) return;
      const dpr=Math.min(2,window.devicePixelRatio);
      transform.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      if (overlay.width!==Math.round(w*dpr) || overlay.height!==Math.round(h*dpr)) {
        overlay.width=Math.round(w*dpr); overlay.height=Math.round(h*dpr);
        ctx.scale(dpr,dpr);
        dirty=true;
      }
      if (!dirty && !invalidate && cameraKey.equals(transform)) return;
      dirty=false;
      cameraKey.copy(transform);
      ctx.clearRect(0,0,w,h);
      const contacts=data.steps[frame].contacts;
      const used=new Set<number>();
      const occupied:number[][]=[];
      ctx.font="600 12px system-ui";
      ctx.textBaseline="middle";
      const badge=(pos:THREE.Vector3,text:string,tone:string,radius:number,preferLeft=false)=>{
        pos.project(camera);
        if (Math.max(Math.abs(pos.x),Math.abs(pos.y),Math.abs(pos.z))>1) return;
        const x=w*(1+pos.x)/2,y=h*(1-pos.y)/2;
        ctx.strokeStyle=tone;
        ctx.lineWidth=2;
        ctx.fillStyle="#0a2236";
        ctx.beginPath();ctx.arc(x,y,radius,0,2*Math.PI);ctx.fill();ctx.stroke();
        if (!text) return;
        const width=ctx.measureText(text).width+18;
        const left=(preferLeft && x>width+32) || x+width+32>w ? x-width-26 : x+26;
        const top=[-38,14,-68,44,74].map(v=>v+y).find(t=>t>1 && t+24<h &&
          occupied.every(([lx,ly,ww])=>left+width<lx || left>lx+ww || Math.abs(t-ly)>26));
        if (top===undefined || left<0) return;
        occupied.push([left,top,width]);
        ctx.lineWidth=1;
        ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(left>x?left:left+width,top+12);ctx.stroke();
        ctx.fillStyle="#0a2236";
        ctx.beginPath();ctx.roundRect(left,top,width,24,5);ctx.fill();ctx.stroke();
        ctx.fillStyle=tone;ctx.fillText(text,left+9,top+12);
      };
      const inspecting=history.selected();
      if (inspecting!==undefined) {
        const pos=pipes.location(inspecting);
        if(pos && visible(inspecting,pos)) {
          const c=contacts[face];
          if(c.nodeId===inspecting) {
            const length=Math.hypot(...c.relativeM);
            // Use the same magnification as the pipe. The dot marks the
            // displaced seat and the line ends at the displaced pipe.
            const seat=pos.clone().addScaledVector(vector().fromArray(c.relativeM),-Number(scale.value));
            const a=seat.clone().project(camera), b=pos.clone().project(camera);
            if (inSection(seat) && [a,b].every(q=>Math.max(Math.abs(q.x),Math.abs(q.y),Math.abs(q.z))<=1)) {
              const x=w*(1+a.x)/2,y=h*(1-a.y)/2;
              ctx.strokeStyle="#a4e6ff"; ctx.lineWidth=2;
              ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(w*(1+b.x)/2,h*(1-b.y)/2);ctx.stroke();
              ctx.fillStyle="#a4e6ff";ctx.fillRect(x-3,y-3,6,6);
            }
            badge(pos,"N"+inspecting+" G"+c.gapId+" · "+c.state.toUpperCase()+" · |Δu| "+fmt(length*1000)+" mm","#a4e6ff",7);
          } else badge(pos,"N"+inspecting+" · PIPE MOTION","#6ae1db",7);
          used.add(inspecting);
        }
      }
      for (const j of [face,...contacts.keys()]) {
        const c=contacts[j];
        if (used.has(c.nodeId)) continue;
        const pos=pipes.location(c.nodeId);
        if (!pos || !visible(c.nodeId,pos)) continue;
        used.add(c.nodeId);
        const gap=faceCounts.get(c.nodeId)!>1 ? " G"+c.gapId : "";
        const text="N"+c.nodeId+gap+"   "+c.state.toUpperCase()+"   "+(c.state==="open"
          ?fmt(c.openingM*1000)+" mm":fmt(c.normalKn)+" kN");
        badge(pos,used.size<=9?text:"",stateColor[c.state] ?? "#d5e6ed",j===face?8:5);
      }
      const edge=data.steps[frame].stresses.find(s=>s.edgeId===selectedEdge);
      if (edge) {
        const pos=pipes.midpoint(edge.edgeId);
        if (pos && inSection(pos)) badge(pos,"E"+edge.edgeId+"   "+fmt(edge.vonMisesMpa)+" MPa","#e5f7ff",4,true);
      }
    },
    pressureLegend:()=>({
      title:(data.steps[frame].stresses.length ? "Nominal von Mises" : "Contact and motion")+" · Step "+frame+" · "+fmt(data.steps[frame].pressurePa/1e6)+" MPa · Motion "+scale.selectedOptions[0].text,
      items:[...(data.steps[frame].stresses?.length ? palette.map((color,k)=>({color,label:fmt(k*pipes.peakStress/3)+" MPa"})):[]),
        ...(omission ? [{label:omission,color:"#a6b9cb"}] : []),
        ...Object.entries(stateColor).map(([label,color])=>({color,label}))],
    }),
    dispose() { pause(); history.dispose(); pipes.dispose(); bar.remove(); key.remove(); overlay.remove(); onClear(); },
  };
}
