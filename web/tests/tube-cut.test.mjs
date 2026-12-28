import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Matrix4, Plane, Triangle, Vector3 } from 'three';
import { SectionVolume } from '../src/section-box.ts';
import { cylX, cylZ, makeFrame } from '../src/viewer-parts.ts';
import { tubeCut } from '../src/tube-cut.ts';
import { normalizeBundle } from '../src/types.ts';
import { catalogueSize } from '../src/line-schedule.ts';
import { initSync, pipe_metal_area_m2 } from '../src/wasm/piping_wasm.js';

const read = path => readFileSync(new URL(path, import.meta.url));
const near = (a, b, eps = 1e-7) => assert.ok(Math.abs(a - b) < eps, a + ' vs ' + b);
const polygonArea = (outer, inner, seg) => (outer**2 - inner**2) * seg / 2 * Math.sin(2*Math.PI / seg);
const identity = new Matrix4();
const plane = (x, y, z, c) => new Plane(new Vector3(x,y,z), c).normalize();

// Check each triangle, including the interior, against the inscribed bore.
// Integrate the generated faces independently of their triangulation.
function measure(g, frame, x0, x1, outer, inner, seg, planes, inset = 0) {
  assert.ok(g, 'expected an intersection');
  const data = g.getAttribute('position'), normals = g.getAttribute('normal');
  const tri = new Triangle(), n = new Vector3(), out = new Vector3(), zero = new Vector3();
  const inv = frame.clone().invert();
  let total = 0;
  for (let i = 0; i < data.count; i += 3) {
    tri.setFromAttributeAndIndices(data, i, i + 1, i + 2);
    n.fromBufferAttribute(normals, i);
    assert.ok(tri.getNormal(out).dot(n) > .9999, 'degenerate or reversed triangle');
    const face = planes.find(p => p.normal.dot(n) < -.99999);
    assert.ok(face, 'normal should point toward the discarded side');
    total += tri.getArea();
    for (const q of [tri.a, tri.b, tri.c]) {
      near(face.distanceToPoint(q), inset, 1e-6);
      assert.ok(planes.every(p => p.distanceToPoint(q) >= -1e-6), 'outside another cut');
      q.applyMatrix4(inv);
      assert.ok(q.x >= x0 - 1e-6 && q.x <= x1 + 1e-6, 'beyond trimmed ends');
      q.x = 0;
      assert.ok(q.length() <= outer + 1e-6);
    }
    const radius = tri.closestPointToPoint(zero, out).length();
    assert.ok(radius >= inner * Math.cos(Math.PI / seg) - 1e-6, 'triangle enters bore');
  }
  return total;
}
function area(...args) { return measure(tubeCut(...args), ...args); }

test('industrial-station E1: recorded jacket, exact DN150 Sch40 wall and open bore', () => {
  initSync({module: read('../src/wasm/piping_wasm_bg.wasm')});
  const net = normalizeBundle(JSON.parse(read('../../docs/examples/industrial-station.json'))).network;
  const e = net.edges.find(e => e.id === 1), k = e.kind;
  const size = catalogueSize(k.dn, k.schedule, pipe_metal_area_m2);
  assert.deepEqual(size, {odM: .1683, wallM: .00711});
  assert.equal(catalogueSize(k.dn, 'missing', pipe_metal_area_m2), undefined);
  assert.equal(k.insulationThicknessM, .05);
  const node = id => new Vector3(...net.nodes.find(n => n.id === id).position);
  const a = node(e.from), b = node(e.to), frame = makeFrame(a, b.clone().sub(a));
  const cuts = [plane(0,0,1,-2.5)], r = size.odM / 2, bore = r - size.wallM;
  for (const seg of [14,18,24]) {
    const args = [frame, .1, a.distanceTo(b)-.1, r, bore, seg, cuts];
    const g = tubeCut(...args);
    near(measure(g, ...args), polygonArea(r, bore, seg));
    near(area(frame, .1, args[2], r+.05, r, seg, cuts), polygonArea(r+.05, r, seg));
    const shell = cylX(r, r, .1, args[2], seg, true).attributes.position;
    const rim = g.attributes.position;
    for (let i = 0; i < seg; i++) {
      const p = new Vector3().fromBufferAttribute(shell, i).applyMatrix4(frame);
      p.z = 2.5;
      assert.ok(Array.from({length: rim.count}, (_, j) => new Vector3().fromBufferAttribute(rim,j))
        .some(q => p.distanceTo(q) < 1e-7), 'cap and cylinder use the same angular sampling');
    }
  }
});

test('oblique sections and half-sections through a trimmed end in an arbitrary frame', () => {
  const frame = makeFrame(new Vector3(1,2,-1), new Vector3(-.8,.3,.6));
  for (const seg of [14,18,24]) for (const x of [.5, 2, 3.5]) {
    const p = plane(1,.44,-.86,-x);
    const expected = polygonArea(.1,.07,seg) / p.normal.x * (x === 2 ? 1 : .5);
    near(area(frame,.5,3.5,.1,.07,seg,[p.applyMatrix4(frame)]), expected, 1e-6);
  }
});

test('axial cuts on seams and across facets produce two strips, counted once', () => {
  for (const sign of [1,-1]) {
    near(area(identity,1,3,.1,.07,24,[plane(0,sign,0,0)]), 2*2*.03);
    near(area(identity,1,3,.1,.07,14,[plane(0,0,sign,0)]), 2*2*.03*Math.cos(Math.PI/14));
  }
});

test('other box planes clip each partial face, including rotated boxes', () => {
  for (const angle of [0,27,90]) {
    const box = new SectionVolume({center:[0,0,0],size:[2,2,2],degrees:[0,0,angle]});
    const frame = new Matrix4().makeRotationZ(angle*Math.PI/180).multiply(new Matrix4().makeTranslation(0,-1,0));
    near(area(frame,-2,2,.1,.07,24,box.planes), polygonArea(.1,.07,24) + 2*2*.03, 1e-6);
  }
});

test('cutting through insulation only leaves pipe unfilled and a missed box stays empty', () => {
  const p = plane(0,1,0,-.12);
  assert.equal(tubeCut(identity,0,2,.1,.07,24,[p]), undefined);
  assert.ok(area(identity,0,2,.15,.1,24,[p]) > 0);
  const box = new SectionVolume({center:[1,0,0], size:[1,.04,.04], degrees:[0,0,0]});
  assert.equal(tubeCut(identity,0,2,.1,.07,24,box.planes), undefined, 'box entirely within bore');
});

test('tangency, a coincident end or invalid dimensions create no substitute disk', () => {
  for (const p of [plane(1,0,0,0), plane(-1,0,0,2), plane(1,0,0,-3), plane(0,-1,0,.1),
    plane(0,Math.sin(Math.PI/24),-Math.cos(Math.PI/24),.1*Math.cos(Math.PI/24))])
    assert.equal(tubeCut(identity,0,2,.1,.07,24,[p]), undefined);
  for (const inner of [undefined, NaN, 0, -.1, .1, .2]) assert.equal(tubeCut(identity,0,2,.1,inner,24,[plane(1,0,0,-1)]), undefined);
  assert.equal(tubeCut(identity,2,1,.1,.07,24,[plane(1,0,0,-1)]), undefined);
  assert.equal(tubeCut(identity,0,2,.1,.07,24,[]), undefined);
});

test('optional render inset follows the inward plane normal', () => {
  near(area(identity,0,2,.1,.07,24,[plane(-1,0,0,1)],1e-5), polygonArea(.1,.07,24));
  const tilt = plane(1,1,0,-1);
  near(area(identity,0,2,.1,.07,24,[tilt],.002), polygonArea(.1,.07,24) / tilt.normal.x);
  assert.equal(tubeCut(identity,0,2,.1,.07,24,[plane(1,0,0,0)],.002), undefined);
});

test('an explicitly dimensioned vessel barrel matches cylZ at the actual viewer tessellation', () => {
  const radius = .75, wall = .012, half = 1.65;
  const pose = new Matrix4().makeRotationY(.7).setPosition(2,3,-1);
  const frame = pose.clone().multiply(new Matrix4().makeRotationX(Math.PI/2)).multiply(new Matrix4().makeRotationZ(Math.PI/2));
  const p = plane(0,0,1,0).applyMatrix4(pose);
  for (const seg of [30,34,40]) {
    const args = [frame,-half,half,radius,radius-wall,seg,[p]];
    const g = tubeCut(...args);
    near(measure(g,...args),polygonArea(radius,radius-wall,seg),1e-6);
    const shell = cylZ(radius,radius,-half,half,seg).attributes.position;
    const rim = g.attributes.position;
    for (let i = 0; i < seg; i++) {
      const q = new Vector3().fromBufferAttribute(shell,i);
      q.z = 0;
      q.applyMatrix4(pose);
      assert.ok(Array.from({length:rim.count},(_,j)=>new Vector3().fromBufferAttribute(rim,j))
        .some(b=>b.distanceTo(q)<5e-7), 'barrel cut follows the same facets as cylZ');
    }
  }
});
