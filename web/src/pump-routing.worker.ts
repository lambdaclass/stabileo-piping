import { Box3, Vector3 } from "three";
import { accessContext, accessDirections } from "./equipment-access.ts";
import { engine } from "./engine.ts";
import {
  connections,
  beamPatterns,
  installedAllowance,
  patterns,
  readings,
  route,
  zeroFriction,
  type Option,
  type Search,
} from "./pump-routing.ts";
import { relocationClearance } from "./relocation-clearance.ts";
import { fingerprint } from "./offline/snapshot.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";
import type { VisualCatalog, EnvelopeSpec } from "./catalog.ts";
import type { RouteRack } from "./bypass-rack.ts";

type Request = {
  net: PipingNetwork;
  search: Search;
  catalog?: VisualCatalog;
  rack?: RouteRack;
  boxes: { spec: EnvelopeSpec; error: number; min: Vec3; max: Vec3 }[];
};
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    const { net, search, catalog, rack, boxes } = data;
    const volumes = boxes.map((b) => ({
      ...b,
      bounds: new Box3(new Vector3(...b.min), new Vector3(...b.max)),
    }));
    const rejected = new Map<string, number>();
    let excluded = 0;
    const plans = patterns(search).flatMap((p) => {
      try {
        return beamPatterns(net, search, p, catalog, rack);
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        rejected.set(why, (rejected.get(why) ?? 0) + 1);
        excluded++;
        return [];
      }
    });
    const { version } = await engine.init();
    const paths = connections(net, search.pumps);
    const base = readings((await engine.evaluate(net)).bundle, search.pumps, 0, paths);
    const baseFrictionless = search.rests
      ? readings((await engine.evaluate(zeroFriction(net))).bundle, search.pumps, 0, paths)
      : undefined;
    const rows: Option[] = [];
    const seen = new Set<string>();
    for (const [i, pattern] of plans.entries()) {
      if (i % 3 === 0) self.postMessage({ progress: i, total: plans.length });
      try {
        const result = route(net, search, pattern, catalog, rack);
        const { network, elbows, legs, rests } = result;
        const key = JSON.stringify(network.nodes.map((n) => n.position));
        if (seen.has(key)) throw Error("Duplicate geometry.");
        seen.add(key);
        const { hits, warnings } = relocationClearance(result, pattern.offset, volumes, rack);
        if (hits.length) throw Error("Clearance · " + hits.join(", "));
        const incomplete = warnings.find((w) => w.startsWith("Incomplete clearance"));
        if (incomplete) throw Error(incomplete);
        const placed = volumes.map((v) => {
          const moved = v.spec.anchor === "edge" ? search.pumps.includes(v.spec.id) : result.ports.has(v.spec.id);
          return moved ? { ...v, bounds: v.bounds.clone().translate(new Vector3(...pattern.offset)) } : v;
        });
        const removal = search.pumps.map((pump) => {
          const ctx = accessContext(network, pump, placed, rack);
          if (!ctx.parts.has("motor")) return { pump };
          const directions = accessDirections.filter(
            (direction) =>
              !ctx.inspect({
                part: "motor",
                direction,
                start: 0,
                width: 0,
                height: 0,
                padding: 0.05,
                depth: 1.4,
              }).hits.length,
          );
          warnings.push(...ctx.warnings);
          return { pump, directions };
        });
        const pipeIds = paths.map((ids) =>
          result.routes.filter((r) => ids.includes(r.source)).flatMap((r) => r.ids),
        );
        const extra = installedAllowance(search, elbows, rests.length);
        const measure = async (n: PipingNetwork) =>
          readings((await engine.evaluate(n)).bundle, search.pumps, extra, pipeIds, rests, rack);
        const metrics = await measure(network);
        const frictionless = search.rests ? await measure(zeroFriction(network)) : undefined;
        if (rests.length)
          warnings.push(
            pattern.members
              ? "Simple span under vertical seat loads only. Check shoe, steel, foundation and capacity independently."
              : "Trial rests are analytical points. Verify bearing, shoe clearance, steel and foundation capacity.",
          );
        const inlet = Math.min(
          ...legs.filter((l) => l.nozzle && l.side === "inlet").map((l) => (1000 * l.straightM) / l.dn),
        );
        rows.push({
          pattern,
          elbows,
          inlet,
          metrics,
          rests,
          frictionless,
          removal,
          warnings: [...new Set(warnings)],
        });
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        rejected.set(why, (rejected.get(why) ?? 0) + 1);
      }
    }
    self.postMessage({
      base,
      baseFrictionless,
      version,
      rows,
      rejected: [...rejected],
      total: plans.length + excluded,
      networkSha256: await fingerprint(JSON.stringify(net)),
    });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
