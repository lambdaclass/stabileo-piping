// Exploded teaching model. Only the highlighted reaction circle represents G.
// Shaded parts, bolt count and separation are schematic, never solver inputs.
import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export function assembly(host: HTMLElement) {
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-3, 3, 1.65, -1.65, 0.1, 50);
  camera.position.set(5, 2.6, 5.6);
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-label", "Schematic bolted joint. Drag to rotate.");
  host.append(canvas);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableZoom = false;
  const materials = [0x89a6bf, 0xc6d5df, 0xffad49, 0x39d6c3, 0x476984].map(
    (color) => new T.MeshStandardMaterial({ color, metalness: 0.32, roughness: 0.49, side: T.DoubleSide }),
  );
  function ring(x: number, r: number, inner: number, width: number, material: number) {
    const shape = new T.Shape();
    shape.absarc(0, 0, r, 0, 2 * Math.PI, false);
    const hole = new T.Path();
    hole.absarc(0, 0, inner, 0, 2 * Math.PI, true);
    shape.holes.push(hole);
    if (r === 1)
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        const bore = new T.Path();
        bore.absarc(0.827 * Math.cos(a), 0.827 * Math.sin(a), 0.083, 0, 2 * Math.PI, true);
        shape.holes.push(bore);
      }
    const geometry = new T.ExtrudeGeometry(shape, {
      depth: width,
      curveSegments: 40,
      bevelSegments: 2,
      bevelSize: 0.008,
      bevelThickness: 0.008,
    });
    const mesh = new T.Mesh(geometry, materials[material]);
    mesh.rotation.y = Math.PI / 2;
    mesh.position.x = x - width / 2;
    scene.add(mesh);
  }
  function stud(x: number, r: number, width: number, angle: number, facets: number, material: number) {
    const mesh = new T.Mesh(new T.CylinderGeometry(r, r, width, facets), materials[material]);
    mesh.rotation.z = Math.PI / 2;
    mesh.position.set(x, 0.827 * Math.sin(angle), -0.827 * Math.cos(angle));
    scene.add(mesh);
  }
  ring(0, 0.68, 0.48, 0.058, 2);
  for (const side of [-1, 1]) {
    ring(side * 0.56, 1, 0.46, 0.18, 0);
    ring(side * 0.75, 0.64, 0.46, 0.19, 4);
    ring(side * 1.05, 0.52, 0.46, 0.42, 0);
    ring(side * 0.45, 0.68, 0.46, 0.035, 1);
    for (let i = 0; i < 8; i++) {
      stud(side * 0.76, 0.115, 0.147, (i * Math.PI) / 4, 6, 1);
      stud(side * 0.7, 0.13, 0.034, (i * Math.PI) / 4, 32, 4);
    }
  }
  for (let i = 0; i < 8; i++) stud(0, 0.058, 1.9, (i * Math.PI) / 4, 24, 1);
  const circle = new T.Mesh(new T.TorusGeometry(0.581, 0.015, 10, 100), materials[3]);
  circle.rotation.y = Math.PI / 2;
  circle.position.x = 0.056;
  scene.add(circle);
  scene.add(new T.HemisphereLight(0xe1f5ff, 0x7388ac, 1.7));
  const light = new T.DirectionalLight(0xffffff, 2.5);
  light.position.set(3, 5, 2);
  scene.add(light);
  const render = () => renderer.render(scene, camera);
  controls.addEventListener("change", render);
  const resize = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    camera.right = (1.48 * w) / h;
    camera.left = -camera.right;
    camera.top = 1.48;
    camera.bottom = -1.48;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    render();
  });
  resize.observe(host);
  return () => {
    resize.disconnect();
    controls.dispose();
    for (const m of materials) m.dispose();
    for (const child of scene.children) if (child instanceof T.Mesh) child.geometry.dispose();
    renderer.dispose();
    canvas.remove();
  };
}
