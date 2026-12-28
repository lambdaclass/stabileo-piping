import {motionCase} from "./coupled-motion.ts";
import type { Exchange } from "./structure-exchange.ts";
import type { CoupledReport, FeedbackReport } from "./structure-exchange-coupled.ts";

type Entry = Exchange["entries"][number];

const signed=(value:number)=>{
  const n=Number(value.toFixed(6));
  return (n>0?"+":"")+(n||0).toFixed(6);
};

export function showMotion(root:HTMLElement,exchange:Exchange,entry:Entry,report:CoupledReport|FeedbackReport,
  node:number|undefined, remember:(id:number)=>void, valid:()=>boolean) {
  const review=motionCase(exchange,entry,report);
  const {pairs}=review;
  root.innerHTML=`
    <header>
      <strong>Pipe &amp; seat motion</strong>
      <select data-motion-node aria-label="Pipe and rack nodes"></select>
      <span data-motion-source></span>
    </header>
    <div class="sx-pair">
      <div>
        <svg viewBox="0 0 352 134" role="img" aria-label="Pipe and seat translations from the same origin on each plant axis">
          <path d="M186 6V113" stroke="#567785" stroke-dasharray="3 3"/>
          ${[0,1,2].map(i=>`<g transform="translate(0,${21+35*i})">
            <text x="3" y="4">${"XYZ"[i]}</text>
            <path d="M28 0H344" stroke="#b4c8cf"/>
            <line data-travel y1="-4" y2="4" stroke="#587884" stroke-width="2"/>
            <circle data-pipe cy="-4" r="5" fill="#007f83"/>
            <rect data-seat y="-1" width="10" height="10" fill="#b65b00"/>
          </g>`).join("")}
          <text x="28" y="129" data-min></text>
          <text x="186" y="129" text-anchor="middle">0 mm</text>
          <text x="344" y="129" text-anchor="end" data-max></text>
        </svg>
        <div class="sx-scale">
          <button type="button" class="btn btn-xs" data-play>Animate</button>
          <label>Display <input aria-label="Display percentage" type="range" min="0" max="100" value="100"></label>
          <output>100%</output>
          <button type="button" class="btn btn-xs" data-reset>Reset</button>
        </div>
      </div>
      <div>
        <div class="sx-scroll"><table aria-label="Interface translations at full displacement in mm">
          <thead><tr><th>At 100% · mm</th><th>X</th><th>Y</th><th>Z</th></tr></thead>
          <tbody></tbody>
        </table></div>
        <strong data-motion-summary></strong>
        <div data-motion-faces></div>
      </div>
    </div>
    <footer>Plant axes at the pipe node. One scale for SUS and OPE at this support. Display scales a single static result. No time history or contact path.</footer>
    <div data-motion-status></div>`;
  const get=<T extends Element=HTMLElement>(selector:string)=>root.querySelector<T>(selector)!;
  const select=get<HTMLSelectElement>("select");
  const slider=get<HTMLInputElement>("input");
  const play=get<HTMLButtonElement>("[data-play]");
  const status=get("[data-motion-status]");
  get("[data-motion-source]").textContent=(review.second?"Coupled P-Δ":"Coupled linear")+" · "+entry.caseKey+
    (review.weight?" · with self-weight":" · no self-weight");
  status.textContent=(review.equilibrium===false?"Review displaced equilibrium · ":"")+
    (review.warningCount?review.warningCount+" study warnings · ":"")+"Static diagnostic · "+review.study;
  status.classList.toggle("sx-lift",review.equilibrium===false);
  for(const {link} of pairs)
    select.add(new Option("N"+link.pipeNode+" → N"+link.rackNode+" · "+link.state,String(link.pipeNode)));
  const initial=pairs.find(p=>p.link.pipeNode===node) ?? pairs.find(p=>p.link.state==="lifted") ??
    pairs.reduce((a,b)=>a.magnitude>=b.magnitude?a:b);
  select.value=String(initial.link.pipeNode);
  const active=()=>pairs[select.selectedIndex];
  const markers=Array.from(root.querySelectorAll("svg g"),g=>({
    pipe:g.querySelector("[data-pipe]")!,seat:g.querySelector("[data-seat]")!,line:g.querySelector("line")!
  }));
  const output=get("output");
  function draw(percent:number) {
    slider.value=String(Math.round(percent));
    output.textContent=slider.value+"%";
    const {pipe,seat,limit}=active();
    for(let i=0;i<3;i++) {
      const x=(value:number)=>186+158*(limit?value/limit:0)*percent/100;
      const a=x(pipe[i]),b=x(seat[i]);
      markers[i].pipe.setAttribute("cx",String(a));
      markers[i].seat.setAttribute("x",String(b-5));
      markers[i].line.setAttribute("x1",String(a));
      markers[i].line.setAttribute("x2",String(b));
    }
  }
  let frame=0;
  const stop=()=>{
    cancelAnimationFrame(frame);
    frame=0;
    play.textContent="Animate";
  };
  function update() {
    stop();
    if(!valid()) return;
    const {link,pipe,seat,delta,limit,gap,magnitude}=active();
    remember(link.pipeNode);
    const body=get<HTMLTableSectionElement>("tbody");
    body.replaceChildren();
    const row=(key:string,label:string,v:number[])=>{
      const r=body.insertRow();
      r.dataset.vector=key;
      const heading=document.createElement("th");
      heading.scope="row";
      heading.textContent=label;
      r.append(heading);
      for(const n of v) r.insertCell().textContent=signed(n);
    };
    row("pipe","● Pipe",pipe);
    row("seat","■ Seat",seat);
    row("delta","Pipe − seat",delta);
    const extent=Number(limit.toPrecision(4));
    get("[data-min]").textContent=limit?"−"+extent:"";
    get("[data-max]").textContent=limit?"+"+extent:"";
    get("[data-motion-summary]").textContent="Relative |Δ| "+magnitude.toFixed(6)+" mm"+
      (gap===undefined?"":" · Vertical gap "+signed(gap)+" mm");
    get("[data-motion-faces]").textContent=(link.restraints??[]).map(face=>
      face.kind+" ["+face.axis.map(n=>Number(n.toPrecision(4))).join(", ")+"] "+signed(1000*face.relativeM)+" mm").join(" · ");
    draw(100);
  }
  select.onchange=update;
  slider.oninput=()=>{stop();if(valid()) draw(slider.valueAsNumber);};
  get("[data-reset]").onclick=()=>{stop();if(valid()) draw(100);};
  play.onclick=()=>{
    if(frame) {stop();return;}
    if(!valid()) return;
    play.textContent="Pause";
    const from=slider.valueAsNumber===100 ? 0 : slider.valueAsNumber;
    const start=performance.now()-from*25;
    const tick=(now:number)=>{
      if(!root.isConnected || root.hidden || !root.closest("dialog[open]")) return stop();
      const progress=Math.min(1,Math.max(0,(now-start)/2500));
      draw(100*progress);
      if(progress===1) stop();
      else frame=requestAnimationFrame(tick);
    };
    draw(from);
    frame=requestAnimationFrame(tick);
  };
  update();
  return stop;
}
