import type { Bypass } from "./bypass.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import type { ObstacleBox } from "./types.ts";

// Two true-scale sections of the straight offset leg. Ignore return elbows,
// where a plane could intersect the route multiple times.
export function obstacleSections(draft:Bypass,clearance:number) {
  if (draft.secondOffset==null) return [];
  const {path,network,radius}=draft;
  const leg=draft.reducers?4:3;
  const start=path[leg],end=path.at(-leg-1)!;
  const along=path[0].findIndex((v,i)=>v!==path.at(-1)![i]);
  const [x,y]=[0,1,2].filter(i=>i!==along);
  const sign=Math.sign(end[along]-start[along]);
  const first=Math.min(start[along],end[along])+radius;
  const last=Math.max(start[along],end[along])-radius;
  if (first>=last || !sign) return [];
  const edges=new Map(network.edges.map(e=>[e.id,e]));
  const origin=path[0];
  const candidates=network.obstacles.flatMap(box=>{
    const a=Math.max(first,box.min[along]), b=Math.min(last,box.max[along]);
    if (a>b) return [];
    const station=(a+b)/2;
    // Prefer planes where the original centreline actually met an obstacle.
    const blocked=[x,y].every(i=>origin[i]>=box.min[i] && origin[i]<=box.max[i]);
    return [{box,station,blocked}];
  }).sort((a,b)=>Number(b.blocked)-Number(a.blocked) || sign*(a.station-b.station));
  const cuts:{station:number;name:string;svg:string}[]=[];
  for (const {box,station} of candidates) {
    if (cuts.some(c=>c.station===station)) continue;
    let outer=0;
    for(let i=leg;i<path.length-leg-1;i++) {
      if (station<Math.min(path[i][along],path[i+1][along]) || station>Math.max(path[i][along],path[i+1][along])) continue;
      const k=edges.get(draft.runIds[i])!.kind;
      if (k.kind!=="pipe") continue;
      outer=Math.max(outer,exactPipeOdM(k.dn)!/2+(k.insulationThicknessM??0));
    }
    if (!(outer>0)) continue;
    const pad=outer+clearance;
    const scale=Math.min(330/(Math.abs(origin[x]-start[x])+2*pad),135/(Math.abs(origin[y]-start[y])+2*pad));
    const px=(v:number)=>200+scale*(v-(start[x]+origin[x])/2);
    const py=(v:number)=>115-scale*(v-(start[y]+origin[y])/2);
    const rect=(b:ObstacleBox,m:number)=>{
      const left=Math.max(0,px(b.min[x]-m)),right=Math.min(400,px(b.max[x]+m));
      const top=Math.max(0,py(b.max[y]+m)),bottom=Math.min(220,py(b.min[y]-m));
      if (left>=right || top>=bottom) return "";
      return '<rect class="'+(m?"bp-margin":"bp-solid")+'" x="'+left+'" y="'+top+'" width="'+(right-left)+'" height="'+(bottom-top)+'"/>';
    };
    const slices=network.obstacles.map(b=>{
      const m=b.marginM??0;
      const distance=Math.max(b.min[along]-station,station-b.max[along]);
      return (m>0 && distance<=m ? rect(b,m) : "")+(distance<=0 ? rect(b,0) : "");
    }).join("");
    const label="XYZ"[along]+" = "+Number(station.toFixed(4))+" m · "+"XYZ"[x]+" → "+"XYZ"[y]+" ↑";
    cuts.push({station,name:box.name||box.id,svg:`<svg x="${cuts.length*404}" width="396" height="220" viewBox="0 0 400 220">
      ${slices}
      <circle class="bp-old" cx="${px(origin[x])}" cy="${py(origin[y])}" r="5"/>
      <circle class="bp-required-gap" cx="${px(start[x])}" cy="${py(start[y])}" r="${pad*scale}"/>
      <circle class="bp-jacket" cx="${px(start[x])}" cy="${py(start[y])}" r="${outer*scale}"/>
      <rect x="0" width="400" height="28" fill="#e2edf3"/><text y="19" x="200" data-label></text>
      <rect y="198" width="400" height="22" fill="#f4f9fc"/><text x="200" y="214">${label}</text>
    </svg>`});
    if (cuts.length===2) break;
  }
  return cuts;
}
