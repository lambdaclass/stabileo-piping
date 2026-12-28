import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { jointMaxRadialMm, jointModel, type JointDrawing } from "./joint-model.ts";

type Layer = "all" | "axial" | "lateral" | "angular";
export type JointFrame = JointDrawing & {
  axialMm?: number; lateralMm?: number; angularMrad?: number;
};

// All dimensions are drawn in millimetres in joint-local coordinates. A missing
// limit has no glyph. The model stays neutral, including on the restrained side.
export function travelGuides(frame: JointFrame, radius: number, layer: Layer) {
  const guides = new T.Group();
  const x = frame.lengthMm / 2;
  const V = T.Vector3;
  const stroke = (name: string, color: number, points: T.Vector3[], width: number) => {
    const path = new T.CurvePath<T.Vector3>();
    for (let i = 1; i < points.length; i++) path.add(new T.LineCurve3(points[i-1], points[i]));
    const mesh = new T.Mesh(new T.TubeGeometry(path, points.length - 1, width, 6),
      new T.MeshBasicMaterial({ color, depthTest: false, toneMapped: false }));
    mesh.name = name;
    mesh.renderOrder = 3;
    guides.add(mesh);
  };
  const circle = (x: number, r: number) => Array.from({length: 97}, (_,i) =>
    new V(x, r * Math.cos(i * Math.PI / 48), r * Math.sin(i * Math.PI / 48)));
  const thick = radius * .008;
  const a = frame.axialMm;
  if (a && (layer === "all" || layer === "axial")) {
    const r = radius * 1.06;
    for (const sign of [-1,1])
      stroke("axial", 0x55efd0, circle(x + sign * a, r), Math.min(thick, a / 4));
    stroke("span", 0x55efd0, [new V(x-a,r,0), new V(x+a,r,0)], thick);
  }
  const l = frame.lateralMm;
  if (l && (layer === "all" || layer === "lateral")) {
    stroke("lateral", 0x71bdff, circle(x,l), Math.min(thick*1.5,l/8));
    stroke("offset", 0x71bdff, [new V(x,0,0), new V(x,l,0)], Math.min(thick,l/8));
  }
  if (frame.angularMrad && (layer === "all" || layer === "angular")) {
    const angle = frame.angularMrad / 1000;
    const reach = radius * 1.34;
    const point = (theta: number) => new V(x+reach*Math.sin(theta),reach*Math.cos(theta),0);
    const w = Math.min(thick, reach*angle/3);
    for (const theta of [-angle,angle])
      stroke("bend", 0xffa8ee, [new V(x,0,0),point(theta)], w);
    stroke("arc", 0xffa8ee, Array.from({length:33},(_,i)=>point((i/16-1)*angle)), w);
  }
  return guides;
}

function release(group: T.Group) {
  const materials = new Set<T.Material>();
  for (const mesh of group.children) {
    if (!(mesh instanceof T.Mesh)) continue;
    mesh.geometry.dispose();
    for (const m of [mesh.material].flat()) materials.add(m);
  }
  materials.forEach(m=>m.dispose());
  group.removeFromParent();
}

export function jointScene(host: HTMLElement) {
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-1,1,1,-1,0.01,1e6);
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "Joint in neutral position. Arrow keys rotate, plus and minus zoom. Home resets the view.");
  renderer.setPixelRatio(Math.min(2,devicePixelRatio));
  renderer.toneMapping = T.ACESFilmicToneMapping;
  const pmrem = new T.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const env = pmrem.fromScene(room, .03);
  scene.environment = env.texture;
  scene.environmentIntensity = .65;
  room.dispose();
  pmrem.dispose();
  const key = new T.DirectionalLight(0xfff9ee, 2.1);
  key.position.set(3,6,4);
  const rim = new T.DirectionalLight(0xb2ddff, 2.6);
  rim.position.set(-2,2,-4);
  scene.add(key,rim);
  host.prepend(canvas);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.minZoom = .35;
  controls.maxZoom = 15;
  const render = () => renderer.render(scene,camera);
  controls.addEventListener("change",render);
  let model = new T.Group(), guides = new T.Group();
  let box = new T.Vector3(1,1,1);
  let shape = "";
  let faceX = 0;
  let faceDiameter = 1;
  const size = () => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w,h,false);
    const height = Math.max(1.48*box.y, (box.x + .55*box.z)*h/w*1.18);
    camera.top = height/2;
    camera.right = camera.top*w/h;
    camera.bottom = -camera.top;
    camera.left = -camera.right;
    camera.updateProjectionMatrix();
    render();
  };
  const observer = new ResizeObserver(size);
  observer.observe(host);
  const view = (side = false, face = false) => {
    controls.target.set(face ? faceX : 0, 0, 0);
    camera.position.set(side ? 0 : .61, side ? 0 : .32, 1).normalize().multiplyScalar(2*box.length());
    camera.position.add(controls.target);
    camera.zoom = face ? T.MathUtils.clamp(1.5*Math.min(camera.top,camera.right)/faceDiameter,1,15) : 1;
    camera.updateProjectionMatrix();
    controls.update();
    render();
  };
  canvas.onkeydown = e => {
    const step = Math.PI/18;
    const orbit = new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    switch (e.key) {
      case "Home": view(); break;
      case "ArrowLeft": orbit.theta -= step; break;
      case "ArrowRight": orbit.theta += step; break;
      case "ArrowDown": orbit.phi += step; break;
      case "ArrowUp": orbit.phi -= step; break;
      case "+": case "=": camera.zoom *= 1.2; break;
      case "-": camera.zoom /= 1.2; break;
      default: return;
    }
    if (e.key !== "Home") camera.position.setFromSpherical(orbit.makeSafe()).add(controls.target);
    e.preventDefault();
    camera.zoom = T.MathUtils.clamp(camera.zoom,controls.minZoom,controls.maxZoom);
    camera.updateProjectionMatrix();
    controls.update();
    render();
  };
  return {
    view,
    update(f: JointFrame, layer: Layer) {
      const key = JSON.stringify([f.kind,f.pipeOdMm,f.lengthMm,f.bellowsOdMm]);
      const changed = key !== shape;
      if (changed) {
        release(model);
        model = jointModel(f);
        shape = key;
        scene.add(model);
      }
      release(guides);
      const r = jointMaxRadialMm(f);
      guides = travelGuides(f,r,layer);
      scene.add(guides);
      const d = 2*Math.max(r*1.12,f.lateralMm ?? 0);
      box.set(f.lengthMm + 2*Math.max(f.axialMm ?? 0,r*Math.sin((f.angularMrad ?? 0)/1000)*1.34),
        Math.max(d,f.angularMrad ? r*2.7 : 0),d);
      faceDiameter = box.y;
      faceX = f.lengthMm/2;
      if (changed) view();
      size();
    },
    dispose() {
      observer.disconnect();
      controls.dispose();
      release(guides);
      release(model);
      env.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
}
