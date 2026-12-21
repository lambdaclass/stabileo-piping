import type { ObstacleBox, PipingEdge, PipingNetwork, Vec3 } from "./types.ts";

export type AxisDirection = `${"+" | "-"}${"X" | "Y" | "Z"}`;
export type Direction = AxisDirection | `${AxisDirection}/${AxisDirection}`;

export function routeDirections(normals:AxisDirection[], spatial:boolean):Direction[] {
  const choices:Direction[] = [...normals];
  if (spatial && normals.length===4) {
    for (const a of normals) for (const b of normals)
      if (a[1]!==b[1]) choices.push(`${a}/${b}`);
  }
  return choices;
}

export function translation(direction:string) {
  const axis="XYZ".indexOf(direction[1]), sign=direction[0]==="+" ? 1 : -1;
  const move=(point:Vec3,offset:number):Vec3=>{
    const p:Vec3=[...point];
    p[axis]+=sign*offset;
    return p;
  };
  return {axis,sign,move};
}

// Candidate coordinates only. Every retained route still needs the actual
// insulated pipe, swept elbow and rack checks in bypass().
export function spatialOffsets(net:PipingNetwork, chain:PipingEdge[], boxes:ObstacleBox[],
  first:ReturnType<typeof translation>, second:ReturnType<typeof translation>,
  origin:Vec3, end:Vec3, minimum:number, clearance:number, outer:(e:PipingEdge)=>number) {
  const run=3-first.axis-second.axis;
  const pad=Math.max(...chain.map(outer))+clearance;
  const offsets=[new Set([minimum]),new Set([minimum])];
  function faces(a:Vec3,b:Vec3,extra:number) {
    const gap=pad+extra;
    if (Math.max(a[run],b[run])+gap<Math.min(origin[run],end[run]) ||
        Math.min(a[run],b[run])-gap>Math.max(origin[run],end[run])) return;
    for (const [i,{axis,sign}] of [first,second].entries()) {
      const distance=Math.max(sign*(a[axis]-origin[axis]),sign*(b[axis]-origin[axis]))+gap+0.001;
      if (distance>minimum) offsets[i].add(distance);
    }
  }
  for (const box of boxes) faces(box.min,box.max,box.marginM??0);
  const selected=new Set(chain.map(e=>e.id));
  const points=new Map(net.nodes.map(n=>[n.id,n.position]));
  for (const edge of net.edges) if (!selected.has(edge.id)) {
    const a=points.get(edge.from),b=points.get(edge.to);
    if (a && b) faces(a,b,outer(edge));
  }
  // Retain the nearest stops and the outermost escape on each axis. Bound
  // the grid before forming products, including on very large racks.
  const [xs,ys]=offsets.map(set=>{
    const all=[...set].sort((a,b)=>a-b);
    return all.length<=8 ? all : [...all.slice(0,7),all.at(-1)!];
  });
  const pairs=xs.flatMap(offset=>ys.map(secondOffset=>({offset,secondOffset})));
  return pairs.sort((a,b)=>(a.offset+a.secondOffset)-(b.offset+b.secondOffset) || a.offset-b.offset);
}
