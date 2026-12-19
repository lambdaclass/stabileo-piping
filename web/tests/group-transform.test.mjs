import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewGroupTransform } from '../src/group-transform.ts';

function fixture() {
  const nodes = [[0,0,1],[2,0,1],[2,1,1],[4,1,1],[4,1,2]].map((position,i) => ({
    id: i+1, position, name: 'Station '+(i+1), support: {kind:'free'},
    hydraulic: {kind:'junction', demandM3S:0}
  }));
  nodes[0].hydraulic = {kind:'reservoir', totalHeadM:50};
  nodes[0].support = {kind:'anchor'};
  nodes[1].support = {kind:'guide', clearanceM:.002};
  nodes[1].externalLoadKn = [1,2,3,4,5,6];
  nodes[1].imposedDisplacementM = [.01,0,0];
  nodes[2].hydraulic.demandM3S = .01;
  const edges = [5,12,19,42].map((id,i) => ({
    id, from:i+1, to:i+2, name:'E'+id, material:'steel',
    kind:{kind:id===42?'pump':'pipe', dn:150, schedule:'40', roughnessM:.0001},
    hydraulicData:{fittings:[{kind:'elbow90', radiusRatio:1.5}]}
  }));
  return {nodes, edges, stressData:{corrosionAllowanceM:.001, pumps:{42:{centerM:[4,1,1.5]}}}};
}
const preview = (op, net=fixture(), ids=[5,12]) => previewGroupTransform(net, new Set(ids), op);
const translate = offset => ({kind:'translate', offset});
const rotate = (axis,degrees,pivot=3) => ({kind:'rotate', axis, degrees, pivot});
const mirror = (axis,plane) => ({kind:'mirror', axis, plane});
const copy = (source,destination) => ({kind:'copy',source,destination});
const close = (a,b) => assert.ok(Math.hypot(...a.map((x,i)=>x-b[i])) < 1e-10, a+' vs '+b);

test('translation edits shared nodes once, identifies neighbouring pipes and isolates all draft data', () => {
  const net = fixture();
  const {network,nodes,runs} = preview(translate([.5,0,0]),net);
  assert.deepEqual(nodes.map(p => p.after.position), [[.5,0,1],[2.5,0,1],[2.5,1,1]]);
  assert.deepEqual(runs.filter(r => r.adjacent).map(r => r.before.id), [19]);
  assert.deepEqual(network.edges, net.edges);
  assert.deepEqual(network.nodes.slice(3), net.nodes.slice(3));
  assert.deepEqual(network.stressData, net.stressData);
  network.nodes[1].externalLoadKn[0] = 90;
  network.edges[0].hydraulicData.fittings.length = 0;
  assert.deepEqual(net, fixture());
});

test('right-hand rotations use the global axes through the chosen node and retain global loads', () => {
  for (const [axis,expected] of [[0,[0,1,0]], [1,[2,0,3]], [2,[1,3,1]]]) {
    const {network,runs} = preview(rotate(axis,axis===2 ? -90 : 90));
    close(network.nodes[0].position,expected);
    assert.deepEqual(network.nodes[2].position,[2,1,1]);
    assert.deepEqual(network.nodes[1].externalLoadKn,[1,2,3,4,5,6]);
    assert.deepEqual(network.nodes[1].imposedDisplacementM,[.01,0,0]);
    assert.equal(runs.length,2);
  }
});

test('reflection about an offset plane is reversible without reversing the pipe directions', () => {
  const draft = preview(mirror(0,2)).network;
  assert.deepEqual(draft.nodes[0].position,[4,0,1]);
  assert.deepEqual(preview(mirror(0,2),draft).network,fixture());
});

test('copy connects at a chosen existing node, remaps every shared ID once and preserves data', () => {
  const net = fixture();
  net.edges[3].kind.kind='pipe';
  delete net.stressData.pumps;
  const original = structuredClone(net);
  const {network,nodes,runs} = preview(copy(1,4),net);
  assert.deepEqual(network.nodes.slice(0,5),net.nodes);
  assert.deepEqual(network.edges.slice(0,4),net.edges);
  assert.deepEqual(nodes.map(r => r.after.id), [4,6,7]);
  assert.deepEqual(runs.map(({after}) => [after.id,after.from,after.to]), [[43,4,6],[44,6,7]]);
  assert.deepEqual(network.nodes[5],{...net.nodes[1],name:'Station 2 (N6)',id:6,position:[6,1,1]});
  assert.equal(network.nodes[6].hydraulic.demandM3S,.01);
  assert.deepEqual(network.edges[4].hydraulicData,net.edges[0].hydraulicData);
  network.nodes[5].support.clearanceM = .008;
  assert.equal(network.nodes[1].support.clearanceM,.002);
  assert.deepEqual(net,original);
});

test('copy rejects detached islands, coincident endpoints and exhausted identifiers', () => {
  assert.throws(() => preview(copy(1,5),fixture(),[5,19]), /connected group/);
  assert.throws(() => preview(copy(1,1)),/different attachment/);
  assert.throws(() => preview(copy(1,99)),/existing attachment/);
  assert.throws(() => preview(copy(1,3)),/coincide/);
  const net = fixture();
  net.edges[3].id = 0xffff_ffff;
  assert.throws(() => preview(copy(1,2),net,[5]),/IDs/);
});

test('bad selection, invalid numbers, zero motion, folded legs and equipment movement cannot apply', () => {
  for (const ids of [[],[5,42],[5,99]]) assert.throws(() => preview(translate([1,1,1]),fixture(),ids),/pipes only/);
  for (const op of [translate([0,NaN,0]),rotate(2,NaN),mirror(1,Infinity)]) assert.throws(() => preview(op), /finite/);
  for (const op of [translate([0,0,0]),rotate(2,360),mirror(2,1)]) assert.throws(() => preview(op),/No change/);
  assert.throws(() => preview(rotate(0,90,5)),/reference/);
  assert.throws(() => preview(rotate(2,90)),/overlap/);
  assert.throws(() => preview(translate([2,0,0])),/coincide/);
  assert.throws(() => preview(translate([0,1,0]),fixture(),[19]),/pump E42/);
  assert.throws(() => preview(translate([1e30,0,0])),/coincide/);
});

test('imported data and unrecognised structural extensions block the whole edit without data loss', () => {
  for (const field of ['sections','cases','snubbers','fixedDofs','nodeLinks','ciiBends','futureData']) {
    const net = fixture();
    net.stressData[field] = {5:{value:1}};
    const before = structuredClone(net);
    for (const op of [translate([1,0,0]),copy(1,4),mirror(0,2),rotate(1,45)]) {
      assert.throws(() => preview(op,net),new RegExp(field));
      assert.deepEqual(net,before);
    }
  }
});

test('fixed equipment connections cannot acquire a branch or change direction at a stationary pivot', () => {
  for (const kind of ['pump','valve']) {
    const net = fixture();
    net.edges[3].kind.kind = kind;
    const message = new RegExp(kind+' E42');
    assert.throws(() => preview(copy(1,4),net),message);
    assert.throws(() => preview(rotate(1,90,4),net,[19]),message);
    assert.throws(() => preview(mirror(0,4),net,[19]),message);
    assert.throws(() => preview(translate([0,1,0]),net,[12]),message);
  }
});

test('parallel runs cannot collapse onto one another even when each length is preserved', () => {
  const net = fixture();
  net.edges = net.edges.filter(e=>[5,19].includes(e.id));
  [[0,0,0],[0,0,2],[1,0,0],[1,0,2]].forEach((position,i)=>net.nodes[i].position=position);
  assert.throws(() => preview(translate([1e16,0,0]),net,[5,19]),/coincide/);
});
