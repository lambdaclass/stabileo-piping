import {Box3,Vector3} from "three";

type MemberBox={id:number;box:Box3};
type Branch={box:Box3;items?:MemberBox[];children?:Branch[]};

// Split by the longest extent. The broad phase only excludes disjoint boxes,
// including the swept radius, insulation and the requested review distance.
export function tree(items:MemberBox[]):Branch {
  const box=new Box3();
  for(const item of items) box.union(item.box);
  if(items.length<12) return {box,items};
  const extent=box.getSize(new Vector3());
  const axis=extent.x>extent.y && extent.x>extent.z?"x":extent.y>extent.z?"y":"z";
  const mid=({box:b}:MemberBox)=>b.min[axis]+b.max[axis];
  items.sort((a,b)=>mid(a)-mid(b));
  const n=items.length>>1;
  return {box,children:[tree(items.slice(0,n)),tree(items.slice(n))]};
}

export function *candidates(branch:Branch,box:Box3):Generator<number> {
  if(!branch.box.intersectsBox(box)) return;
  for(const child of branch.children??[]) yield* candidates(child,box);
  for(const item of branch.items??[]) if(item.box.intersectsBox(box)) yield item.id;
}
