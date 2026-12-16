import type {RackFinding} from "./rack-scan.ts";
import type {StructuralLayer} from "./structure.ts";
import type {VisualCatalog} from "./catalog.ts";
import type {PipingNetwork} from "./types.ts";
import {signature} from "./view-signature.ts";
import {status} from "./spatial.ts";

export function arcDeviation(item:RackFinding) {
  return (item.rimError ?? item.volume?.error ?? 0)+item.profileError;
}

export function findingState(item:RackFinding) {
  if(item.overlap) return "Overlap";
  const error=arcDeviation(item);
  return error && Math.abs(item.gap)<=error+1e-6 ? "Review" : status(item.gap);
}

export interface RackReview {
  scope:string;
  marginM:number;
  insulation:boolean;
  pipes:number[];
  omittedPipes:number[];
  rims:number[];
  findings:RackFinding[];
}

export function rackReport(scan:RackReview,net:PipingNetwork,layer:StructuralLayer,name:string,catalog?:VisualCatalog) {
  const {findings,...settings}=scan;
  const members=new Map(layer.data.members.map(m=>[m.id,m]));
  const rims=new Set(scan.rims);
  const profiles=new Set(layer.memberBoxes().map(m=>m.id));
  return {
    format:"stabileo-rack-review/1",
    model:{name:net.name,signature:signature(net)},
    basis:"Original geometry including hidden elements. Distances in metres. Only the listed paths and envelopes were screened.",
    limitations:"A volume overlap has no penetration depth. A null gap indicates envelope overlap. Arc deviation includes the faceted CHS profile. Verify actual component geometry and installation tolerances separately.",
    settings:{...settings, valvesWithoutRimData:["all","rims"].includes(scan.scope)
      ? net.edges.filter(e=>e.kind.kind==="valve" && !rims.has(e.id)).map(e=>e.id) : undefined},
    reference:{name,signature:layer.dataSignature,worldMatrixColumnMajor:layer.matrixWorld.elements,
      profiles:profiles.size,axesOnly:[...members.keys()].filter(id=>!profiles.has(id)),skipped:layer.skipped},
    catalog:catalog && {spec:catalog.spec,revision:catalog.revision,source:catalog.source,signature:signature(catalog),
      envelopes:["all","volumes"].includes(scan.scope)?catalog.envelopes:[],
      handwheels:catalog.valves.filter(v=>rims.has(v.edge)).map(v=>({edge:v.edge,...v.handwheel}))},
    pairs:findings.map(item=>{
      const component=item.volume?.spec;
      const member=members.get(item.member)!;
      const section=layer.data.sections[member.attrs.sectionId!];
      return {
        target:component ? {kind:component.anchor,id:component.id} : {kind:"edge",id:item.edge},
        part:component?.part ?? (item.rimError===undefined ? "pipe" : "rim"),
        member:item.member,section,state:findingState(item),
        gapM:item.overlap ? null : item.gap,
        arcDeviationM:arcDeviation(item),profileArcDeviationM:item.profileError,
        ...(!component && item.rimError===undefined ? {bareM:item.bare,insulatedM:item.insulated} : {}),
        pointBasis:component ? (item.overlap ? "shared interior or boundary" : "envelope to profile") : "centreline to profile",
        pointsM:[item.hit.a.toArray(),item.hit.b.toArray()]
      };
    })
  };
}
