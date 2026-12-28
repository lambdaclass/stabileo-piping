import { turnWalk, walkAt, walkKeys, walkPose, walkStep, type WalkState } from "./walk.ts";
import type { Vec3 } from "./types.ts";

/** Modal input surface over the existing canvas. The hidden workbench keeps its shortcuts and model intact. */
export function plantWalk(stage:HTMLElement, start:WalkState, floor:number, finish:()=>void) {
  const initialFloor=floor;
  let state=start, height=start.eye[2]-floor;
  let speed=1.5, last:number|undefined, previous:WalkState|undefined;
  const keys=new Set<string>();
  const dialog=document.createElement("dialog");
  dialog.className="plant-walk";
  dialog.setAttribute("aria-label","Walk through plant");
  dialog.innerHTML=`
    <div class="walk-look" role="application" tabindex="0" autofocus
      aria-label="Plant view. W A S D to move. Arrow keys or drag to look. Escape to exit."></div>
    <div class="walk-tools">
      <strong>Walk</strong>
      <button type="button" class="walk-position" aria-expanded="false">Position…</button>
      <select aria-label="Walking speed">
        <option value="0.4">0.4 m/s</option><option value="1.5" selected>1.5 m/s</option><option value="4">4 m/s</option>
      </select>
      <button type="button" class="walk-reset">Reset</button>
      <button type="button" class="walk-exit">Exit · Esc</button>
    </div>
    <form hidden>
      <strong>Plant coordinates · m</strong>
      <label>X <input name="x" type="number" required step="any"></label>
      <label>Y <input name="y" type="number" required step="any"></label>
      <label>Floor Z <input name="floor" type="number" required step="any"></label>
      <label>Eye height <input name="height" type="number" required min="0.01" step="any"></label>
      <label>Heading ° <input name="yaw" type="number" required step="any"></label>
      <label>Tilt ° <input name="pitch" type="number" required min="-89" max="89" step="any"></label>
      <small>0° faces +X, 90° faces +Y. Check the floor elevation at this location.</small>
      <output role="alert"></output>
      <div><button type="button" class="walk-cancel">Cancel</button><button type="submit">Go here</button></div>
    </form>
    <div class="walk-instruments">
      <div class="walk-readout"></div>
      <span>WASD move · Arrows or drag to look</span>
      <small>Visual only · Passes through objects</small>
    </div>`;
  const look=dialog.querySelector<HTMLElement>(".walk-look")!;
  const readout=dialog.querySelector<HTMLElement>(".walk-readout")!;
  const form=dialog.querySelector("form")!;
  const error=form.querySelector("output")!;
  const position=dialog.querySelector<HTMLButtonElement>(".walk-position")!;
  const field=(name:string)=>form.elements.namedItem(name) as HTMLInputElement;
  const speedChoice=dialog.querySelector("select")!;
  let drag:{x:number;y:number;id:number}|undefined;
  function pause() {
    keys.clear();
    last=undefined;
    drag=undefined;
    look.classList.remove("dragging");
  }
  function focusView(){
    pause();
    form.hidden=true;
    position.setAttribute("aria-expanded","false");
    look.focus({preventScroll:true});
  }
  function place(){
    if(!form.hidden) return focusView();
    pause();
    form.hidden=false;
    position.setAttribute("aria-expanded","true");
    error.value="";
    for(const [name,v] of Object.entries({x:state.eye[0],y:state.eye[1],floor,height,yaw:state.yawDeg,pitch:state.pitchDeg}))
      field(name).value=String(v);
    field("x").focus();
  }
  position.onclick=place;
  form.onsubmit=e=>{
    e.preventDefault();
    const number=(key:string)=>field(key).valueAsNumber;
    const feet:Vec3=[number("x"),number("y"),number("floor")];
    try{
      const next=walkAt(feet,number("height"),number("yaw"),number("pitch"));
      walkPose(next);
      state=next;
      floor=feet[2];
      height=number("height");
      focusView();
    }catch{error.value="Enter a valid position and positive eye height.";}
  };
  dialog.querySelector<HTMLButtonElement>(".walk-cancel")!.onclick=focusView;
  dialog.querySelector<HTMLButtonElement>(".walk-reset")!.onclick=()=>{
    state=start;
    floor=initialFloor;
    height=start.eye[2]-floor;
    focusView();
  };
  speedChoice.onchange=()=>{speed=Number(speedChoice.value);focusView();};
  // Integrate on both key edges too. A quick tap can fit between rendered frames.
  function advance(now:number) {
    if(keys.size && last!==undefined) state=walkStep(state,keys,now-last,speed);
    last=now;
  }
  look.onkeydown=e=>{
    if(e.altKey || e.metaKey || e.ctrlKey || !walkKeys.has(e.code) || !form.hidden) return;
    e.preventDefault();
    if(!e.repeat) {
      advance(performance.now());
      keys.add(e.code);
    }
  };
  look.onkeyup=e=>{
    if(keys.has(e.code)) {
      advance(performance.now());
      keys.delete(e.code);
    }
  };
  look.onblur=pause;
  look.onpointerdown=e=>{
    if(e.button!==0 || !e.isPrimary) return;
    if(!form.hidden) {focusView();return;}
    look.focus({preventScroll:true});
    look.setPointerCapture(e.pointerId);
    look.classList.add("dragging");
    drag={x:e.clientX,y:e.clientY,id:e.pointerId};
  };
  look.onpointermove=e=>{
    if(!drag || e.pointerId!==drag.id) return;
    state=turnWalk(state,(drag.x-e.clientX)*.18,(drag.y-e.clientY)*.18);
    drag.x=e.clientX;
    drag.y=e.clientY;
  };
  look.onlostpointercapture=()=>{drag=undefined;look.classList.remove("dragging");};
  function align(){
    const {left,top,width,height}=stage.getBoundingClientRect();
    Object.assign(dialog.style,{left:left+"px",top:top+"px",width:width+"px",height:height+"px"});
  }
  const observer=new ResizeObserver(align);
  const listeners=new AbortController();
  const {signal}=listeners;
  function close(){
    if(signal.aborted) return;
    listeners.abort();
    observer.disconnect();
    pause();
    dialog.close();
    dialog.remove();
    finish();
  }
  dialog.oncancel=e=>{e.preventDefault();if(form.hidden) close();else focusView();};
  dialog.onclose=close;
  dialog.querySelector<HTMLButtonElement>(".walk-exit")!.onclick=close;
  stage.append(dialog);
  align();
  dialog.showModal();
  observer.observe(stage);
  window.addEventListener("resize",align,{signal});
  window.addEventListener("scroll",align,{capture:true,signal});
  window.addEventListener("blur",pause,{signal});
  document.addEventListener("visibilitychange",pause,{signal});
  return {close,update(now:number){
    advance(now);
    if(previous===state) return;
    previous=state;
    const [x,y,z]=state.eye.map(v=>v.toFixed(2));
    const heading=state.yawDeg.toFixed(1), pitch=state.pitchDeg.toFixed(1);
    readout.textContent=`Eye (m)   X ${x}   Y ${y}   Z ${z}    ·    Heading ${heading}°    Tilt ${pitch}°`;
    return walkPose(state);
  }};
}
