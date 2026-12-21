import * as THREE from "three";
import {accessory} from "./catalog-parts.ts";
import type {Accessory} from "./catalog.ts";

// One renderer per open dialog. Reuse the production geometry and redraw only on change.
export function preview(canvas:HTMLCanvasElement) {
  const renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:true});
  renderer.setSize(600,360,false);
  const scene=new THREE.Scene();
  const light=new THREE.DirectionalLight(0xfffdf7,2.7);
  light.position.set(-2,-3,5);
  scene.add(light,new THREE.HemisphereLight(0xffffff,0xdcedff,1.8));
  const group=new THREE.Group();
  scene.add(group);
  const clear=()=>{
    group.children.forEach(child=>{
      const mesh=child as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>;
      mesh.material.dispose();
      mesh.geometry.dispose();
    });
    group.clear();
    renderer.clear();
  };
  return {
    draw(item:Accessory) {
      clear();
      accessory({add(_,geo,frame,color){
        const mesh=new THREE.Mesh(geo,new THREE.MeshStandardMaterial({
          color:color.kind==="fixed"?color.hex:0x819399,side:THREE.DoubleSide
        }));
        if(frame) mesh.applyMatrix4(frame);
        group.add(mesh);
      }}, item,new THREE.Vector3(),0,new THREE.Vector3(1,0,0));
      const bounds=new THREE.Box3().setFromObject(group,true);
      const center=bounds.getCenter(new THREE.Vector3());
      const r=bounds.getSize(new THREE.Vector3()).length()*.54;
      const camera=new THREE.OrthographicCamera(-r*5/3,r*5/3,r,-r,.01*r,10*r);
      camera.up.set(0,0,1);
      const side=item.family==="uBolt"?new THREE.Vector3(3,-1.4,.9):new THREE.Vector3(1.25,-3,1);
      camera.position.copy(center).addScaledVector(side,r);
      camera.lookAt(center);
      renderer.render(scene,camera);
    },
    clear,
    dispose(){ clear(); renderer.dispose(); renderer.forceContextLoss(); }
  };
}
