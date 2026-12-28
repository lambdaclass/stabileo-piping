import { Vector3, type Camera } from "three";
import type { Vec3 } from "./types.ts";

export interface ReviewMark {
  nodeId: number;
  label?: string;
  tone: "a" | "b" | "open" | "seated" | "slide" | "pending" | "screen";
  vector?: Vec3;
  selected?: boolean;
  flangeEquipment?: number;
  /** Exact undeformed station in plant coordinates for a displacement reading. */
  positionM?: Vec3;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,String(value));
  return node;
}

// Screen-space annotations at undeformed stations. Both cases use the same
// 3D magnitude scale before orthographic projection, even when isolated.
export class ReviewOverlay {
  private layer = svg("svg", {class:"review-overlay", "aria-hidden":"true"});
  private marks: ReviewMark[] = [];
  private maximum = 0;

  constructor(stage: HTMLElement) { stage.append(this.layer); }

  set(marks: ReviewMark[]) {
    this.marks = marks;
    this.maximum = marks.reduce((max,m) => m.vector ? Math.max(max,Math.hypot(...m.vector)) : max,0);
    this.layer.replaceChildren();
  }

  draw(camera: Camera, nodes: {id:number;position:Vec3}[], bends: ReadonlyMap<number,{midpoint: Vector3}>, visible: (id:number, p:Vector3) => boolean,
    flangeCenter?: (equipment:number, node:number) => Vector3 | undefined) {
    if (!this.marks.length) return;
    const w = this.layer.clientWidth, h = this.layer.clientHeight;
    const px = Math.min(94,h*.15,w*.1) / (this.maximum || 1);
    const inverse = camera.quaternion.clone().invert();
    const points = new Map(nodes.map(n => [n.id,n.position]));
    const content = document.createDocumentFragment();
    const labels: SVGElement[] = [];
    const occupied: number[][] = [];
    for (const mark of this.marks) {
      const pos = points.get(mark.nodeId);
      if (!pos) continue;
      const joint = mark.flangeEquipment == null ? undefined : flangeCenter?.(mark.flangeEquipment,mark.nodeId);
      const p = mark.positionM ? new Vector3(...mark.positionM)
        : joint?.clone() ?? bends.get(mark.nodeId)?.midpoint.clone() ?? new Vector3(...pos);
      if (!visible(mark.nodeId,p)) continue;
      p.project(camera);
      if (Math.max(Math.abs(p.x),Math.abs(p.y),Math.abs(p.z)) > 1) continue;
      const x = (p.x+1)*w/2, y = (1-p.y)*h/2;
      const group = svg("g", {class:"mark-"+mark.tone,"data-node":mark.nodeId,transform:"translate("+x+" "+y+")"});
      content.append(group);
      if (mark.vector) {
        const v = new Vector3(...mark.vector).applyQuaternion(inverse).multiplyScalar(px);
        const d = Math.hypot(v.x,v.y);
        if (d > .5) {
          const head = Math.min(11,d*.5), a = head*.48;
          const arrow = svg("g",{transform:"rotate("+(-Math.atan2(v.y,v.x)*180/Math.PI)+")"});
          arrow.append(svg("line",{x2:d,"stroke-width":mark.tone==="a"?4:2.5,"stroke-dasharray":mark.tone==="b"?"5 3":"none"}),
            svg("polygon",{points:d+",0 "+(d-head)+","+a+" "+(d-head)+","+(-a)}));
          group.append(arrow);
        } else if (v.length() > .5) {
          group.append(svg("circle",{r:6,fill:"none","stroke-width":2}),v.z>0 ? svg("circle",{r:1.6}) : svg("path",{d:"M-3 -3L3 3M-3 3L3 -3", "stroke-width":1.5}));
        }
      }
      if (joint && mark.selected) {
        group.append(svg("circle",{r:15,fill:"none","stroke-width":2,"stroke-dasharray":"18 5.56"}),
          svg("circle",{r:3,stroke:"#102532"}));
      } else if (mark.selected || !mark.vector) group.append(svg("circle",{r:10,fill:"none","stroke-width":2}));
      if (!mark.label) continue;
      const width = 14 + mark.label.length*6.9;
      const lead = joint && mark.selected ? Math.min(w*.2,160) : 18;
      const left = Math.max(2,Math.min(w-width-2,x+lead));
      // Keep the entire projected shaft and head of both cases clear. Reserve
      // a band above or below the node even if the other case points back.
      let above = 0, below = 0;
      if (mark.vector) {
        for (const other of this.marks) {
          if (other.nodeId !== mark.nodeId || !other.vector) continue;
          const rise = new Vector3(...other.vector).applyQuaternion(inverse).y * px;
          above = Math.max(above,rise);
          below = Math.max(below,-rise);
        }
      }
      const offsets = [-41-above,19+below,-66-above,44+below];
      if(joint && mark.selected) offsets.unshift(-lead,lead);
      const top = offsets.map(t=>t+y).find(t=> t>=2 && t+22<h &&
        occupied.every(([lx,ly,lw])=> left+width<lx || lx+lw<left || Math.abs(ly-t)>23));
      if (top===undefined) continue;
      occupied.push([left,top,width]);
      const badge = svg("g",{class:"mark-"+mark.tone});
      const text = svg("text",{x:left+7,y:top+15,stroke:"none"});
      text.textContent = mark.label;
      badge.append(svg("line",{x1:x,y1:y,x2:Math.max(left+6,Math.min(left+width-6,x)),y2:top+11}),svg("rect",{x:left,y:top,width,height:22,rx:3,fill:"#102532"}),text);
      labels.push(badge);
    }
    this.layer.replaceChildren(content,...labels);
  }
}
