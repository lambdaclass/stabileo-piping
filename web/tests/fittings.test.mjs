import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Vector3 as V,Group} from 'three';
import {miterPath,miterShell,reducerShell,pathLength} from '../src/fitting-geometry.ts';
import {parseCatalog} from '../src/catalog.ts';
import {pumpFrame} from '../src/pump-frame.ts';
import {loadGlyphs} from '../src/load-glyphs.ts';

test('quarter bends preserve both terminals and explicit miter development for short and long radii',()=>{
 for(const r of [.15,.225]) for(const joints of [1,2,3,6]){
   const arc={getPoint:t=>new V(Math.cos(t*Math.PI/2)*r,Math.sin(t*Math.PI/2)*r,0),
     getTangent:t=>new V(-Math.sin(t*Math.PI/2),Math.cos(t*Math.PI/2),0)};
   const points=miterPath(arc,r,Math.PI/2,joints);
   assert.ok(points[0].equals(arc.getPoint(0)) && points.at(-1).equals(arc.getPoint(1)));
   assert.ok(Math.abs(pathLength(points)-2*joints*r*Math.tan(Math.PI/4/joints))<1e-10);
   const geo=miterShell(points,.05,16,0,points.length-1);
   assert.ok(geo.attributes.position.array.every(Number.isFinite));
   assert.ok(Math.abs(geo.attributes.position.getY(0))<1e-6);
 }
});

test('reducer follows both face centres and rejects an inconsistent eccentric direction or outlet size',()=>{
 const edge=(id,from,to,dn)=>({id,from,to,kind:{kind:'pipe',dn}});
 const r0=.1683/2, r1=.1143/2;
 for(const sign of [-1,0,1]){
   const z=sign*(r0-r1);
   const net={edges:[edge(1,1,2,150),edge(2,2,3,150),edge(3,3,4,100)],
     nodes:[[-1,0,0],[0,0,0],[.25,0,z],[1,0,z]].map((position,i)=>({id:i+1,position}))};
   const spec={edge:2,family:sign?'eccentric':'concentric',axis:[1,0,0],inletOdM:r0*2,outletOdM:r1*2};
   const read=s=>parseCatalog(JSON.stringify({spec:'Test',source:'Fixture',revision:'1',reducers:[s]}),net);
   assert.equal(read(spec).reducers[0].family,spec.family);
   assert.throws(()=>read({...spec,axis:[0,0,1]}));
   assert.throws(()=>read({...spec,outletOdM:.15}));
   const shell=reducerShell(new V(),new V(.25,0,z),new V(1,0,0),r0,r1,20);
   for(let i=0;i<40;i++){
     const p=new V().fromBufferAttribute(shell.attributes.position,i);
     assert.ok(Math.abs(p.distanceTo(i%2 ? new V(.25,0,z) : new V())-(i%2?r1:r0))<1e-6);
   }
 }
});

test('rotated pump arrowheads follow signed forces and right hand moments at each nozzle',()=>{
 const applied={fx:-1,fy:2,fz:3,mx:1,my:-2,mz:-3};
 const frame=pumpFrame({centerM:[0,0,0],shaftAxis:[0,1,0],nozzles:[
  {position:[-1,0,0],axisGlobal:[0,-1,0],applied},{position:[0,1,0],axisGlobal:[-1,0,0],applied}
 ]},new V(0,-1,0),new V(-1,0,0));
 for(const port of [0,1]) for(const mode of ['force','moment']){
   const group=new Group();
   loadGlyphs(group,frame,port,mode,1);
   const heads=group.children.filter(x=>x.geometry.type==='ConeGeometry');
   assert.equal(heads.length,3);
   for(const [i,head] of heads.entries()){
     const tangent=new V(0,1,0).applyQuaternion(head.quaternion);
     const radial=head.position.clone().sub(frame.ports[port].point);
     const axis=mode==='force'?tangent:radial.cross(tangent).normalize();
     const sign=(mode==='force'?[-1,1,1]:[1,-1,-1])[i];
     assert.ok(axis.dot(frame.axes[i])*sign>.99999);
   }
 }
});
