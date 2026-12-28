import {splitClamp} from "./split-clamp.ts";
import * as THREE from "three";
import type { Accessory, Handwheel, ValveSpec } from "./catalog.ts";
import { box, cylX, cylY, cylZ, ellipsoid, makeFrame, ringX, ringZ, weldBead } from "./viewer-parts.ts";
import { addFlangeJoint, edgeColor, fixed, HEX, type PartSink } from "./viewer-components.ts";

// The displayed valve and the clearance scan share the same local axes and rim.
export function valveFrame(mid:THREE.Vector3,dir:THREE.Vector3,wheel?:Handwheel) {
  const frame=makeFrame(mid,dir);
  if(wheel?.rollDeg) frame.multiply(new THREE.Matrix4().makeRotationX(THREE.MathUtils.degToRad(wheel.rollDeg)));
  return frame;
}

function rimProfile(w:Handwheel) {
  return {major:(w.odM-w.rimM)/2,minor:w.rimM/2,z:w.heightM,segments:128};
}

export function rimPath(frame:THREE.Matrix4,wheel:Handwheel) {
  const {major,minor,z,segments}=rimProfile(wheel);
  const points=Array.from({length:segments},(_,i)=>{
    const a=2*Math.PI*i/segments;
    return new THREE.Vector3(major*Math.cos(a),major*Math.sin(a),z).applyMatrix4(frame);
  });
  points.push(points[0].clone());
  // Bound the arc-to-chord deviation when screening close pairs.
  return {points,radius:minor,length:2*Math.PI*major,insulation:0,chordError:major*(1-Math.cos(Math.PI/segments))};
}

// Castings, spokes and stem thickness remain schematic.
export function catalogValve(sink:PartSink,frame:THREE.Matrix4,v:ValveSpec,len:number,od:number,closed:boolean) {
  const r=od/2,h=v.faceM/2,key="edge:"+v.edge;
  const body=edgeColor(v.edge,"body",HEX.valveBody);
  const metal=(g:THREE.BufferGeometry,c=HEX.flange as number)=>sink.add("metal",g,frame,fixed(c),key);
  const cast=(g:THREE.BufferGeometry)=>sink.add("paint",g,frame,body,key);
  for(const side of [-1,1]) {
    if(len>v.faceM) sink.add("metal",cylX(r,r,side*h,side*len/2),frame,edgeColor(v.edge,"pipe",HEX.pipe),key);
    const x=side*h;
    if(v.connection==="weld") metal(weldBead(r,x),HEX.weld);
    else if(v.connection==="union") metal(cylX(1.4*r,1.4*r,x-.3*r,x+.3*r,6));
    else addFlangeJoint(sink,frame,od,x,v.connection==="weldNeck"&&side<0,v.connection==="weldNeck"&&side>0,key,24);
  }
  cast(cylX(r*1.12,r*1.12,-h,h));
  if(v.family==="ball") cast(ellipsoid(h*.86,r*1.55,r*1.55,0,0,0,24));
  else if(v.family==="butterfly") {
    cast(cylX(1.65*r,1.65*r,-h*.75,h*.75));
    metal(cylZ(.25*r,.25*r,-2*r,2*r));
  } else if(v.family==="gate") {
    cast(box(1.15*h,2.25*r,3.4*r,0,0,.45*r));
    cast(cylZ(1.1*r,.68*r,1.8*r,2.7*r));
  } else {
    cast(ellipsoid(.8*h,1.36*r,1.46*r,0,0,.25*r,24));
    cast(cylZ(r,.86*r,r,2*r));
    metal(cylZ(1.12*r,1.12*r,2*r,2.25*r));
    if(v.family==="check") metal(cylX(.48*r,0,-h*.4,h*.4,4).translate(0,-1.35*r,.2*r));
    if(v.family==="control") for(const side of [-1,1]) metal(box(.24*r,.24*r,1.25*r,0,side*.72*r,2.8*r));
  }
  const rim=v.handwheel ? rimProfile(v.handwheel) : {major:1.6*r,minor:.11*r,z:3.6*r,segments:28};
  if(v.actuator!=="none") metal(cylZ(.15*r,.15*r,1.1*r,rim.z));
  const accent=closed ? HEX.closedMarker : HEX.handwheel;
  if(v.actuator==="manual") {
    metal(ringZ(rim.major,rim.minor,rim.z,rim.segments),accent);
    for(const a of [0,Math.PI/2]) metal(box(2*rim.major,.12*r,.11*r,0,0,rim.z).rotateZ(a),accent);
  } else if(v.actuator==="electric") {
    metal(box(2.6*r,2.4*r,1.8*r,0,0,4*r),0xd18b31);
    metal(cylX(.74*r,.74*r,1.3*r,2.5*r).translate(0,0,4*r));
  } else if(v.actuator==="pneumatic") {
    metal(ellipsoid(2.15*r,2.15*r,r,0,0,4.15*r,28),0x217f78);
    metal(ringZ(2.15*r,.08*r,4.15*r));
  }
  return {faceToFace:v.faceM,height:Math.max(5.25*r,rim.z+rim.minor),width:Math.max(2.2*r,rim.major+rim.minor)};
}

export function accessory(sink:PartSink,item:Accessory,at:THREE.Vector3,pipeRadius:number,tangent:THREE.Vector3) {
  const r=item.diameterM/2,h=item.heightM;
  const m=new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(item.rotationDeg??0)).setPosition(at);
  const hardware=["constantHanger","variableHanger","uBolt","trunnion","pipeShoe","splitClamp","fourBoltClamp"].includes(item.family);
  const add=(g:THREE.BufferGeometry,color=0x9cb3bf)=>sink.add(hardware?"support":"metal",g,m,fixed(color),"node:"+item.node);
  const dark=0x345067;
  if(item.template) {
    const t=item.template,d=t.mm;
    switch(t.family) {
      case "splitClamp": case "fourBoltClamp": return splitClamp(d,add);
      case "pipeShoe": {
        // Draw the transverse YZ sections in mm and extrude the full axial length.
        const extrude=(s:THREE.Shape,color:number)=>{
          const geo=new THREE.ExtrudeGeometry(s,{depth:d.length,bevelEnabled:false,curveSegments:32});
          geo.translate(0,0,-d.length/2);
          geo.applyMatrix4(new THREE.Matrix4().makeBasis(
            new THREE.Vector3(0,1,0),new THREE.Vector3(0,0,1),new THREE.Vector3(1,0,0)));
          add(geo.scale(.001,.001,.001),color);
        };
        const r=d.od/2, outer=r+d.pad, bottom=-r-d.height, plate=bottom+d.base;
        const half=d.web/2, fillet=d.weld;
        const z=(y:number)=>-Math.sqrt(outer*outer-y*y);
        add(box(d.length/1000,d.width/1000,d.base/1000,0,0,(bottom+d.base/2)/1000),0x47647a);
        const pad=new THREE.Shape();
        pad.absarc(0,0,r,-3*Math.PI/4,-Math.PI/4,false);
        pad.absarc(0,0,outer,-Math.PI/4,-3*Math.PI/4,true);
        pad.closePath();
        extrude(pad,0x3b8893);
        const web=new THREE.Shape();
        web.moveTo(-half,plate);
        web.lineTo(half,plate);
        for(let i=0;i<=16;i++) {
          const y=half-i*d.web/16;
          web.lineTo(y,z(y));
        }
        web.closePath();
        extrude(web,0x6c9faa);
        for(const side of [-1,1]) {
          const a=side*half,b=side*(half+fillet);
          for(const upper of [false,true]) {
            const seam=new THREE.Shape();
            seam.moveTo(a,upper?z(a):plate);
            seam.lineTo(b,upper?z(b):plate);
            seam.lineTo(a,upper?z(a)-fillet:plate+fillet);
            seam.closePath();
            extrude(seam,0xc2874e);
          }
        }
        return;
      }
      case "uBolt": {
        const wire=d.rod/2000,bend=d.clear/2000+wire;
        const end=-d.drop/1000,thread=end+d.thread/1000;
        add(new THREE.TorusGeometry(bend,wire,16,48,Math.PI).rotateX(Math.PI/2).rotateZ(Math.PI/2),0x387c88);
        for(const y of [-bend,bend]) {
          if(thread<0) add(cylZ(wire,wire,thread,0,24,0,y),0x387c88);
          add(cylZ(wire,wire,end,thread,24,0,y),dark);
        }
        return;
      }
      case "trunnion":{
        const z=-d.drop/1000;
        add(cylZ(r,r,z,0,40),0x357a87);
        add(box(d.width/1000,d.depth/1000,d.thickness/1000,0,0,(z-h)/2),dark);
        return;
      }
      case "gauge":{
        const back=d.back/1000, front=back-d.depth/1000, stem=d.square/1000;
        const lip=Math.min(.08*r,d.depth/6000);
        add(box(stem,stem,h,0,0,h/2),0xb98a42);
        add(cylY(r,r,front+lip,back,64,0,h),dark);
        add(cylY(r,r,front+.3*lip,front+lip,64,0,h),0xb8cbda);
        add(cylY(.92*r,.92*r,front+.2*lip,front+.3*lip,64,0,h),0xf5fafc);
        for(let i=-6;i<=6;i++) {
          add(box(.026*r,.08*lip,.11*r).translate(0,0,.8*r).rotateY(i*Math.PI/8).translate(0,front+.13*lip,h),dark);
        }
        add(box(.05*r,.08*lip,.87*r).translate(0,0,.26*r).rotateY(.76).translate(0,front+.05*lip,h),0xb73330);
        return;
      }
      case "transmitter":{
        const geo=new THREE.BufferGeometry().setAttribute("position",new THREE.Float32BufferAttribute(t.trianglesMm!,3));
        geo.scale(.001,.001,.001);
        geo.computeVertexNormals();
        add(geo,0x388398);
        return;
      }
    }
  }
  switch(item.family) {
    case "blindFlange":
      m.copy(makeFrame(at,tangent.clone().negate()));
      add(cylX(r,r,0,h,36));
      add(cylX(.95*r,.95*r,-h,0,36),dark);
      add(ringX(.97*r,.03*r,0),0xb89052);
      for(let i=0;i<8;i++) {
        const a=i*Math.PI/4;
        add(cylX(.065*r,.065*r,h,h+.08*r,6).translate(0,.8*r*Math.cos(a),.8*r*Math.sin(a)),dark);
      }
      break;
    case "gauge":
    case "transmitter":
    case "flowmeter":
      add(cylZ(.13*r,.13*r,0,h));
      if(item.family==="gauge") {
        add(cylY(r,r,-.3*r,.3*r,32,0,h),dark);
        add(cylY(.9*r,.9*r,-.34*r,-.3*r,32,0,h),0xf2f6fa);
        add(box(.08*r,.06*r,.8*r).translate(0,0,.4*r).rotateY(.76).translate(0,-.38*r,h),0xb73330);
      } else {
        add(box(2*r,r,1.5*r,0,0,h),0x1f8293);
        add(box(1.5*r,.1*r,.8*r,0,-.52*r,h),dark);
        if(item.family==="flowmeter") add(cylX(1.4*pipeRadius,1.4*pipeRadius,-r,r),0x1f8293);
      }
      break;
    case "exchanger":
      add(cylX(r,r,0,h));
      for(const x of [.12*h,.88*h]) {
        add(ringX(r,.09*r,x),dark);
        add(box(.25*r,1.6*r,.68*r,x,0,-1.1*r),dark);
      }
      break;
    case "tank":
    case "vessel":
      add(cylZ(r,r,0,h));
      for(const z of [0,h]) {
        add(ringZ(r,.028*r,z),dark);
        if(item.family==="vessel") add(ellipsoid(r,r,r*.45,0,0,z,28));
      }
      break;
    case "uBolt":
      add(new THREE.TorusGeometry(r,r*.075,8,28,Math.PI).rotateY(Math.PI/2),dark);
      for(const y of [-r,r]) {
        add(cylZ(.075*r,.075*r,-h,0,12,0,y),dark);
        add(cylZ(.18*r,.18*r,-h,-h+.22*r,6,0,y),dark);
      }
      add(box(.5*r,2.6*r,.15*r,0,0,-h+.24*r));
      break;
    case "trunnion":
      add(cylZ(r,r,-h,0));
      add(box(3*r,3*r,.2*r,0,0,-h),dark);
      break;
    case "constantHanger":
    case "variableHanger":
      add(cylZ(.1*r,.1*r,0,h));
      if(item.family==="constantHanger") {
        add(box(2*r,1.45*r,1.4*r,0,0,h),dark);
        add(cylY(.58*r,.58*r,-.8*r,.8*r,24,0,h),0xe1a43e);
      } else {
        add(cylZ(r,r,h-1.5*r,h+1.5*r),dark);
        for(const z of [-1,0,1]) add(ringZ(r,.07*r,h+z*r),0xe1a43e);
      }
  }
}
