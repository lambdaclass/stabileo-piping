import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { previewGroupTransform } from '../src/group-transform.ts';
import { nodeCells, nodeWorksheet } from '../src/node-sheet.ts';
import { normalizeBundle } from '../src/types.ts';
const root = new URL('../../',import.meta.url);
const fixture = () => normalizeBundle(JSON.parse(readFileSync(
  new URL('docs/examples/cooling-water-p101.json', root), 'utf8'))).network;
const point = (net,id) => net.nodes.find(n => n.id === id).position;
const pump = net => net.stressData.pumps[18];
const group = (net,ids,op) => previewGroupTransform(net,new Set(ids),op).network;
const translate = {kind:'translate',offset:[.125,0,0]};
const blocked = /pump E18|E18.*pump|move equipment/i;
function close(actual,expected) {
  assert.equal(actual.length,3);
  for(let i=0;i<3;i++) assert.ok(Math.abs(actual[i]-expected[i])<1e-10,
    'Expected ['+expected+'], got ['+actual+']');
}

// The current pipe-group editor deliberately refuses to carry equipment.
// If both flanges ever become editable, check point and direction separately.
for (const [op,inlet,outlet,center,axis] of [
  [translate,[4.175,0,1.1],[5.075,0,1.1],[4.625,0,1.1],[0,1,0]],
  [{kind:'rotate',axis:2,pivot:7,degrees:90},[3,1.05,1.1],[3,1.95,1.1],[3,1.5,1.1],[-1,0,0]],
  [{kind:'mirror',axis:1,plane:.5},[4.05,1,1.1],[4.95,1,1.1],[4.5,1,1.1],[0,-1,0]],
]) test('pipe group '+op.kind+' must block P-101 or carry the complete frame',()=>{
  const net=fixture(), original=structuredClone(net);
  let result;
  try { result=group(net,[7,19],op); }
  catch (err) { assert.match(err.message,blocked); }
  assert.deepEqual(net,original);
  if (result) {
    close(point(result,19),inlet);
    close(point(result,20),outlet);
    close(pump(result).centerM,center);
    close(pump(result).shaftAxis,axis);
  }
});

test('a pipe group cannot move only one pump flange',()=>{
  for (const id of [7,19]) {
    const net=fixture();
    assert.throws(()=>group(net,[id],translate),blocked);
    assert.deepEqual(net,fixture());
  }
});

test('a remote group leaves both pump faces and its declared frame unchanged',()=>{
  const net=fixture(), after=group(net,[1,2],translate);
  assert.notDeepEqual(point(after,1),point(net,1));
  for(const id of [19,20]) assert.deepEqual(point(after,id),point(net,id));
  assert.deepEqual(pump(after),pump(net));
});

function editX(net,ids) {
  const sheet=nodeWorksheet(net);
  return sheet.apply(new Map(ids.map(id=>{
    const row=nodeCells(sheet.byId.get(id));
    row[1]=id===19 ? '4.65' : '5.55';
    return [id,row];
  })));
}

test('node worksheet must refuse moving just one declared flange',()=>{
  for (const id of [19,20]) {
    const net=fixture();
    assert.throws(()=>editX(net,[id]),blocked);
    assert.deepEqual(net,fixture());
  }
});

test('node worksheet cannot leave the P-101 centre behind after translating both flanges',()=>{
  const net=fixture();
  const result=editX(net,[19,20]);
  assert.ok(result);
  assert.deepEqual(net,fixture());
  if (result) {
    close(point(result,19),[4.65,0,1.1]);
    close(point(result,20),[5.55,0,1.1]);
    close(pump(result).centerM,[5.1,0,1.1]);
    close(pump(result).shaftAxis,[0,1,0]);
  }
});

test('a mismatched second flange and a hidden pump block the whole downstream edit',async()=>{
  const {moveAlongAxis}=await import('../src/pump-position.ts');
  const net=fixture();
  const before=structuredClone(net);
  const sheet=nodeWorksheet(net);
  const entries=[19,20].map(id=>{
    const cells=nodeCells(sheet.byId.get(id));
    cells[1]=id===19?'4.65':'5.550001';
    return [id,cells];
  });
  const review=sheet.review(new Map(entries));
  assert.equal(review.failures.size,2);
  assert.equal(review.moves.length,0);
  assert.throws(()=>sheet.apply(new Map(entries)),blocked);
  assert.throws(()=>moveAlongAxis(net,0,new Map([[7,3.2],[19,4.65]])),blocked);
  assert.deepEqual(net,before);
});

test('a matched three-axis translation preserves an eccentric declared centre and a signed shaft',()=>{
  const net=fixture();
  pump(net).centerM=[4.4,-1.25,3];
  pump(net).shaftAxis=[0,0,-2];
  const sheet=nodeWorksheet(net), draft=new Map();
  for (const id of [19,20]) {
    const row=nodeCells(sheet.byId.get(id));
    row[1]=id===19?'4.65':'5.55';
    row[2]='-0.12'; row[3]='1.08';
    draft.set(id,row);
  }
  const next=sheet.apply(draft);
  close(pump(next).centerM,[5,-1.37,2.98]);
  assert.deepEqual(pump(next).shaftAxis,[0,0,-2]);
  assert.deepEqual(pump(net).centerM,[4.4,-1.25,3]);
});
