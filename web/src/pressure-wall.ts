import type { WallFocus } from "./pressure-examples.ts";
import type { PressureCycle } from "./pressure-cycle.ts";

const fmt = (value:number) => String(Number(value.toPrecision(5)));

/** Compare simultaneous samples. Keep wall-only quantities out of beam playback. */
export function wallPanel(root:HTMLElement, data:PressureCycle, changeFace:(j:number)=>void,
  go:(i:number)=>void, save:(mode:"uniform"|"adaptive")=>void, focus?:WallFocus) {
  const study = data.wallContactStudy;
  if (!study) return;
  const mesh = study.solidMesh;
  const description = mesh
    ? `${study.elements} solid elements · ${mesh.nodesPerBrick} nodes each · ${mesh.sectors} sectors × ${mesh.layers} layers`
    : `${study.elements} quadratic elements · Fourier order ${study.harmonicOrder}`;
  const host = document.createElement("section");
  host.className = "wall-contact";
  host.innerHTML = `<header><strong>3D wall contact</strong>
    <span>${description}</span>
    <select aria-label="Wall support"></select>
    <select aria-label="Wall quantity"><option>Normal force · N</option><option>Opening · µm</option></select>
    <select aria-label="Wall comparison">
      <option>Wall vs beam</option><option>Adaptive vs uniform</option><option>Adaptive vs beam</option>
    </select>
    <button type="button" class="btn btn-xs">Largest difference</button>
    <button type="button" class="btn btn-xs">Export wall CSV</button></header>
    <div class="wall-branch" hidden>
      <div class="wall-assumption"><b></b><span>${mesh
        ? "Continuous wall with sharp intersections. Welds, reinforcement and local fitting stresses excluded. Near the friction limit, mesh refinement can switch sticking and sliding. No design loads."
        : "Fitting flexibility and weld stresses excluded. A flexible tee can change friction direction and contact state."}</span></div>
      <div class="wall-seats"></div>
      <small></small>
    </div>
    <div class="wall-plot"></div>
    <div class="wall-readout"><strong></strong>
      <table><thead><tr><th>Model</th><th>Contact</th><th>Force · N</th><th>Gap · µm</th></tr></thead>
      <tbody></tbody><tfoot><tr><td>Δ · first − second</td><td></td><td></td><td></td></tr></tfoot></table><span></span><input type="range" aria-label="Wall step" min="0" max="${study.steps.length-1}"></div>
    <div class="wall-history">
      <div class="wall-key"><b></b><span data-state="slide">Sliding</span><span data-state="stick">Sticking</span>
        <span data-state="open">Open</span><span data-state="frictionless">Frictionless</span></div>
      <div class="wall-tracks"></div>
    </div>
    <div class="wall-effort" hidden><div><b>Adaptive contact solves</b><span></span></div>
      <div class="wall-bars" aria-hidden="true"></div></div>
    <footer><b>Uniform step check · all supports</b> · ${data.stepsPerLeg} vs ${study.refinement.stepsPerLeg} steps per leg ·
      Max |Δ force| ${fmt(1000*study.refinement.maxNormalDifferenceKn)} N · Max |Δ gap| ${fmt(1e6*study.refinement.maxOpeningDifferenceM)} µm ·
      ${study.refinement.stateDifferences} state changes at shared steps</footer>
    <footer>Ring-average contact under gravity and closed-end pressure. Stresses, motion, playback and the base cycle below use the beam. Diagnostic only.</footer>`;
  root.append(host);
  const [face,metric,comparison] = host.querySelectorAll("select");
  const [jump,download] = host.querySelectorAll("button");
  const branch = host.querySelector<HTMLElement>(".wall-branch")!;
  if (focus) {
    comparison.selectedIndex = 2;
    metric.selectedIndex = focus.opening ? 1 : 0;
  }
  const vectors = host.querySelector<HTMLElement>(".wall-seats")!;
  const vectorKey = branch.querySelector("small")!;
  const labels = (mesh ? study.flexibleTeeNodes : study.rigidTeeNodes).map(id=>"N"+id);
  branch.hidden = !labels.length;
  branch.querySelector("b")!.textContent = (mesh ? "Flexible" : "Rigid")+(labels.length===1 ? " tee · " : " tees · ")+labels.join(", ");
  const seats = labels.length ? study.steps[0].contacts.map((c,index)=>{
    const button = document.createElement("button");
    button.type="button";
    button.setAttribute("aria-label","Inspect wall reaction at N"+c.nodeId);
    button.onclick=()=>changeFace(index);
    vectors.append(button);
    return button;
  }) : [];
  function showReactions(i:number,j:number,adaptive:boolean) {
    if (!seats.length) return;
    const {contacts} = (adaptive ? study!.adaptive : study!).steps[i];
    vectorKey.textContent = `${adaptive ? "Adaptive" : "Uniform"} wall · Step ${i} · Forces on pipe in N · Arrow shows XY friction relative to each support’s limit μN`;
    for (const [k,button] of seats.entries()) {
      const c=contacts[k];
      const [fx,fy]=c.frictionKn;
      const scale=c.limitKn>0 ? 23/c.limitKn : 0;
      const length=Math.hypot(fx,fy)*scale;
      const angle=Math.atan2(-fy,fx)*180/Math.PI;
      const head=Math.min(length,7);
      const arrow=length>0.01 ? `<g transform="rotate(${angle})" fill="currentColor">
        <path d="M0 0 H${length}" stroke="currentColor" stroke-width="2.6"/>
        <path d="M${length} 0 l-${head} -${head*.55} v${head*1.1} Z"/></g>` : "";
      button.setAttribute("aria-pressed",String(j===k));
      button.innerHTML=`<svg viewBox="-34 -34 70 68" aria-hidden="true">
        <circle r="23" fill="none" stroke="currentColor" stroke-opacity=".4" stroke-dasharray="2 2"/>
        <path d="M-23 0H23 M0 -23V23" stroke="currentColor" stroke-opacity=".3"/>
        <text x="26" y="3">X</text><text x="-3" y="-26">Y</text>${arrow}<circle r="2" fill="currentColor"/></svg>
        <span><b>N${c.nodeId} · ${c.state}</b><strong>${fmt(c.normalKn*1000)} N</strong>
        <small>Fx ${fmt(fx*1000)} · Fy ${fmt(fy*1000)}</small></span>`;
    }
  }
  const tracks = host.querySelector<HTMLElement>(".wall-tracks")!;
  const historyLabel = host.querySelector(".wall-key b")!;
  let trackMode:boolean|undefined;
  // Each band covers consecutive saved samples, with no interpolated transitions.
  function makeTracks(adaptive:boolean) {
    if (trackMode === adaptive) return;
    trackMode = adaptive;
    const series = adaptive ? study!.adaptive.steps : study!.steps;
    historyLabel.textContent = `${adaptive ? "Adaptive" : "Uniform"} wall · Saved states`;
    tracks.replaceChildren();
    const states = new Set<string>();
    series[0].contacts.forEach(({nodeId},seat)=>{
      const label = document.createElement("button");
      label.type = "button";
      label.textContent = "N"+nodeId;
      label.onclick = ()=>changeFace(seat);
      const track = document.createElement("div");
      let first = 0;
      while (first < series.length) {
        const state = series[first].contacts[seat].state;
        states.add(state);
        const start = first++;
        while (first < series.length && series[first].contacts[seat].state === state) first++;
        const band = document.createElement("button");
        band.type = "button";
        band.dataset.state = state;
        band.style.flex = String(first-start);
        band.title = `N${nodeId} · ${state} · steps ${start}–${first-1}`;
        band.setAttribute("aria-label",band.title);
        band.onclick = ()=>{ changeFace(seat); go(start); };
        track.append(band);
      }
      tracks.append(label,track);
    });
    host.querySelectorAll<HTMLElement>(".wall-key span").forEach(el=>el.hidden=!states.has(el.dataset.state!));
  }
  const effort = host.querySelector<HTMLElement>(".wall-effort")!;
  const stats = study.adaptive;
  const maxSolves = Math.max(...stats.solvesPerStep);
  const bars = stats.solvesPerStep.map((count,k)=>{
    const bar = document.createElement("i");
    bar.style.height = Math.max(2,100*count/maxSolves)+"%";
    bar.title = `Step ${k} · ${count} contact solves`;
    bar.onclick = ()=>go(k);
    effort.querySelector(".wall-bars")!.append(bar);
    return bar;
  });
  const graph = host.querySelector<HTMLElement>(".wall-plot")!;
  const caption = host.querySelector(".wall-readout strong")!;
  const note = host.querySelector(".wall-readout span")!;
  const body = host.querySelector("tbody")!;
  const delta = host.querySelector("tfoot tr") as HTMLTableRowElement;
  const slider = host.querySelector("input")!;
  study.steps[0].contacts.forEach(c=>face.add(new Option("N"+c.nodeId)));
  const last = study.steps.length-1;
  const x = (i:number)=>64+488*i/last;
  let frame = 0, selected = 0, worst = 0;
  face.onchange = ()=>changeFace(face.selectedIndex);
  comparison.onchange = metric.onchange = ()=>render(frame,selected);
  slider.oninput = ()=>go(Number(slider.value));
  jump.onclick = ()=>go(worst);
  download.onclick = ()=>save(comparison.selectedIndex ? "adaptive":"uniform");
  graph.onclick = event => {
    const svg = graph.querySelector("svg")!;
    const screen = svg.getScreenCTM();
    if (!screen) return;
    const pos = new DOMPoint(event.clientX,event.clientY).matrixTransform(screen.inverse());
    go(Math.min(last, Math.max(0, Math.round((pos.x-64)*last/488))));
  };
  function render(i:number,j:number) {
    frame = i;
    face.selectedIndex = selected = j;
    slider.value = String(i);
    const adaptive = comparison.selectedIndex !== 0;
    makeTracks(adaptive);
    showReactions(i,j,adaptive);
    tracks.style.setProperty("--at", ((i+.5)*100/(last+1))+"%");
    Array.from(tracks.children).forEach((el,k)=>el.classList.toggle("selected",k===2*j));
    const sameModel = comparison.selectedIndex === 1;
    const main = adaptive ? "Adaptive" : "Wall";
    const other = sameModel ? "Uniform" : "Beam";
    download.textContent = adaptive ? "Export adaptive CSV" : "Export wall CSV";
    effort.hidden = !adaptive;
    if (adaptive) {
      effort.querySelector("span")!.textContent = `Step ${i} · ${stats.solvesPerStep[i]} solves of ${stats.solves} total · Local tolerance ${stats.toleranceN} N · Accumulated error unknown`;
      bars.forEach((bar,k)=>bar.classList.toggle("current",k===i));
    }
    const reference = (sameModel ? study!.steps : data.steps).map(s=>s.contacts[j]);
    const wall = (adaptive ? stats.steps : study!.steps).map(s=>s.contacts[j]);
    const value = (c:typeof wall[number]) => metric.selectedIndex ? c.openingM*1e6 : c.normalKn*1000;
    const deltas = wall.map((c,k)=>Math.abs(value(c)-value(reference[k])));
    const max = Math.max(...deltas);
    worst = deltas.indexOf(max);
    const changed = wall.filter((c,k)=>c.state!==reference[k].state).length;
    note.textContent = `Max |Δ| ${fmt(max)} ${metric.selectedIndex ? "µm" : "N"} at step ${worst} · ${changed}/${last+1} states differ`;
    caption.textContent = `N${wall[i].nodeId} · Step ${i} of ${last} · ${fmt(data.steps[i].pressurePa/1e6)} MPa`;
    body.replaceChildren();
    for (const [name,c] of [[main,wall[i]],[other,reference[i]]] as const) {
      const row = body.insertRow();
      for (const text of [name,c.state,fmt(1000*c.normalKn),fmt(1e6*c.openingM)]) row.insertCell().textContent = text;
    }
    const signed = (v:number)=> (v>0 ? "+" : "")+fmt(v);
    delta.cells[2].textContent = signed(1000*(wall[i].normalKn-reference[i].normalKn));
    delta.cells[3].textContent = signed(1e6*(wall[i].openingM-reference[i].openingM));
    const peak = Math.max(...wall.map(value),...reference.map(value));
    const y = (c:typeof wall[number]) => peak>0 ? 116-94*value(c)/peak : 116;
    const plot = (series:typeof wall) => series.map((c,k)=>x(k)+","+y(c)).join(" ");
    const ticks = Array.from({length:data.cycles*2+1},(_,k)=>x(k*data.stepsPerLeg));
    graph.innerHTML = `<svg viewBox="0 0 580 146" role="img" aria-label="${metric.selectedOptions[0].text} by pressure step, solid ${main} and dashed ${other}">
      <g stroke="var(--border)" fill="none"><path d="M64 22H552 M64 69H552 M64 116H552"/>
        ${ticks.map(u=>`<path d="M${u} 22V116"/>`).join("")}</g>
      <g text-anchor="end"><text x="57" y="120">0</text>${peak>0?`<text x="57" y="26">${fmt(peak)}</text>`:""}</g>
      <g text-anchor="middle">${ticks.map((u,k)=>`<text x="${u}" y="135">${k*data.stepsPerLeg}</text>`).join("")}</g>
      <g fill="none" stroke-width="2.3" stroke-linejoin="round">
        <polyline points="${plot(reference)}" stroke="var(--warn)" stroke-dasharray="5 4"/>
        <polyline points="${plot(wall)}" stroke="var(--accent)"/></g>
      <path d="M${x(i)} 15V118" stroke="var(--text-muted)"/>
      <circle cx="${x(i)}" cy="${y(reference[i])}" r="4" fill="var(--warn)"/>
      <circle cx="${x(i)}" cy="${y(wall[i])}" r="4" fill="var(--accent)"/></svg>`;
  }
  return render;
}
