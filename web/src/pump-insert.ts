import { tapSites } from "./pipe-taps.ts";
import { splitStressData } from "./stress-data.ts";
import type { VisualCatalog } from "./catalog.ts";
import type { PipingNetwork, PipingEdge, Vec3 } from "./types.ts";

export interface PumpSpec {
  tag: string;
  centreM: number;
  spanM: number;
  flowM3H: number;
  designM: number;
  shutoffM: number;
  requiredM: number;
  restraint: "anchor" | "free";
  shaft: "left" | "right" | "inferred";
  reverse: boolean;
}

export function insertPump(source: PipingNetwork, id: number, spec: PumpSpec, catalog?: VisualCatalog) {
  const { centreM, spanM, flowM3H, designM, shutoffM, requiredM, restraint, shaft, reverse } = spec;
  const tag = spec.tag.trim();
  if (!tag || source.edges.some((e) => e.name?.trim().toLowerCase() === tag.toLowerCase()))
    throw Error("Enter a unique pump tag.");
  if (
    ![centreM, spanM, flowM3H, designM, shutoffM, requiredM].every(Number.isFinite) ||
    spanM <= 0 ||
    flowM3H <= 0 ||
    designM <= 0 ||
    requiredM < 0 ||
    shutoffM <= designM
  )
    throw Error(
      "Enter positive spacing, flow and head. Shutoff head must exceed duty head and NPSH required must be nonnegative.",
    );
  if (
    !["anchor", "free"].includes(restraint) ||
    !["left", "right", "inferred"].includes(shaft) ||
    typeof reverse !== "boolean"
  )
    throw Error("Choose the flange restraints, shaft and direction.");

  const edge = source.edges.find((e) => e.id === id);
  // A single long-radius loss on a bent pipe stays with the downstream bend.
  const losses = edge?.hydraulicData?.fittings;
  const endLoss =
    edge?.kind.kind === "pipe" &&
    edge.kind.bendRadiusM &&
    losses?.length === 1 &&
    losses[0].kind === "elbow90";
  const geometry = endLoss
    ? {
        ...source,
        edges: source.edges.map((e) =>
          e === edge ? { ...e, hydraulicData: { ...e.hydraulicData, fittings: [] } } : e,
        ),
      }
    : source;
  const site = tapSites(geometry, catalog).get(id);
  if (
    !site ||
    edge?.kind.kind !== "pipe" ||
    source.stressData?.inlineComponents?.[id] || source.stressData?.sections?.[id] ||
    site.position(0)[2] !== site.position(site.length)[2]
  )
    throw Error(
      "Choose a straight horizontal X or Y run without recorded sections, fittings or catalog assignments.",
    );
  const start = centreM - spanM / 2,
    end = centreM + spanM / 2;
  if (start < site.min - 1e-10 || end > site.max + 1e-10) {
    if (spanM > site.max - site.min)
      throw Error("The pump does not fit between the trimmed ends of E" + id + ".");
    throw Error(
      "Move the centre between " +
        (site.min + spanM / 2).toFixed(3) +
        " and " +
        (site.max - spanM / 2).toFixed(3) +
        " m from N" +
        edge.from +
        ".",
    );
  }
  const a = site.position(start),
    b = site.position(end);
  if (
    Math.abs(Math.hypot(...b.map((v, i) => v - a[i])) - spanM) > 1e-8 ||
    spanM < 0.05 ||
    [a, b].some((p) => source.nodes.some((n) => Math.hypot(...n.position.map((v, i) => v - p[i])) < 1e-6))
  )
    throw Error("Separate the pump flanges from existing nodes and allow at least 50 mm between faces.");
  const n = source.nodes.reduce((m, p) => Math.max(m, p.id), 0) + 1,
    pumpId = source.edges.reduce((m, p) => Math.max(m, p.id), 0) + 1;
  if (n + 1 > 0xffffffff || pumpId + 1 > 0xffffffff) throw Error("No spare model IDs.");
  const network = structuredClone(source);
  const from = reverse ? n + 1 : n,
    to = reverse ? n : n + 1;
  for (const [node, position] of [
    [n, a],
    [n + 1, b],
  ] as const)
    network.nodes.push({
      id: node,
      name: tag + (node === from ? " SUC" : " DIS"),
      position,
      support: { kind: restraint },
      hydraulic: { kind: "junction", demandM3S: 0 },
    });
  const { dn, schedule } = edge.kind;
  const flow = flowM3H / 3600;
  if (!(flow > 0 && Number.isFinite((shutoffM - designM) / (flow * flow))))
    throw Error("Check the pump flow and head range.");
  const pump: PipingEdge = {
    id: pumpId,
    from,
    to,
    name: tag,
    material: edge.material,
    kind: {
      kind: "pump",
      dn,
      schedule,
      curve: { designFlowM3S: flow, designHeadM: designM, shutoffHeadM: shutoffM, npshRequiredM: requiredM },
    },
  };
  const i = network.edges.findIndex((e) => e.id === id),
    near = network.edges[i],
    far = structuredClone(near);
  if (near.kind.kind !== "pipe" || far.kind.kind !== "pipe") throw Error("Run changed.");
  const share = start / (site.length - spanM);
  near.to = n;
  delete near.kind.bendRadiusM;
  if (endLoss && near.hydraulicData) delete near.hydraulicData.fittings;
  far.id = pumpId + 1;
  far.from = n + 1;
  if (far.name) {
    let suffix = 2;
    while (network.edges.some((e) => e.name === far.name) || far.name === tag)
      far.name = edge.name + "." + suffix++;
  }
  if (edge.kind.minorLossK != null) {
    near.kind.minorLossK = edge.kind.minorLossK * share;
    far.kind.minorLossK = edge.kind.minorLossK - near.kind.minorLossK;
  }
  network.edges.splice(i + 1, 0, pump, far);
  splitStressData(
    network,
    id,
    [
      [id, share],
      [far.id, 1 - share],
    ],
    pumpId,
  );
  if (shaft !== "inferred") {
    const sign = (reverse ? -1 : 1) * (shaft === "left" ? 1 : -1);
    const shaftAxis: Vec3 = [-sign * Math.sign(b[1] - a[1]) || 0, sign * Math.sign(b[0] - a[0]) || 0, 0];
    const data = (network.stressData ??= {});
    data.pumps = {
      ...(data.pumps as Record<string, unknown>),
      [pumpId]: { centerM: site.position(centreM), shaftAxis },
    };
  }
  return { network, pumpId, from, to };
}
