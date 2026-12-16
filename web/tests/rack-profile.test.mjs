import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Matrix4,Vector3 as V} from 'three';
import {envelope} from '../src/envelopes.ts';
import {scanRack} from '../src/rack-scan.ts';
import {findingState,rackReport} from '../src/rack-report.ts';
import {StructuralLayer} from '../src/structure.ts';
import {open,download} from './workbench.mjs';

const angle=Math.PI/20;
const spec={anchor:'node',id:12,part:'support',shape:'box',sizeM:[.4,.3,.2],offsetM:[0,0,0],rotationDeg:[0,0,9]};
const error=.254*(1-Math.cos(angle));
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' vs '+b);
function column(x,y,section={shape:'CHS',h:.508,b:.508,t:.01}) {
  const layer=new StructuralLayer({members:[{id:5,start:[x,y,-1],end:[x,y,1],attrs:{sectionId:1}}],
    sections:{1:section},skipped:0});
  layer.place();
  return layer;
}

test('zero margin retains an actual 2 mm overlap halfway between CHS vertices for pipe, rim and box',async()=>{
  const x=.452*Math.cos(angle),y=.452*Math.sin(angle);
  const layer=column(x,y);
  const volume=envelope(spec,new Matrix4());
  const path={points:[new V(0,0,-.1),new V(0,0,.1)],radius:.2,insulation:0,length:.2};
  const {findings}=await scanRack(layer,[1,2],id=>id===1?path:{...path,chordError:.0001},0,false,()=>true,[volume]);
  assert.equal(findings.length,3);
  for(const item of findings) {
    close(item.gap,error-.002);
    assert.equal(findingState(item),'Review');
  }
  const report=rackReport({findings,scope:'all',rims:[2],pipes:[1],marginM:0,insulation:false,omittedPipes:[]},
    {edges:[2,3].map(id=>({id,kind:{kind:'valve'}}))},layer,'CHS');
  assert.deepEqual(report.settings.valvesWithoutRimData,[3]);
  for(const pair of report.pairs) {
    assert.equal(pair.state,'Review');
    close(pair.profileArcDeviationM,error);
    close(pair.arcDeviationM,error+(pair.part==='rim'?.0001:0));
  }
  layer.dispose();
});

test('member measurements preserve survey coordinates before and after placement',async()=>{
  const x=500000.017;
  const layer=column(x,0,{shape:'rect',b:.1,h:.1});
  for(const shift of [0,x]) {
    layer.place({translationM:[shift,0,0]});
    const v=envelope({...spec,rotationDeg:[0,0,0]},new Matrix4().makeTranslation(x-shift+.245,0,0));
    const {findings}=await scanRack(layer,[],()=>undefined,0,false,()=>true,[v]);
    assert.equal(findings.length,1);
    assert.equal(findingState(findings[0]),'Overlap');
    close(layer.memberBoxes()[0].box.min.x,x-shift-.05);
  }
  layer.dispose();
});

test('a CHS near miss stays in the review filter and exported JSON',async t=>{
  const p=await open(t);
  await p.setInputFiles('#catalog-file',{name:'support.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({spec:'Test',source:'Synthetic',revision:'A',envelopes:[spec]}))});
  await p.locator('#catalog-status').filter({hasText:'Synthetic'}).waitFor({state:'attached'});
  const x=11.5+.452*Math.cos(angle),y=.452*Math.sin(angle);
  await p.click('#structure-panel summary');
  await p.setInputFiles('#structure-file',{name:'column.txt',mimeType:'text/plain',buffer:Buffer.from(`stabileo-model 1
mode 3d
section 1 shape="CHS" h=0.508 b=0.508 t=0.01
node 1 ${x} ${y} 2
node 2 ${x} ${y} 4
member 5 frame 1 2 sectionId=1`)});
  await p.locator('#structure-status').filter({hasText:'column.txt'}).waitFor();
  await p.click('#rack-check');
  await p.selectOption('#rack-scope','volumes');
  await p.fill('#rack-margin','0');
  await p.click('#rack-run');
  await p.check('#rack-issues');
  const row=p.locator('#rack-pairs [data-part=support]');
  await row.click();
  assert.equal(await row.getAttribute('data-state'),'Review');
  assert.match(await row.innerText(),/1.13 mm/);
  assert.match(await p.innerText('#path-note'),/arc error/);
  const report=JSON.parse(await download(p,()=>p.click('#rack-report')));
  assert.equal(report.pairs.length,1);
  assert.equal(report.pairs[0].state,'Review');
  close(report.pairs[0].arcDeviationM,error);
  await p.click('#rack-compact');
  assert.match(await p.innerText('#rack-current'),/Review/);
});
