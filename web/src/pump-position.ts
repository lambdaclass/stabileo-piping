import { ciiNodeLinks } from "./cii-node-links.ts";
import { importedReducers } from "./imported-reducer.ts";
import { importedBendEdits } from "./stress-data.ts";
import type { PipingNetwork, PipingNode, Vec3 } from "./types.ts";

type Frame = { centerM?: Vec3; shaftAxis?: Vec3 };
type CentreMove = { id: number; from: number; before: Vec3; after: Vec3 };

/** Review the entire edit before touching any centre. A translation moves the
 * centre but never the shaft vector. Other transforms require equipment tools. */
export function pumpTranslations(net: PipingNetwork,
  points: ReadonlyMap<number, PipingNode>, changes: ReadonlyMap<number, PipingNode>, shift?: Vec3) {
  const moves: CentreMove[] = [];
  const errors = new Map<number, string>();
  const frames = net.stressData?.pumps as Record<number, Frame> | undefined;
  if (changes.size) for (const edge of net.edges) {
    const { id, from, to } = edge;
    if (edge.kind?.kind !== "pump" || (!changes.has(from) && !changes.has(to))) continue;
    const frame = frames?.[id];
    if (!frame?.centerM && !frame?.shaftAxis && !edge.verticalPump) continue;
    const a = points.get(from)!.position, b = points.get(to)!.position;
    const u = changes.get(from)?.position ?? a, v = changes.get(to)?.position ?? b;
    const delta = u.map((x,j) => x-a[j]);
    const other = v.map((x,j) => x-b[j]);
    if (delta.every(x => x === 0) && other.every(x => x === 0)) continue;
    const fail = (reason: string) => {
      if (delta.some(x => x !== 0)) errors.set(from, reason);
      if (other.some(x => x !== 0)) errors.set(to, reason);
    };
    // Two independently entered decimal positions can have different
    // subtraction roundoff. A stationary face can never count as moving.
    const same = delta.every((dx,j) => Number.isFinite(dx) && Number.isFinite(other[j]) &&
      Math.sign(dx) === Math.sign(other[j]) &&
      Math.abs(dx-other[j]) <= 4*Number.EPSILON*Math.max(Math.abs(a[j]), Math.abs(b[j]), Math.abs(u[j]), Math.abs(v[j])));
    if (!same) {
      fail("Translate N" + from + " and N" + to + " of pump E" + id + " together, or use Move equipment.");
      continue;
    }
    const before = frame?.centerM;
    if (before) {
      const after = before.map((x,j) => x + (shift ? shift[j] : delta[j] + (other[j]-delta[j])/2)) as Vec3;
      if (after.some((x,j) => !Number.isFinite(x) || (x === before[j] && delta[j] !== 0))) {
        fail("Cannot translate the centre of pump E" + id + " at this precision.");
        continue;
      }
      moves.push({id, from, before, after});
    }
  }
  return {moves,errors};
}

export function applyCentres(net: PipingNetwork, moves: CentreMove[]) {
  const frames = net.stressData?.pumps as Record<number, Frame>;
  for (const {id, after} of moves) frames[id].centerM = after;
}

/** Single coordinate and downstream-offset edits are committed atomically. */
export function moveAlongAxis(net: PipingNetwork, axis: number, values: ReadonlyMap<number,number>, translation?: number) {
  const points = new Map(net.nodes.map(n => [n.id,n]));
  const changes = new Map<number,PipingNode>();
  const {stations,tangentIssue} = importedBendEdits(net,points);
  const reducers = importedReducers(net, points);
  const links = ciiNodeLinks(net, points);
  for (const [id,value] of values) {
    const n = points.get(id);
    if (!n || !Number.isFinite(value)) throw Error("Invalid coordinate at N" + id + ".");
    if (n.position[axis] === value) continue;
    const bend = stations.get(id);
    if (bend) throw Error("N" + id + " · " + bend);
    const position: Vec3 = [...n.position];
    position[axis] = value;
    changes.set(id, {...n, position});
  }
  for (const [id,node] of changes) {
    const error = tangentIssue(id,node.position) ?? reducers.moveIssue(id, node.position, changes) ??
      links.moveIssue(id, node.position, changes);
    if (error) throw Error(error);
  }
  const shift: Vec3 = [0,0,0];
  if (translation !== undefined) shift[axis] = translation;
  const {moves,errors} = pumpTranslations(net,points,changes,translation === undefined ? undefined : shift);
  if (errors.size) throw Error(errors.values().next().value);
  applyCentres(net,moves);
  for (const [id,node] of changes) points.get(id)!.position[axis] = node.position[axis];
}
