import type { Exchange } from "./structure-exchange.ts";
import type { CoupledReport, FeedbackReport } from "./structure-exchange-coupled.ts";

type Entry = Exchange["entries"][number];
type Study = CoupledReport["conditions"][number];
type Link = import("./rack-coupling.ts").RackReview["cases"][number]["connections"][number];

function unique<T>(items:T[], test:(item:T)=>boolean) {
  const matches=items.filter(test);
  if(matches.length!==1) throw Error("Missing or ambiguous coupled case or connection.");
  return matches[0];
}

export function measured(link:Link) {
  // The engine already moves the rack node through the rigid arm and rotates
  // the resulting seat motion into plant axes. Take translations only.
  const xyz=(motion:number[])=>{
    if(!Array.isArray(motion) || motion.length!==6 || !motion.every(Number.isFinite))
      throw Error("Incomplete motion at N"+link.pipeNode+".");
    return motion.slice(0,3).map(v=>1000*v);
  };
  const pipe=xyz(link.pipeMotion), seat=xyz(link.seatMotion);
  const relative=pipe.map((_,i)=>link.pipeMotion[i]-link.seatMotion[i]);
  const delta=relative.map(v=>1000*v);
  const isRest=link.state==="seated" || link.state==="lifted";
  const magnitude=1000*Math.hypot(...relative);
  const expectedClearance=isRest || link.state==="anchor" ? link.pipeMotion[2]-link.seatMotion[2] : 0;
  if (![...pipe,...seat,...delta,magnitude].every(Number.isFinite) || link.clearanceM!==expectedClearance ||
      !["seated","lifted","anchor","spring","guided"].includes(link.state))
    throw Error("Inconsistent relative travel at N"+link.pipeNode+".");
  // Same signed direction and evaluation order as Direction::project. Offsets
  // are already in seatMotion. A guide gap is an input, distinct from travel.
  for(const face of link.restraints??[]) {
    const axis=face.axis;
    if(!Array.isArray(axis) || axis.length!==3 || !axis.every(Number.isFinite) ||
       !Number.isFinite(face.relativeM*1000) ||
       face.relativeM!==axis.reduce((sum,v,i)=>sum+v*(link.pipeMotion[i]-link.seatMotion[i]),0))
      throw Error("Inconsistent restraint travel at N"+link.pipeNode+".");
  }
  return {pipe,seat,delta,magnitude,gap:isRest?delta[2]:undefined};
}

export function motionCase(exchange:Exchange,entry:Entry,report:CoupledReport | FeedbackReport) {
  if(report.pipingSha256!==exchange.pipingSha256 || report.rackSha256!==exchange.rackSha256)
    throw Error("The coupled result belongs to another model.");
  const study=unique<Study | FeedbackReport["conditions"][number]>(report.conditions,
    c=>c.conditionId===entry.conditionId);
  const second="secondOrder" in study;
  if(report.format!==(second?"piping-rack-feedback/1":"piping-rack-coupled/1"))
    throw Error("Expected a coupled static review.");
  const review=second?study.secondOrder:study;
  if(review.conditionId!==entry.conditionId || (second && study.linear.networkFingerprint!==review.networkFingerprint))
    throw Error("Inconsistent coupled review.");
  if(review.cases.length!==2) throw Error("Expected a SUS and OPE pair.");
  for(const label of ["SUS","OPE"]) {
    const key=label.toLowerCase()+":"+entry.conditionId;
    const row=unique(review.cases,c=>c.caseKey===key && c.label===label);
    const source=unique(exchange.entries,c=>c.caseKey===key && c.conditionId===entry.conditionId);
    if(row.revision!==source.revision || !!row.secondOrder!==second || row.connections.length!==study.attachments.length)
      throw Error("Inconsistent case pair. Solve again.");
  }
  const selected=unique(review.cases,c=>c.caseKey===entry.caseKey);
  if(selected.revision!==entry.revision)
    throw Error("The coupled case changed. Solve again.");
  const pairs=selected.connections.map(link=>{
    const attachment=unique(study.attachments,a=>a.pipeNode===link.pipeNode);
    if(link.rackNode!==attachment.rackNode) throw Error("The structural node changed.");
    const rows=review.cases.map(c=>unique(c.connections,
      a=>a.pipeNode===link.pipeNode && a.rackNode===link.rackNode));
    // Keep one symmetric scale for all three axes and both equilibria at this pair.
    let limit=0;
    for(const row of rows) {
      const {pipe,seat}=measured(row);
      for(const v of [...pipe,...seat]) limit=Math.max(limit,Math.abs(v));
    }
    // Round the common extent outward so tick labels and marker positions agree.
    if(limit>0) {
      const step=10**(Math.floor(Math.log10(limit))-2);
      if(step>0 && Number.isFinite(Math.ceil(limit/step)*step)) limit=Math.ceil(limit/step)*step;
    }
    return {link,...measured(link),limit};
  });
  if(!pairs.length || pairs.length!==study.attachments.length ||
      new Set(pairs.map(p=>p.link.pipeNode)).size!==pairs.length)
    throw Error("Incomplete coupled support set.");
  return {pairs,second,study:review.studyFingerprint,warningCount:review.warnings.length,
    equilibrium:selected.secondOrder?.deformedEquilibriumOk,weight:!!report.selfWeight};
}
