import { Box3, Vector3 } from "three";
import { DEFAULT_CONSTRAINTS, type PipingNetwork } from "./types.ts";
import type { RouteRack } from "./bypass-rack.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { closePipePairs, pipeSpans } from "./bypass-pipe-clearance.ts";
import { nearestBox } from "./bypass-clearance.ts";

interface MoveClearance {
  conflicts: {ids:number[]; message:string}[];
  warnings: string[];
}

export function clearanceSpans(net:PipingNetwork,runs:PipingNetwork['edges'],clearance:number,warnings:Set<string>,checkEquipment=true) {
  const spans=pipeSpans(net,runs,clearance,e=>{
    if (e.kind.kind!=="pipe") {
      if(checkEquipment) warnings.add("Check pump and valve bodies separately.");
      return;
    }
    const section=net.stressData?.sections?.[e.id];
    if (section?.rigidMassKg!=null || section?.bendArc || net.stressData?.miterBends?.[e.id]) {
      warnings.add("Imported link or special bend excluded at E"+e.id+".");
      return;
    }
    const od=section?.odM??exactPipeOdM(e.kind.dn);
    const jacket=section?.insulationThicknessM??e.kind.insulationThicknessM??0;
    if (od===undefined || !Number.isFinite(od) || od<=0 || !Number.isFinite(jacket) || jacket<0) {
      warnings.add("Unknown OD or insulation at E"+e.id+". Check manually.");
      return;
    }
    return od/2+jacket;
  });
  const arcs=new Set(spans.map(s=>s.bendNode));
  for (const edge of net.edges) {
    if (edge.kind.kind==="pipe" && edge.kind.bendRadiusM && !arcs.has(edge.to))
      warnings.add("No rounded envelope at N"+edge.to+". Check bend geometry.");
  }
  return spans;
}

// Check the proposed pose, including connections stretched by the edit.
// No assumption that reported conflicts were absent before the move.
export function moveClearance(net:PipingNetwork, movingNodes:ReadonlySet<number>, rack?:RouteRack, added?:PipingNetwork["edges"]):MoveClearance {
  const conflicts:MoveClearance["conflicts"]=[];
  const warnings=new Set<string>();
  const runs=added ?? net.edges.filter(e=>movingNodes.has(e.from) || movingNodes.has(e.to));
  if (!runs.length) return {conflicts,warnings:["No affected pipes to check."]};
  const clearance=DEFAULT_CONSTRAINTS.minClearanceM;
  try {
    if (new Set(net.nodes.map(n=>n.id)).size!==net.nodes.length ||
        new Set(net.edges.map(e=>e.id)).size!==net.edges.length) throw Error("Duplicate IDs.");
    const spans=clearanceSpans(net,runs,clearance,warnings);
    // Span bounds already include half the requested gap. Only test chords
    // when the expanded obstacle can reach the insulated line or bend.
    if (rack?.omitted) warnings.add(`${rack.omitted} rack members omitted · Axis only or unsupported.`);
    for (const [boxes,steel] of [[net.obstacles,false],[rack?.boxes??[],true]] as const) for (const box of boxes) {
      const margin=box.marginM??0, name=box.name||box.id;
      if (!Number.isFinite(margin) || margin<0 || ![0,1,2].every(i=>
        Number.isFinite(box.min[i]) && Number.isFinite(box.max[i]) && box.min[i]<=box.max[i])) {
        warnings.add("Invalid "+(steel?"profile ":"obstacle ")+name+" excluded.");
        continue;
      }
      const bounds=new Box3(new Vector3(...box.min),new Vector3(...box.max)).expandByScalar(margin+clearance/2);
      const seen=new Set<number>();
      for (const {edge,selected,points,pad,bounds:span} of spans) {
        if (!selected || seen.has(edge.id) || !bounds.intersectsBox(span)) continue;
        for (let i=1;i<points.length;i++) {
          const hit=nearestBox(points[i-1].toArray(),points[i].toArray(),box);
          if (hit.distance>=pad+margin+clearance) continue;
          seen.add(edge.id);
          conflicts.push({ids:[edge.id],message:"E"+edge.id+(steel?" near ":" near obstacle ")+name});
          break;
        }
      }
    }
    for (const [a,b] of closePipePairs(spans,clearance))
      conflicts.push({ids:[a,b],message:"E"+a+" near E"+b});
  } catch (error) {
    warnings.add("Incomplete clearance preview. "+String(error));
  }
  return {conflicts,warnings:[...warnings]};
}
