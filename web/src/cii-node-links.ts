import type { PipingNetwork, PipingNode, Vec3 } from "./types.ts";

// cii.rs, CNODE_COINCIDENCE_M. All three coordinates matter even if
// the restraint couples only one axis. The static solve accepts larger gaps.
const coincidenceM = 1e-4;
function distance(a: Vec3, b: Vec3) {
  const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2];
  return Math.sqrt(x * x + y * y + z * z);
}

export function ciiNodeLinks(net: PipingNetwork, nodes: ReadonlyMap<number, PipingNode>) {
  const pairs = new Map<number, Set<number>>();
  const links = net.stressData?.nodeLinks;
  function add(id: number, peer: number) {
    const peers = pairs.get(id) ?? new Set<number>();
    peers.add(peer);
    pairs.set(id, peers);
  }
  if (Array.isArray(links)) for (const link of links) {
    const a = nodes.get(link?.a), b = nodes.get(link?.b);
    if (!a || !b || a.id === b.id || !Array.isArray(link.dofs) || !link.dofs.some(Boolean)) continue;
    add(a.id, b.id);
    add(b.id, a.id);
  }

  function moveIssue(id: number, position: Vec3, changes?: ReadonlyMap<number, PipingNode>) {
    for (const peer of pairs.get(id) ?? []) {
      const before = nodes.get(peer)!.position;
      // A legacy offset already outside the CII mapping remains editable.
      if (distance(nodes.get(id)!.position, before) > coincidenceM) continue;
      const after = changes?.get(peer)?.position ?? before;
      if (distance(position, after) > coincidenceM)
        return `CNODE N${id}–N${peer} would be more than 0.1 mm apart. Reopening the CII file in Stabileo Piping may ground the restraint. Move both points together.`;
    }
  }
  return { moveIssue, linked: (a: number, b: number) => pairs.get(a)?.has(b) ?? false };
}
