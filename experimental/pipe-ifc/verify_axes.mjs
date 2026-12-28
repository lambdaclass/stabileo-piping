// Independent IFC4 readback for the public cooling-water-review model.
// Browser files: all.ifc, discharge.ifc, spool.ifc, second.ifc and repeat.ifc (CW-102 again).
// node experimental/pipe-ifc/verify_axes.mjs "$web_ifc/web-ifc-api-node.js" "$out" [projectKey]
// Use web-ifc 0.0.78 with web-ifc-node.wasm next to its JS. No exporter imports.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [reader, folder, projectKey = "demo-cw/22"] = process.argv.slice(2);
if (!reader || !folder) throw Error("Supply web-ifc-api-node.js and the directory containing the public IFC files.");
const w = await import(pathToFileURL(resolve(reader)).href);
const api = new w.IfcAPI();
const source = new URL("../../docs/examples/cooling-water-review.json", import.meta.url);
const net = JSON.parse(readFileSync(source, "utf8")).network;
const axes = net.edges.filter(e => e.kind.kind === "pipe");
assert.deepEqual(net.edges.filter(e => e.kind.kind !== "pipe").map(e => [e.id, e.kind.kind]), [[18, "pump"]]);
// A bend radius belongs to the terminal vertex. The adjoining outgoing axis
// also reaches that vertex, even if the incoming run was outside the selection.
const corners = new Set(axes.filter(e => e.kind.bend_radius_m > 0).map(e => e.to));
const discharge = axes.filter(e => e.lineSpec.number === "CW-102");
const scopes = {
  all: axes, discharge,
  spool: discharge.filter(e => [19, 8, 9, 10, 11, 12].includes(e.id)),
  second: discharge.filter(e => [13, 14, 15, 16, 17].includes(e.id)),
  repeat: discharge,
};
assert.deepEqual(Object.values(scopes).map(s => s.length), [18, 11, 6, 5, 11]);
const locations = new Map(net.nodes.map(n => [n.id, n.position]));

// Compare relations by owner and *actual* member tags, independently of
// record order and of how the writer derives its relationship GlobalIds.
function compareRelations(groups) {
  const byMembers = new Map(), byId = new Map();
  for (const { id, key } of groups.flat()) {
    if (byMembers.has(key)) assert.equal(id, byMembers.get(key), "changed relation ID for identical members");
    if (byId.has(id)) assert.equal(key, byId.get(id), "reused relation ID for different members");
    byMembers.set(key, id);
    byId.set(id, key);
  }
  return byMembers.size;
}

// Decode IFC base 64 to bytes and compare with an independent UUIDv8 digest.
function identity(entity, role, key = "") {
  const value = entity.GlobalId.value;
  assert.match(value, /^[0-3][A-Za-z0-9_$]{21}$/);
  const digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
  const base64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const encoded = "AA" + [...value].map(c => base64[digits.indexOf(c)]).join("");
  const uuid = Buffer.from(encoded, "base64").subarray(2);
  const hash = createHash("sha256").update(JSON.stringify(["stabileo-piping-ifc-v1", projectKey, role, key]))
    .digest().subarray(0, 16);
  hash[6] = (hash[6] & 15) | 128;
  hash[8] = (hash[8] & 63) | 128;
  assert.deepEqual(uuid, hash, "unexpected GlobalId for " + role);
}

function close(actual, expected) {
  assert.equal(actual.length, 3);
  assert.ok(actual.every((x, i) => Math.abs(x - expected[i]) <= 1e-9), "plant XYZ mismatch");
}
const xyz = point => point.Coordinates.map(c => c.value);
const only = list => { assert.equal(list.length, 1); return list[0]; };
const sorted = list => list.slice().sort((a, b) => a - b);
function translation(placement) {
  assert.equal(placement.type, w.IFCAXIS2PLACEMENT3D);
  assert.equal(placement.Axis, null);
  assert.equal(placement.RefDirection, null);
  return xyz(placement.Location);
}

function check(text, scope) {
  const model = api.OpenModel(Buffer.from(text), { COORDINATE_TO_ORIGIN: false });
  assert.ok(model >= 0);
  try {
    const rows = (type, expand = false, inherited = false) => {
      const ids = api.GetLineIDsWithType(model, type, inherited);
      return Array.from({ length: ids.size() }, (_, i) => api.GetLine(model, ids.get(i), expand));
    };
    const expected = new Map(scopes[scope].map(e => ["E" + e.id, e]));
    assert.equal(api.GetModelSchema(model), "IFC4");
    const roots = rows(w.IFCROOT, false, true);
    for (const root of roots) assert.match(root.GlobalId.value, /^[0-3][A-Za-z0-9_$]{21}$/);
    assert.equal(new Set(roots.map(e => e.GlobalId.value)).size, roots.length);
    const project = only(rows(w.IFCPROJECT, true));
    identity(project, "project");
    const unit = only(project.UnitsInContext.Units);
    assert.deepEqual([unit.UnitType.value, unit.Prefix, unit.Name.value], ["LENGTHUNIT", null, "METRE"]);
    const context = only(project.RepresentationContexts);
    assert.equal(context.CoordinateSpaceDimension.value, 3);
    close(translation(context.WorldCoordinateSystem), [0, 0, 0]);
    const site = only(rows(w.IFCSITE, true));
    identity(site, "site");
    const parent = only(rows(w.IFCRELAGGREGATES));
    identity(parent, "project-site");
    assert.equal(parent.RelatingObject.value, project.expressID);
    assert.equal(only(parent.RelatedObjects).value, site.expressID);
    assert.equal(site.ObjectPlacement.PlacementRelTo, null);
    close(translation(site.ObjectPlacement.RelativePlacement), [0, 0, 0]);

    const segments = rows(w.IFCPIPESEGMENT, true);
    assert.equal(segments.length, expected.size);
    assert.equal(rows(w.IFCELEMENT, false, true).length, segments.length, "unexpected physical elements");
    const tags = new Map(segments.map(s => [s.expressID, s.Tag.value]));
    const relations = [];
    const relation = (rel, role, owner, members) => relations.push({
      id: rel.GlobalId.value, role,
      key: JSON.stringify([role, owner, members.map(ref => tags.get(ref.value)).sort()]),
    });
    const containment = only(rows(w.IFCRELCONTAINEDINSPATIALSTRUCTURE));
    relation(containment, "containment", site.GlobalId.value, containment.RelatedElements);
    assert.equal(containment.RelatingStructure.value, site.expressID);
    assert.deepEqual(sorted(containment.RelatedElements.map(e => e.value)), sorted(segments.map(e => e.expressID)));
    const groups = new Map();
    let bendAxes = 0;
    for (const pipe of segments) {
      const tag = pipe.Tag.value;
      const edge = expected.get(tag);
      assert.ok(edge && expected.delete(tag), "missing, unexpected or repeated tag");
      identity(pipe, "run", edge.id);
      const description = pipe.Description.value;
      assert.ok(description.includes(`Node-to-node axis N${edge.from} to N${edge.to}.`));
      const ends = [edge.from, edge.to].filter(n => corners.has(n)).map(n => "N" + n);
      assert.equal(description.split("Bend vertex").length, ends.length ? 2 : 1, "unexpected bend vertex notice");
      if (ends.length) {
        assert.ok(description.includes(`Bend vertex at ${ends.join(" and ")}. Axis continues to the vertex.`),
          "unexpected bend vertex notice");
        bendAxes++;
      }
      const placement = pipe.ObjectPlacement;
      assert.equal(placement.PlacementRelTo.expressID, site.ObjectPlacement.expressID);
      const origin = translation(placement.RelativePlacement);
      const axis = only(pipe.Representation.Representations);
      assert.equal(axis.ContextOfItems.expressID, context.expressID);
      assert.equal(axis.RepresentationIdentifier.value, "Axis");
      assert.equal(axis.RepresentationType.value, "Curve3D");
      const line = only(axis.Items);
      assert.equal(line.type, w.IFCPOLYLINE);
      assert.equal(line.Points.length, 2);
      close(xyz(line.Points[0]), [0, 0, 0]);
      for (const [i, node] of [edge.from, edge.to].entries())
        close(xyz(line.Points[i]).map((v, k) => v + origin[k]), locations.get(node));
      if (!edge.lineSpec) continue;
      const number = edge.lineSpec.number;
      if (!groups.has(number)) groups.set(number, []);
      groups.get(number).push(pipe.expressID);
    }
    const systems = rows(w.IFCDISTRIBUTIONSYSTEM);
    const assignments = rows(w.IFCRELASSIGNSTOGROUP);
    assert.equal(systems.length, groups.size);
    assert.equal(assignments.length, groups.size);
    for (const system of systems) {
      const name = system.Name.value;
      assert.ok(groups.has(name), "unexpected line system");
      identity(system, "line", name);
      const rel = only(assignments.filter(a => a.RelatingGroup.value === system.expressID));
      relation(rel, "membership", system.GlobalId.value, rel.RelatedObjects);
      assert.deepEqual(sorted(rel.RelatedObjects.map(o => o.value)), sorted(groups.get(name)), "wrong line membership");
      groups.delete(name);
    }
    return { axes: segments.length, systems: systems.length, bendAxes, relations, first: segments[0], membership: assignments[0] };
  } finally {
    api.CloseModel(model);
  }
}

await api.Init();
try {
  const report = {}, history = {};
  let negativeControls = 0, uniqueRelations = 0;
  for (const scope of Object.keys(scopes)) {
    const text = readFileSync(join(folder, scope + ".ifc"), "utf8");
    const { axes, systems, bendAxes, relations, first, membership } = check(text, scope);
    report[scope] = { axes, systems, bendAxes };
    history[scope] = relations;
    uniqueRelations = compareRelations(Object.values(history));
    // Perturb actual STEP input and reopen it in web-ifc, keeping syntax valid.
    const point = first.ObjectPlacement.RelativePlacement.Location;
    const shifted = xyz(point);
    shifted[2] += 0.001;
    const record = new RegExp(`^#${point.expressID}=IFCCARTESIANPOINT.*;$`, "m");
    const changed = text.replace(record, `#${point.expressID}=IFCCARTESIANPOINT((${shifted.map(x => x.toFixed(12))}));`);
    assert.throws(() => check(changed, scope), /plant XYZ mismatch/);
    const id = first.GlobalId.value;
    const renamed = text.replace(id, () => id.slice(0, -1) + (id.endsWith("0") ? "1" : "0"));
    assert.throws(() => check(renamed, scope), /unexpected GlobalId for run/);
    const hidden = text.replace(/^(#\d+=IFCPIPESEGMENT.*)Bend vertex at /m, (_, start) => start + "Corner at ");
    assert.throws(() => check(hidden, scope), /unexpected bend vertex notice/);
    negativeControls += 3;
    if (scope === "all") {
      const [member, ...rest] = membership.RelatedObjects;
      assert.ok(rest.length);
      const rel = new RegExp(`^#${membership.expressID}=IFCRELASSIGNSTOGROUP.*;$`, "m");
      const dropped = text.replace(rel, line => line.replace("#" + member.value + ",", ""));
      assert.throws(() => check(dropped, scope), /wrong line membership/);
      negativeControls++;
    }
    if (scope === "spool" || scope === "repeat") {
      for (const rel of relations) {
        const other = history[scope === "spool" ? "discharge" : "spool"].find(r => r.role === rel.role);
        const swapped = text.replace(rel.id, () => other.id);
        const invalid = check(swapped, scope).relations;
        assert.throws(() => compareRelations([history.discharge, invalid]),
          scope === "spool" ? /reused relation ID/ : /changed relation ID/);
        negativeControls++;
      }
    }
  }
  // Four site selections, CW-101, and three CW-102 selections.
  assert.equal(uniqueRelations, 8);
  console.log(JSON.stringify({ reader: api.GetVersion(), report, uniqueRelations, negativeControls }));
} finally {
  api.Dispose();
}
