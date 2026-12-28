import { flangePanel, type FlangeContext } from "./flange-panel.ts";
import type { LoadPath } from "./load-path.ts";
import type { ReviewMark } from "./review-overlay.ts";
import type { LoadCase } from "./load-cases.ts";
import type { SupportLoadSheet, Vec3 } from "./types.ts";
import { seatChange, seatOpening } from "./support-seats.ts";
import type { TeeComparison } from "./tee-comparison.ts";
import { Units } from "./units.ts";

// A :has() selector on the whole workbench can force the browser to
// reconsider every grid cell on an unrelated control change. Keep layout
// state in sync here, before focus or a viewer resize reads the new geometry.
export function setReviewVisibility(panel: HTMLElement, visible: boolean) {
  panel.hidden = !visible;
  document.getElementById("app")!.classList.toggle(panel.id + "-open", visible);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") {
  const item = document.createElement(tag);
  item.textContent = text;
  item.className = cls;
  return item;
}

function button(label: string, action: () => void, cls = "btn btn-xs") {
  const b = el("button", label, cls);
  b.type = "button";
  b.onclick = action;
  return b;
}

function pair(label: string, value: string) {
  const p = el("div", "", "review-pair");
  p.append(el("span", label), el("strong", value));
  return p;
}

// Plot the same discrete samples as the slider. Keep zero on the baseline,
// including for a permanently closed contact.
function gapPlot(path: LoadPath, gapIndex: number, index: number) {
  const gap = path.steps[index].contacts[gapIndex];
  const values = path.steps.map(s => s.contacts[gapIndex].openingM*1000);
  const peak = Math.max(...values);
  const chart = el("div","","gap-chart");
  chart.append(pair("N"+gap.nodeId+" / G"+gap.gapId+" · Opening","Peak "+peak.toFixed(3)+" mm"));
  const ns = "http://www.w3.org/2000/svg";
  const plot = document.createElementNS(ns,"svg");
  plot.setAttribute("viewBox","0 0 320 80");
  plot.setAttribute("aria-hidden","true");
  const x = (i:number) => 5+310*i/(values.length-1);
  const y = (v:number) => 71-62*v/(peak || 1);
  for (let i=0; i<values.length; i+=path.stepsPerLeg) {
    const line = document.createElementNS(ns,"path");
    line.setAttribute("d","M"+x(i)+" 4V74");
    line.setAttribute("stroke","var(--border)");
    plot.append(line);
  }
  const curve = document.createElementNS(ns,"polyline");
  curve.setAttribute("points",values.map((v,i)=>x(i)+","+y(v)).join(" "));
  curve.setAttribute("stroke","var(--active)");
  curve.setAttribute("stroke-width","2");
  curve.setAttribute("fill","none");
  const cursor = document.createElementNS(ns,"circle");
  cursor.setAttribute("cx",String(x(index)));
  cursor.setAttribute("cy",String(y(values[index])));
  cursor.setAttribute("r","4");
  cursor.setAttribute("fill","var(--active)");
  plot.append(curve,cursor);
  chart.append(plot);
  // A local section on the actual solver normal. Both the reference line
  // and the moving face use the same scale throughout the complete path.
  const range = Math.max(peak,gap.initialGapM*1000);
  const percent = (metres:number) => range>0 ? 70*metres*1000/range : 0;
  const section = el("div","","gap-section");
  const face = el("span","Pipe");
  face.style.bottom = (12+percent(gap.openingM))+"%";
  const reference = el("i");
  reference.style.bottom = (12+percent(gap.initialGapM))+"%";
  const bearing = el("span","Seat");
  section.append(reference,face,bearing);
  const info = el("div");
  const mm = (m:number) => (m*1000).toFixed(3)+" mm";
  info.append(pair("Initial",mm(gap.initialGapM)),pair("Relative Δn",mm(gap.relativeM)),
    pair("Open",mm(gap.openingM)),el("div","n = ["+gap.normal.map(v=>+v.toFixed(3)).join(", ")+"]","review-muted"));
  const inset=el("div","","contact-section");
  inset.append(section,info);
  chart.append(inset);
  return chart;
}

type Pick = { kind: "edge" | "node"; id: number };

// Temporarily masks the other docks. Their content, sizes and open state survive the review.
export class ReviewSide {
  private root = document.getElementById("review-side")!;
  private timer?: number;
  private flange?: ReturnType<typeof flangePanel>;
  private primary?: LoadCase;
  private updatePrimary?: (next:LoadCase) => void;
  get reactionCase() { return this.primary; }
  private sync?: (pick: Pick) => void;
  get open() { return !this.root.hidden; }

  constructor(private select: (pick: Pick, zoom: boolean) => void, private marks: (marks:ReviewMark[]) => void, private units: () => Units) {
    matchMedia("(width < 1000px)").onchange = e => { if (e.matches) this.close(); };
  }

  close() {
    if (!this.open) return;
    this.flange?.close();
    this.flange = undefined;
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.primary = undefined;
    this.updatePrimary = undefined;
    this.marks([]);
    document.getElementById("btn-vectors")!.setAttribute("aria-pressed","false");
    setReviewVisibility(this.root, false);
    this.sync = undefined;
    this.root.replaceChildren();
  }

  followCase(next: LoadCase | undefined) {
    if (!this.primary || this.primary === next) return;
    if (next) this.updatePrimary?.(next);
    else this.close();
  }

  follow(pick: Pick) { this.sync?.(pick); }

  private start(title: string, back: string, restore: () => void) {
    this.close();
    const header = el("header");
    header.append(el("strong", title), button(back, restore));
    const close = button("×", () => this.close());
    close.setAttribute("aria-label", "Close side review");
    header.append(close);
    this.root.append(header);
    setReviewVisibility(this.root, true);
    this.root.scrollTop = 0;
    close.focus({ preventScroll: true });
  }

  closeFlanges() { if (this.flange) this.close(); }

  flanges(ctx: FlangeContext) {
    this.start("Flange Engineering", "Done", () => this.close());
    this.flange = flangePanel(this.root,ctx,id=>this.select({kind:"node",id},false),this.marks);
    this.sync = this.flange.follow;
  }

  showSeats(sheet: SupportLoadSheet, nodeId: number, restore: () => void, installed = false) {
    const seats = sheet.supports.flatMap(r => r.verticalSeat ? [{id:r.nodeId, seat:r.verticalSeat}] : []);
    let index = seats.findIndex(s => s.id === nodeId);
    if (index < 0) return;
    this.start("Vertical seats", "Full table", restore);
    const units = this.units();
    const summary = el("section");
    const bar = el("div", "", "review-line");
    const mode = el("select");
    mode.setAttribute("aria-label", "Seat overlay case");
    mode.add(new Option("Operating OPE", "operating"));
    mode.add(new Option("Installed SUS", "sustained"));
    mode.value = installed ? "sustained" : "operating";
    bar.append(el("strong", "Sheet · " + sheet.conditionId), mode);
    const detail = el("div");
    summary.append(bar, detail);
    const list = el("div", "", "review-list");
    const rows = seats.map(({id}) => button("", () => this.select({kind:"node", id}, true), "review-row"));
    list.append(el("div", "Support · SUS → OPE", "review-cap"), ...rows);
    this.root.append(summary, list, el("footer", "Separate reference solves for this sheet. Markers show the selected reference on undeformed geometry. Unknown states have no marker."));

    const draw = () => {
      const operating = mode.value === "operating";
      const {id, seat} = seats[index];
      const value = (m?: number) => m === undefined ? "—" : seatOpening(units, m) + " " + units.label("displacement");
      detail.replaceChildren(el("div", "N" + id + " · " + seatChange(seat), "review-cap"),
        pair("Installed · " + seat.sustained, value(seat.sustainedOpeningM)),
        pair("Operating · " + seat.operating, value(seat.operatingOpeningM)),
        el("div", "Opening relative to the support base", "review-muted"));
      const marks: ReviewMark[] = [];
      seats.forEach(({id, seat}, i) => {
        const row = rows[i];
        row.replaceChildren(el("b","N" + id), el("span",seat.sustained), el("span",seat.operating), el("strong",seatChange(seat)));
        row.setAttribute("aria-pressed", String(i === index));
        const state = operating ? seat.operating : seat.sustained;
        if (state === "unknown") return;
        const mark: ReviewMark = {
          nodeId: id, tone: state === "open" ? "open" : "seated",
          label: "N" + id + (operating ? " · OPE " : " · SUS ") + state,
        };
        // Draw the selected label first when two screen-space labels compete.
        if (i === index) marks.unshift(mark);
        else marks.push(mark);
      });
      this.marks(marks);
    };
    mode.onchange = draw;
    this.sync = pick => {
      if (pick.kind !== "node") return;
      const i = seats.findIndex(s => s.id === pick.id);
      if (i < 0 || i === index) return;
      index = i;
      draw();
      rows[i].scrollIntoView({block:"nearest"});
    };
    draw();
  }

  tees(data: TeeComparison, rest: (id: number) => boolean, restore: () => void) {
    this.start("Welding tees", "Full table", restore);
    const summary = el("section");
    const title = el("div", "", "review-line");
    const condition = el("strong", data.conditionId);
    const unit = el("select");
    unit.setAttribute("aria-label", "Side stress units");
    unit.add(new Option("MPa", "SI"));
    unit.add(new Option("psi", "English"));
    unit.value = this.units().system;
    const detail = el("div");
    const table = el("div", "", "review-list");
    const zoom = button("Zoom", () => this.select({kind:"edge", id:data.legs[index].edgeId}, true));
    title.append(condition, unit, zoom);
    summary.append(title,detail);
    this.root.append(summary);
    const marks: ReviewMark[] = [];
    for (const c of data.contacts) {
      const state = (sus: boolean, ope: boolean) =>
        sus === ope ? (ope ? "Closed" : "Open") : sus ? (rest(c.nodeId) ? "Lift-off" : "Opens") : "Closes";
      const flex = state(c.flexibleSusClosed,c.flexibleOpeClosed);
      const rigid = state(c.rigidSusClosed,c.rigidOpeClosed);
      const contact = button("", () => this.select({kind:"node",id:c.nodeId},true), "review-contact");
      contact.append(el("strong", "N" + c.nodeId + " · " + (rigid === flex ? flex + " · Both models" : "Contact differs")),
        el("div", "Gap " + c.gapId + " · Installed SUS → OPE" + (rigid === flex ? "" : " · Rigid " + rigid + " / Flexible " + flex)));
      if (rigid !== flex || c.flexibleSusClosed !== c.flexibleOpeClosed) contact.classList.add("changed");
      if (contact.classList.contains("changed")) marks.push({nodeId:c.nodeId,tone:"open",
        label:"N"+c.nodeId+" · "+(rigid===flex?flex:"Contact differs")});
      this.root.append(contact);
    }
    this.marks(marks);
    const note = el("footer","Diagnostic only · Selected condition, excluding ranges between conditions. Appendix D values are run-end ranges. See Full table for assumptions and export.");
    if (data.warnings.length) {
      const warnings = el("details");
      warnings.append(el("summary",data.warnings.length + " solver notes"), ...data.warnings.map(w => el("p",w)));
      note.prepend(warnings);
    }
    this.root.append(table, note);
    let index = 0;
    const rows = data.legs.map((leg,i) => button("", () => {
      draw(i);
      this.select({kind:"edge",id:leg.edgeId},false);
    }, "review-row"));
    const draw = (i: number) => {
      index = i;
      const leg = data.legs[i];
      const units = new Units(unit.value === "SI" ? "SI" : "English");
      const fmt = (x:number) => units.value("stress",x).toLocaleString("en-US",{minimumFractionDigits:1,maximumFractionDigits:1});
      detail.replaceChildren(el("div", "N" + leg.nodeId + " / E" + leg.edgeId + " · " + leg.side + " · B31J-2017", "review-cap"),
        el("div",fmt(leg.edgeSeMpa) + " " + units.label("stress"),"review-big"),
        el("div","Edge Sᴇ · " + (leg.edgeSupportState ?? "single") + " SUS","review-muted"));
      if (leg.historicalRun && leg.flexibleRun) {
        detail.append(el("div","Appendix D · run end", "review-cap"),
          pair("Rigid tees",fmt(leg.historicalRun.seMpa)),pair("Flexible tees",fmt(leg.flexibleRun.seMpa)));
      } else detail.append(el("p","Appendix D comparison applies to run ends only."));
      const heading = "All legs · B31J Sᴇ (" + units.label("stress") + ")";
      if (!table.firstChild) table.append(el("div",heading,"review-cap"),...rows);
      else table.firstChild.textContent = heading;
      data.legs.forEach((l,j) => {
        const row = rows[j];
        row.replaceChildren(el("span","N"+l.nodeId),el("b","E"+l.edgeId),el("span",l.side),el("strong",fmt(l.edgeSeMpa)));
        row.setAttribute("aria-pressed",String(j===i));
      });
    };
    this.sync = pick => {
      if (pick.kind !== "edge") return;
      const i = data.legs.findIndex(l => l.edgeId === pick.id);
      if (i >= 0 && data.legs[index].edgeId !== pick.id) draw(i);
    };
    unit.onchange = () => draw(index);
    draw(0);
  }

  reactions(cases: LoadCase[], current: LoadCase, units: Units, change: (key:string) => void, table: () => void) {
    this.start("Support reactions", "Report", table);
    const trigger = document.getElementById("btn-vectors")!;
    trigger.setAttribute("aria-pressed","true");
    const choices = cases.filter(c => c.reactions?.length);
    const controls = el("section");
    const makeChoice = (name:string) => {
      const row = el("label","","review-line");
      const select = el("select");
      select.setAttribute("aria-label","Reaction case " + name);
      const badge = el("b",name,"case-badge mark-" + name.toLowerCase());
      row.append(badge,select);
      controls.append(row);
      return select;
    };
    const primary = makeChoice("A"), secondary = makeChoice("B");
    const option = (c:LoadCase) => new Option([c.name,c.type,c.conditionId,c.variantOf?"held":"",c.combo].filter(Boolean).join(" · "),c.key);
    primary.replaceChildren(...choices.map(option));
    this.primary = current;
    primary.value = current.key;
    const setOther = (key?:string) => {
      const others = choices.filter(c=>c.key!==primary.value);
      secondary.replaceChildren(new Option("Single case",""), ...others.map(option));
      secondary.value = others.find(c=>c.key===key)?.key ?? "";
    };
    setOther(choices.find(c=>c.key!==current.key && c.conditionId===current.conditionId && !c.variantOf)?.key);
    const kind = el("select");
    kind.setAttribute("aria-label","Reaction quantity");
    kind.add(new Option("Force · "+units.label("force"),"force"));
    kind.add(new Option("Moment · "+units.label("moment"),"moment"));
    const detail = el("div");
    const list = el("div","","review-list");
    const scope = el("footer");
    let selected: number | undefined;
    const tools = el("div","","review-line");
    tools.append(kind,button("Zoom", () => { if (selected != null) this.select({kind:"node",id:selected},true); }));
    controls.append(tools,detail);
    this.root.append(controls,list,scope);
    const draw = () => {
      const a = choices.find(c=>c.key===primary.value)!;
      const b = choices.find(c=>c.key===secondary.value);
      const q = kind.value === "force" ? "force" : "moment";
      const values = (c?:LoadCase) => new Map(c?.reactions?.map(r => [r.nodeId,q==="force"?r.forceKn:r.momentKnm]));
      const av = values(a), bv = values(b);
      const norm = (v?:Vec3) => v ? Math.hypot(...v) : undefined;
      const rows = Array.from(new Set([...av.keys(),...bv.keys()])).map(id => {
        const x = norm(av.get(id)), y = norm(bv.get(id));
        return {id,x,y,peak:Math.max(x??0,y??0)};
      }).sort((x,y)=>y.peak-x.peak);
      const fmt = (n?:number) => units.fmt(q,n,units.system==="SI"?3:1);
      if (selected == null || !(av.has(selected)||bv.has(selected))) selected = rows[0].id;
      const x = av.get(selected), y = bv.get(selected);
      const grid = (first:string,one:string,two:string,delta:string) => {
        const line = el("div","","reaction-grid");
        line.append(el("b",first),el("span",one),el("span",two),el("span",delta));
        return line;
      };
      detail.replaceChildren(el("div","N"+selected+" · Global "+units.label(q),"review-cap"),grid("Axis","A","B","B − A"));
      ["X","Y","Z"].forEach((axis,i)=> detail.append(grid(axis,fmt(x?.[i]),fmt(y?.[i]),fmt(x && y ? y[i]-x[i] : undefined))));
      const max = rows[0].peak;
      const note = el("div","Shared scale · Peak "+fmt(max)+" "+units.label(q),"review-muted");
      detail.append(note);
      if (a.verified===false || b?.verified===false || a.type==="OCC" || b?.type==="OCC") {
        detail.prepend(el("p","Occasional reactions use the linear model. "+[a,b].filter(c=>c?.verified===false).map(c=>c!.name+" unverified").join(" · "),"review-caution"));
      }
      list.replaceChildren(el("div","Resultants · "+units.label(q),"review-cap"), grid("Node","A","B","|B| − |A|"));
      const marks: ReviewMark[] = [];
      for (const r of rows) {
        const active = r.id===selected;
        const row = button("",()=>this.select({kind:"node",id:r.id},false),"review-row");
        row.setAttribute("aria-pressed",String(active));
        row.append(grid("N"+r.id,fmt(r.x),fmt(r.y),fmt(r.x!=null && r.y!=null?r.y-r.x:undefined)));
        list.append(row);
        for (const tone of ["a","b"] as const) {
          const vector = (tone==="a"?av:bv).get(r.id);
          if (!vector) continue;
          const first = tone==="a" || !av.has(r.id);
          marks.push({nodeId:r.id,vector,tone,selected:first&&active,label:first && active ? "N"+r.id+" · A "+fmt(r.x)+(b?" / B "+fmt(r.y):"")+" "+units.label(q) : undefined});
        }
      }
      this.marks(marks);
      scope.textContent = "Support on pipe · Global XYZ, Z up. Solid A and dashed B show projected " + q +
        " vectors on undeformed geometry. " + ([a,b].some(c=>c?.type==="OPE")?"OPE includes reaction modulus adjustment. ":"") +
        "A dash in the table means unavailable.";
    };
    this.sync = pick => {
      if (pick.kind==="node" && selected!==pick.id) {
        selected = pick.id;
        draw();
        list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:"nearest"});
      }
    };
    this.updatePrimary = next => {
      // Only reuse reactions from the same solved set. A fresh solve closes the review.
      if (!choices.includes(next)) { this.close(); return; }
      const other = secondary.value === next.key ? current.key : secondary.value;
      this.primary = current = next;
      primary.value = next.key;
      setOther(other);
      draw();
    };
    primary.onchange = () => change(primary.value);
    secondary.onchange = kind.onchange = draw;
    draw();
  }

  contacts(path: LoadPath, source: HTMLInputElement, rest: (id:number)=>boolean, scope:string) {
    this.start("Contact playback", "Load plot", () => {
      this.close();
      source.focus();
      source.scrollIntoView({block:"nearest"});
    });
    const summary = el("section");
    const caption = el("div",path.conditionId + " · SUS → OPE → SUS","review-cap");
    const step = el("div");
    const plot = el("div");
    let gapIndex = 0;
    const initial = new Set(path.steps[0].contacts.filter(g=>g.closed).map(g=>g.gapId));
    const slider = el("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = source.max;
    slider.value = source.value;
    slider.setAttribute("aria-label","Contact step");
    const list = el("div","","review-list");
    const tools = el("div","","review-line");
    const play = button("Play",()=>{
      if (this.timer != null) { pause(); return; }
      if (slider.value === slider.max) seek(0);
      play.textContent = "Pause";
      this.timer = window.setInterval(()=>{
        seek(slider.valueAsNumber+1);
        if (slider.value === slider.max) pause();
      }, Math.max(100, Math.min(500,2400/path.stepsPerLeg)));
    });
    const pause = () => {
      window.clearInterval(this.timer);
      this.timer = undefined;
      play.textContent = "Play";
    };
    const jump = (text:string,n:number) => button(text,()=>{ pause(); seek(n); });
    const jumps = el("div","","review-line");
    for (let i=0; i<path.steps.length; i+=path.stepsPerLeg) {
      jumps.append(jump(i===0?"Initial SUS":(path.steps[i].factor?"OPE ":"SUS ")+Math.ceil(i/(2*path.stepsPerLeg)),i));
    }
    tools.append(play,slider);
    summary.append(caption,step,plot,tools,jumps);
    const foot = el("footer",scope+" · Discrete equilibrium steps on undeformed geometry. Openings include initial clearance. Refine steps to check contact changes.");
    const warnings = el("details");
    warnings.append(el("summary",path.warnings.length+" solver notes"),...path.warnings.map(w=>el("p",w)));
    if (path.warnings.length) foot.prepend(warnings);
    this.root.append(summary,list,foot);
    const seek = (index:number) => {
      slider.value = source.value = String(index);
      source.dispatchEvent(new Event("input"));
      const current = path.steps[index];
      const name = source.getAttribute("aria-valuetext")!;
      slider.setAttribute("aria-valuetext",name);
      step.replaceChildren(el("strong", name),el("div",current.closedGaps+" of "+current.contacts.length+" closed · "+current.slidingGaps+" sliding","review-muted"));
      const marks: ReviewMark[] = [];
      list.replaceChildren(el("div","Contact state · opening (mm)","review-cap"));
      plot.replaceChildren(gapPlot(path,gapIndex,index));
      for (const [i,c] of current.contacts.entries()) {
        const lifted = !c.closed && rest(c.nodeId) && initial.has(c.gapId);
        const state = c.sliding ? "Sliding" : c.closed ? "Closed" : lifted ? "Lift-off" : "Open";
        const opening = (c.openingM*1000).toFixed(3);
        const row = button("",()=>{
          pause();
          gapIndex = i;
          seek(index);
          this.select({kind:"node",id:c.nodeId},true);
        },"review-row contact-row");
        row.setAttribute("aria-pressed",String(i===gapIndex));
        row.append(el("b","N"+c.nodeId),el("span","G"+c.gapId),el("span",state),el("strong",opening));
        row.dataset.state = c.closed ? c.sliding?"slide":"seated" : "open";
        list.append(row);
        marks.push({nodeId:c.nodeId, tone:c.closed ? c.sliding?"slide":"seated":"open",
          label:"N"+c.nodeId+" G"+c.gapId+" · "+state+(c.closed?"":" "+opening+" mm")});
      }
      this.marks(marks);
    };
    slider.oninput = () => { pause(); seek(slider.valueAsNumber); };
    seek(slider.valueAsNumber);
  }
}
