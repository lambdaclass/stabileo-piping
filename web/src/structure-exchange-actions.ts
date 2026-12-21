// Extra permanent actions belong to the rack, in its original axes. They are
// independent of pipe placement, gravity and the exported reference totals.
export const components=["fx","fy","fz","mx","my","mz"] as const;
export type RackAction={nodeId:number} & Record<typeof components[number],number>;

export function permanentLoads(nodes:Record<number,unknown>, actions:RackAction[]) {
  if (!Array.isArray(actions)) throw Error("Expected a list of rack actions.");
  const seen=new Set<number>();
  return actions.map(row=>{
    const nodeId=row?.nodeId;
    if (!Number.isSafeInteger(nodeId) || !Object.hasOwn(nodes,nodeId))
      throw Error("Choose an existing rack node for each permanent action.");
    if (seen.has(nodeId)) throw Error("Combine permanent actions at N"+nodeId+" in one row.");
    seen.add(nodeId);
    if (Object.keys(row).some(k=>k!=="nodeId" && !components.some(c=>c===k)) ||
      !components.every(c=>Number.isFinite(row[c])) || components.every(c=>row[c]===0))
      throw Error("Enter all six components and a nonzero action at N"+nodeId+".");
    const {fx,fy,fz,mx,my,mz}=row;
    return {type:"nodal" as const,data:{nodeId,fx,fy,fz,mx,my,mz}};
  });
}
