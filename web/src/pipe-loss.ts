import type { PipingBundle } from "./types.ts";

// Invert EdgeProcess::on_reference_basis for pipes only. The signed local
// head already includes fittings. A missing density in a modeled solve
// cannot be substituted with the saved constant or a neighbouring state.
export function pipeLosses({ network, evaluation: { hydraulics } }: PipingBundle) {
  const reference = hydraulics.referenceFluid?.properties.densityKgM3;
  const modeled = hydraulics.referenceFluid != null || hydraulics.edges.some((e) => e.fluidState != null);
  const levels = new Map(network.nodes.map((n) => [n.id, n.position[2]]));
  const pipes = new Map(network.edges.map((e) => [e.id, e]));
  const results = new Map(hydraulics.edges.map((e) => [e.edgeId, e]));
  const unique = levels.size === network.nodes.length && pipes.size === network.edges.length &&
    results.size === hydraulics.edges.length;
  return (id: number): number | undefined => {
    const pipe = pipes.get(id);
    const result = results.get(id);
    if (!unique || pipe?.kind.kind !== "pipe" || result?.headLossM == null || !Number.isFinite(result.headLossM)) return;
    const rise = (levels.get(pipe.to) ?? NaN) - (levels.get(pipe.from) ?? NaN);
    if (!Number.isFinite(rise)) return;
    if (!modeled) return result.headLossM;
    const density = result.fluidState?.properties.densityKgM3;
    if (density == null || reference == null || !(density > 0 && reference > 0)) return;
    const scale = density / reference;
    if (!Number.isFinite(scale) || scale <= 0) return;
    const loss = (result.headLossM - (scale - 1) * rise) / scale;
    return Number.isFinite(loss) ? loss : undefined;
  };
}

// A saved preview with a property model but no density evidence cannot
// establish that a signed reference drop is also the local pipe loss.
export function displayedPipeLosses(bundle: PipingBundle) {
  if (bundle.network.fluid.propertyModel && !bundle.evaluation.hydraulics.referenceFluid)
    return () => undefined;
  return pipeLosses(bundle);
}
