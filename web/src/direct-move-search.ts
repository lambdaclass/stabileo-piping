import type {RouteRack} from "./bypass-rack.ts";
import type {PipingNetwork, Vec3} from "./types.ts";
import {previewRunMove, runMoveLock} from "./direct-move-run.ts";
import {moveClearance} from "./move-clearance.ts";

type Trial = {
  offset: Vec3;
  travelMm: number;
  count: number;
  total: number;
  status: "invalid" | "incomplete" | "blocked" | "clear";
};

const limit = 400;

// Work in whole mm from the current draft, without accumulating step error.
// Rebuild each candidate from the original model, including stretched neighbours.
export function* clearanceTrials(
  net:PipingNetwork, ids:ReadonlySet<number>, draft:Vec3, rack:RouteRack|undefined,
  direction:string, stepMm:number, travelMm:number,
):Generator<Trial> {
  if (!/^[+-][XYZ]$/.test(direction)) throw Error("Choose a signed global axis.");
  if (!draft.every(Number.isFinite)) throw Error("Enter finite offsets.");
  if (![stepMm,travelMm].every(n=>Number.isSafeInteger(n) && n>0) || travelMm<stepMm)
    throw Error("Use whole mm with travel at least one step.");
  const total = Math.floor(travelMm/stepMm);
  if (total>limit) throw Error(`Use at most ${limit} samples. Increase the step or reduce travel.`);
  const lock = runMoveLock(net,ids);
  if (lock) throw Error(lock);
  const moving = new Set(net.edges.filter(e=>ids.has(e.id)).flatMap(e=>[e.from,e.to]));
  const axis = "XYZ".indexOf(direction[1]), sign = direction[0]==="+" ? 1 : -1;
  for (let count=1;count<=total;count++) {
    const offset:Vec3 = [...draft];
    offset[axis] = (draft[axis]*1000 + sign*stepMm*count)/1000;
    const sample = {offset,travelMm:stepMm*count,count,total};
    let candidate:PipingNetwork;
    try {
      candidate = previewRunMove(net,ids,offset);
    } catch {
      // E.g. a coincident node or the unmodified starting position.
      yield {...sample,status:"invalid"};
      continue;
    }
    const {conflicts,warnings} = moveClearance(candidate,moving,rack);
    if (conflicts.length) yield {...sample,status:"blocked"};
    else if (warnings.length) yield {...sample,status:"incomplete"};
    else {
      yield {...sample,status:"clear"};
      return;
    }
  }
}

type SearchContext = {
  trials: (direction:string,step:number,travel:number)=>Generator<Trial>;
  draft: ()=>Vec3;
  current: ()=>boolean;
  busy: (active:boolean)=>void;
  preview: (offset:Vec3)=>void;
};

export function clearSearch(host:HTMLElement,ctx:SearchContext) {
  const controls = document.createElement("div");
  controls.innerHTML = `<div class="move-coords">
    <label>Direction<select aria-label="Search direction">
      ${["+Z","-Z","+X","-X","+Y","-Y"].map(d=>`<option value="${d}">${d.replace("-","−")}</option>`).join("")}
    </select></label>
    <label>Step (mm)<input inputmode="numeric" value="50"></label>
    <label>Max (mm)<input inputmode="numeric" value="2000"></label>
  </div>
  <button type="button" class="btn btn-xs">Find clear position</button>
  <small role="status"></small>`;
  const axis = controls.querySelector("select")!;
  const [step,travel] = controls.querySelectorAll("input");
  const button = controls.querySelector("button")!;
  const status = controls.querySelector("small")!;
  let frame:number|undefined;
  function stop(message="") {
    if (frame!==undefined) {
      cancelAnimationFrame(frame);
      frame=undefined;
      ctx.busy(false);
    }
    button.textContent="Find clear position";
    status.textContent=message;
  }
  controls.oninput=()=>stop();
  controls.onkeydown=e=>{
    if (e.key==="Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      button.click();
    }
  };
  button.onclick=()=>{
    if (frame!==undefined) {
      stop("Stopped. Draft unchanged.");
      return;
    }
    if (!ctx.current()) {
      status.textContent="Model changed. Reopen Move.";
      return;
    }
    const start=ctx.draft(), direction=axis.value, stepMm=Number(step.value);
    const samples=ctx.trials(direction,stepMm,Number(travel.value));
    let count=0, invalid=0, incomplete=0;
    const advance=()=>{
      if (!controls.isConnected) return;
      const until=performance.now()+8;
      try {
        do {
          const {done,value}=samples.next();
          if (done) {
            stop(`No clear sample among ${count} tried.`+
              (invalid ? ` ${invalid} invalid.` : "")+
              (incomplete ? ` ${incomplete} incomplete.` : "")+" Draft unchanged.");
            return;
          }
          count=value.count;
          if (value.status==="invalid") invalid++;
          if (value.status==="incomplete") incomplete++;
          if (value.status==="clear") {
            stop();
            if (!ctx.current()) {
              status.textContent="Model changed. Reopen Move.";
              return;
            }
            ctx.preview(value.offset);
            const label=document.createElement("small");
            label.className="move-found";
            label.setAttribute("role","status");
            label.innerHTML=`<strong>First clear sample · ${direction.replace("-","−")} ${value.travelMm} mm</strong><br>From draft · ${count} × ${stepMm} mm · Preview only`;
            const restore=document.createElement("button");
            restore.type="button";
            restore.className="btn btn-xs";
            restore.textContent="Restore previous draft";
            restore.onclick=()=>{
              if (ctx.current()) ctx.preview(start);
              else label.textContent="Model changed. Reopen Move.";
            };
            host.replaceChildren(label,restore);
            host.hidden=false;
            return;
          }
          status.textContent=`Checking ${count} / ${value.total} destinations…`;
        } while (performance.now()<until);
        frame=requestAnimationFrame(advance);
      } catch (error) {
        stop(error instanceof Error ? error.message : String(error));
      }
    };
    ctx.busy(true);
    button.textContent="Stop search";
    status.textContent="Checking destinations…";
    frame=requestAnimationFrame(advance);
  };
  // A new draft, reference placement or selection invalidates the old run.
  return (clash:boolean)=>{
    stop();
    host.replaceChildren(...(clash ? [controls] : []));
    host.hidden=!clash;
  };
}
