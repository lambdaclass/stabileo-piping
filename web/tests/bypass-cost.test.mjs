import assert from 'node:assert/strict';
import {test} from 'node:test';
import {externalEnds,tieInBreakEven,beamAlternatives,comparePrice,priceWindow,routeDiameter,routePrice,routeSchedules,routeSection} from '../src/bypass-cost.ts';

test('include original chain once and only change the selected walls',()=>{
  assert.deepEqual(routeSchedules(['40','40'],['40','80','80']),[undefined,'80']);
  assert.deepEqual(routeSchedules(['80','40'],['40','80']),[undefined,'40','80']);
  assert.throws(()=>routeSchedules(['80'],['missing']));
  const net={edges:[1,2,3].map(id=>({id,kind:{schedule:'40',dn:150}}))};
  assert.equal(routeSection(net,[2]),net);
  const next=routeSection(net,[1,3],'80');
  assert.deepEqual(next.edges.map(e=>e.kind.schedule),['80','40','80']);
  assert.deepEqual(net.edges.map(e=>e.kind.schedule),['40','40','40']);
});

test('price additional installation work only on new rests, never rank an unknown price or an incomplete result first',()=>{
  const p={shoeExtraUsd:15,steelExtraUsd:20};
  assert.deepEqual(routePrice(100,2,p),{shoes:30,steel:40,total:170});
  assert.equal(routePrice(undefined,1,p).total,undefined);
  assert.throws(()=>routePrice(10,1,{...p,steelExtraUsd:-1}));
  assert.throws(()=>routePrice(10,1,{...p,shoeExtraUsd:NaN}));
  const row=(status,cost,rests)=>({result:{status,cost},...routePrice(cost,rests,p)});
  const rows=[row('fail',1,1),row('pass',undefined,0),row('pass',100,2),row('incomplete',40,0),row('pass',120,1)];
  assert.equal(rows.sort(comparePrice)[0].total,155);
});

test('new diameters cannot silently resize equipment or leave transitions at adjacent runs',()=>{
  const pipe=(id,from,to,dn)=>({id,from,to,kind:{kind:"pipe",dn,schedule:"40"}});
  const net={edges:[pipe(1,1,2,150),pipe(2,2,3,150),pipe(3,3,4,200)]};
  const sized=routeDiameter(net,[1,2],200);
  assert.deepEqual(sized.edges.map(e=>e.kind.dn),[200,200,200]);
  assert.equal(net.edges[0].kind.dn,150);
  assert.throws(()=>routeDiameter(net,[1,2],100),/tie-in/);
  assert.throws(()=>routeDiameter(net,[1,2],222),/Unknown/);
  net.edges[2].kind.kind="pump";
  assert.throws(()=>routeDiameter(net,[1,2],200),/equipment/);
  assert.equal(routeDiameter(net,[1,2],150),net);
});

test('installation price window uses the tightest bounds and excludes unavailable or overloaded options',()=>{
  const option=(cost,rests,ratio)=>({result:{status:"pass",cost},rests,total:cost+20*rests,
    rackCheck:{status:ratio>1?"above":"within",critical:{ratio}}});
  const winner=option(100,2,.5),low=option(90,3,.8),high=option(160,0,.4);
  const choices=[low,high,option(81,3,1.1),option(95,4,.6),option(141,1,.5),option(100,2,.7),winner];
  assert.deepEqual(priceWindow(winner,choices,true),{lower:{usd:10,route:low},upper:{usd:30,route:high}});
  assert.equal(choices.sort((a,b)=>comparePrice(a,b,true))[0],winner);
  assert.deepEqual(priceWindow(winner,[winner],true),{lower:undefined,upper:undefined});
});

test('backup cost excludes one selected location and carries through eligibility, limits and cost ties',()=>{
  const row=(ids,total,ratio)=>({sites:ids.map(member=>({member})),result:{status:"pass"},total,
    rackCheck:{status:ratio>1?"above":"within",critical:{ratio}}});
  const best=row([1,2,3],10,.6), alt=row([2,3,4],15,.7);
  const others=[row([2,3],11,1.1), row([2,3],15,.8),alt,row([1,3],20,.9)];
  assert.deepEqual(beamAlternatives(best,others,true,[2]),[
    {member:1,status:"available",alternative:alt,extraUsd:5},
    {member:2,status:"required"},{member:3,status:"noneInStudy"},
  ]);
  assert.equal(beamAlternatives(best,others,false,[])[0].extraUsd,1);
});

test('sub-cent changes do not override member demand when choosing the least expensive rack route',()=>{
  const row=(total,ratio,id)=>({sites:[{member:id}],total,result:{status:"pass"},rackCheck:{status:"within",critical:{ratio}}});
  const lowDemand=row(120.001,.53,1), highDemand=row(120,.93,2);
  assert.ok(comparePrice(lowDemand,highDemand,true)<0);
  assert.equal(beamAlternatives(lowDemand,[highDemand],true,[])[0].extraUsd,0);
  assert.ok(comparePrice({...lowDemand,total:120.01},highDemand,true)>0);
});

test('only unattached network terminals can be declared as external tie-ins',()=>{
  const chain=[{id:2,from:4,to:7},{id:4,from:7,to:9}];
  const net={edges:chain.slice()};
  assert.deepEqual(externalEnds(net,chain),[4,9]);
  net.edges.push({id:5,from:3,to:4,kind:{kind:"pump"}});
  assert.deepEqual(externalEnds(net,chain),[9]);
  net.edges.push({id:6,from:9,to:20,kind:{kind:"pipe"}});
  assert.deepEqual(externalEnds(net,chain),[]);
});

test('price confirmed external ends exactly once per DN change and hold this cost fixed in support sensitivity',()=>{
  const charge=(nodes,usdPerEnd)=>({shoeExtraUsd:15,steelExtraUsd:5,externalTieIns:{nodes,usdPerEnd,existingDn:150}});
  const row=(dn,cost,rests,pricing)=>({dn,rests,result:{status:"pass",cost},...routePrice(cost,rests,pricing,dn)});
  const p=charge([1,2],25);
  const small=row(100,100,2,p), original=row(150,180,1,p);
  assert.equal(small.total,190);
  assert.equal(small.tieIns,50);
  assert.equal(original.total,200);
  assert.equal(original.tieIns,0);
  assert.equal(priceWindow(small,[small,original],false).upper.usd,30);
  assert.equal(tieInBreakEven([small,original],p.externalTieIns,false),30);
  assert.equal(tieInBreakEven([small,original],p.externalTieIns,true),undefined);
  assert.equal(tieInBreakEven([small],p.externalTieIns,false),undefined);
  assert.equal(tieInBreakEven([original,row(100,210,1,p)],p.externalTieIns,false),undefined);
  assert.equal([small,original].sort(comparePrice)[0],small);
  assert.equal([row(100,100,2,charge([1,2],35)),original].sort(comparePrice)[0],original);
  assert.equal(row(200,150,0,charge([2],35)).total,185);
  assert.equal(row(200,undefined,2,p).total,undefined);
  for (const bad of [charge([1,1],20),charge([],20),charge([1],-1),charge([1],NaN),charge([1,2],Number.MAX_VALUE)]) {
    assert.throws(()=>row(100,100,1,bad));
  }
});
