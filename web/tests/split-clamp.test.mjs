import test from "node:test";
import assert from "node:assert/strict";
import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from "three";
import { clampBounds, splitClamp, validateClamp } from "../src/split-clamp.ts";

const dn100 = Object.freeze({od:114.3, width:44, band:6, gap:8, lug:9, bolt:12, reach:22});
const small = {od:33.4, width:25.2, band:3, gap:5, lug:6, bolt:12, reach:13.2};
const close = (u,v) => assert.ok(Math.abs(u-v)<1e-4, u+" mm versus "+v+" mm");
const count = (parts,name) => parts.filter(p=>p.geometry.name===name);

function build(t,mm) {
  const material = new MeshBasicMaterial({side:DoubleSide});
  const parts = [];
  t.after(()=>{
    material.dispose();
    for (const p of parts) p.geometry.dispose();
  });
  splitClamp(mm,(geometry,color)=>{
    assert.ok(Number.isInteger(color) && color>=0 && color<=0xffffff);
    assert.equal(geometry.groups.length,0);
    geometry.computeBoundingBox();
    parts.push(new Mesh(geometry,material));
  });
  return parts;
}

test("centred millimetre envelope contains every baked metre vertex, including projecting studs",t=>{
  for (const [mm,want] of [[dn100,[44,202.7,126.3]], [small,[25.2,98.2,47.72]]]) {
    const bounds = clampBounds(mm);
    bounds.forEach((v,i)=>close(v,want[i]));
    const parts = build(t,mm);
    assert.equal(new Set(parts.map(p=>p.geometry)).size,parts.length);
    const extrema = [0,0,0];
    for (const {geometry:g} of parts) {
      const pos = g.getAttribute("position"), normal = g.getAttribute("normal");
      assert.ok(pos.count>0 && pos.count===normal.count);
      const p = new Vector3();
      for(let i=0;i<pos.count;i++) {
        close(p.fromBufferAttribute(normal,i).length(),1);
        p.fromBufferAttribute(pos,i).multiplyScalar(1000);
        assert.ok(Math.hypot(p.y,p.z)>=mm.od/2-1e-4);
        for (let j=0;j<3;j++) extrema[j] = Math.max(extrema[j],Math.abs(p.getComponent(j)));
      }
    }
    extrema.forEach((v,i)=>close(2*v,want[i]));
  }
});

test("the two split bands preserve the bare pipe bore, width, thickness and clear opening",t=>{
  const bands = count(build(t,dn100),"band");
  assert.equal(bands.length,2);
  const {od,width,band,gap} = dn100;
  for (const {geometry:g} of bands) {
    const {min,max} = g.boundingBox;
    close((max.x-min.x)*1000,width);
    close(Math.min(Math.abs(min.z),Math.abs(max.z))*1000,gap/2);
    close(Math.max(Math.abs(min.z),Math.abs(max.z))*1000,od/2+band);
  }
  // Fire rays from the pipe axis through the triangles, not just their vertices.
  for(let i=0;i<360;i++) {
    const a = Math.PI*i/180;
    const ray = new Raycaster(new Vector3(.002,0,0),new Vector3(0,Math.cos(a),Math.sin(a)));
    const hits = ray.intersectObjects(bands);
    if (i===0 || i===180) assert.equal(hits.length,0);
    if (od*Math.abs(Math.sin(a))<gap) continue;
    assert.ok(hits.length>=2);
    assert.ok(Math.abs(hits[0].distance*1000-od/2)<.04);
    if (i===90 || i===270) close(hits.at(-1).distance*1000,od/2+band);
  }
});

test("each bolt passes through both ears and washers with the head and nut seated",t=>{
  const parts = build(t,dn100);
  const {od,band,bolt,reach,lug,gap} = dn100;
  for (const side of [-1,1]) {
    const axis = side*(od/2+band+reach);
    const onSide = parts.filter(p=>p.geometry.boundingBox.getCenter(new Vector3()).y*side>0);
    const z = (mesh,end)=>mesh.geometry.boundingBox[end].z*1000;
    const pair = name=>{
      const matches = count(onSide,name).sort((a,b)=>z(a,"min")-z(b,"min"));
      assert.equal(matches.length,2,name);
      return matches;
    };
    const one = name=>{
      const matches = count(onSide,name);
      assert.equal(matches.length,1,name);
      return matches[0];
    };
    const [lower,upper] = pair("lug"), [under,over] = pair("washer");
    const pin = one("bolt"), head = one("head"), nut = one("nut");
    const {min,max} = pin.geometry.boundingBox;
    close((max.y+min.y)*500,axis);
    close((max.y-min.y)*1000,bolt);
    close(z(upper,"min"),gap/2);
    close(z(lower,"max"),-gap/2);
    close(z(upper,"max"),gap/2+lug);
    close(z(lower,"min"),-gap/2-lug);
    close(z(lower,"min"),z(under,"max"));
    close(z(upper,"max"),z(over,"min"));
    close(z(head,"min"),z(over,"max"));
    close(z(nut,"max"),z(under,"min"));
    assert.ok(z(pin,"min")<z(nut,"min"));
    close(z(pin,"max"),z(head,"min"));
    for (const x of [.02*bolt,.7*bolt]) {
      const ray = new Raycaster(new Vector3(x/1000,axis/1000,.2),new Vector3(0,0,-1));
      for (const part of [lower,upper,under,over,nut]) {
        assert.equal(ray.intersectObject(part).length>0,x>bolt/2,part.geometry.name);
      }
    }
  }
});

test("invalid clamp inputs cannot emit partial geometry or a misleading review box",()=>{
  const rejected = [{gap:100},{lug:55},{width:25.19},{reach:13.19}];
  for (const name of Object.keys(dn100)) for (const value of [0,-2,NaN,Infinity,"5",undefined,10001])
    rejected.push({[name]:value});
  let emitted = 0;
  for (const patch of rejected) {
    const mm = {...dn100,...patch};
    assert.throws(()=>validateClamp(mm));
    assert.throws(()=>clampBounds(mm));
    assert.throws(()=>splitClamp(mm,()=>emitted++));
  }
  assert.equal(emitted,0);
});

test("the wide band drills both bolt rows on both lugs and clears adjacent washers", t=>{
  const mm={...dn100,width:88,pitch:46};
  for(const pitch of [0,-46,NaN,Infinity,25.19,62.81]) assert.throws(()=>validateClamp({...mm,pitch}));
  const meshes=build(t,mm);
  const bolts=count(meshes,"bolt");
  assert.equal(bolts.length,4);
  assert.equal(count(meshes,"washer").length,8);
  assert.equal(count(meshes,"nut").length,4);
  for(const bolt of bolts) {
    const centre=bolt.geometry.boundingBox.getCenter(new Vector3());
    close(Math.abs(centre.x)*1000,mm.pitch/2);
    const hits=x=>new Raycaster(new Vector3(x,centre.y,.2),new Vector3(0,0,-1))
      .intersectObjects(count(meshes,"lug")).length;
    assert.equal(hits(centre.x),0);
    assert.ok(hits(centre.x+.009)>0);
    assert.ok(hits(0)>0);
  }
});
