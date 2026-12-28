import { Matrix4, Quaternion, Vector3 } from "three";

export const maxEquipmentGlbBytes = 10 * 1024 * 1024;
const maxTriangles = 5000;
type Dict = Record<string, unknown>;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error("GLB: " + message);
}
function object(value: unknown): Dict {
  check(value && typeof value === "object" && !Array.isArray(value), "Expected an object.");
  return value as Dict;
}
function array(value: unknown): unknown[] {
  check(Array.isArray(value), "Expected a list.");
  return value;
}
function integer(value: unknown, min = 0): number {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= min, "Invalid index, count or offset.");
  return value;
}
function item(list: unknown[], index: unknown) {
  const i = integer(index);
  check(i < list.length, "Reference outside the declared list.");
  return object(list[i]);
}
function vector(raw: unknown, length: number) {
  const values = array(raw);
  check(values.length === length && values.every(Number.isFinite), "Invalid transform.");
  return values as number[];
}

// Reject references and unsupported geometry before interpreting any scene.
// In particular, a GLB can still point to remote buffers or embedded images.
const unsupported = new Set([
  "uri", "images", "textures", "animations", "skin", "skins", "targets", "weights",
  "sparse", "extensions", "extensionsUsed", "extensionsRequired",
]);
function checkStatic(root: Dict) {
  const pending: object[] = [root];
  while (pending.length) {
    const entry = pending.pop()!;
    if (Array.isArray(entry)) {
      for (const child of entry) if (child && typeof child === "object") pending.push(child);
      continue;
    }
    for (const [key, child] of Object.entries(entry)) {
      check(!unsupported.has(key) && !/^(JOINTS|WEIGHTS)_/.test(key),
        "Use static geometry without URIs, images, extensions, compression, animation, skins, morphs or sparse data.");
      if (child && typeof child === "object") pending.push(child);
    }
  }
}

function unpack(data: ArrayBuffer) {
  check(data.byteLength <= maxEquipmentGlbBytes, "File exceeds 10 MiB.");
  const view = new DataView(data);
  const u32 = (i: number) => view.getUint32(i, true);
  check(data.byteLength >= 28 && u32(0) === 0x46546c67 && u32(4) === 2 && u32(8) === data.byteLength,
    "Expected a complete GLB 2.0 file.");
  const n = u32(12), bin = 20 + n;
  check(n % 4 === 0 && bin + 8 <= data.byteLength && u32(16) === 0x4e4f534a &&
    u32(bin + 4) === 0x004e4942 && u32(bin) % 4 === 0 && bin + 8 + u32(bin) === data.byteLength,
    "Expected one JSON chunk followed by one binary chunk.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(data, 20, n)));
  } catch {
    throw Error("GLB: Invalid JSON chunk.");
  }
  const doc = object(parsed), asset = object(doc.asset);
  check(asset.version === "2.0" && (asset.minVersion === undefined || asset.minVersion === "2.0"), "Expected glTF 2.0.");
  checkStatic(doc);
  const buffers = array(doc.buffers);
  check(buffers.length === 1, "Use a single embedded buffer.");
  const size = integer(object(buffers[0]).byteLength, 1);
  check(size <= u32(bin) && u32(bin) - size <= 3, "Invalid binary buffer length.");
  for (let i = size; i < u32(bin); i++) check(view.getUint8(bin + 8 + i) === 0, "Invalid buffer padding.");
  return { doc, bytes: new DataView(data, bin + 8, size) };
}

function accessor(doc: Dict, bytes: DataView, index: unknown, indices: boolean) {
  const a = item(array(doc.accessors), index);
  const v = item(array(doc.bufferViews), a.bufferView);
  const count = integer(a.count, 1), type = a.componentType;
  check(v.buffer === 0 && (v.target === undefined || v.target === (indices ? 34963 : 34962)),
    "Invalid buffer view.");
  check(a.normalized === undefined || a.normalized === false, "Normalized positions or indices are unsupported.");
  if (indices) {
    check(a.type === "SCALAR" && (type === 5121 || type === 5123 || type === 5125) && v.byteStride === undefined,
      "Expected unsigned 8, 16 or 32 bit triangle indices.");
  } else {
    check(a.type === "VEC3" && type === 5126, "Positions must be float32 VEC3.");
  }
  const width = indices ? (type === 5121 ? 1 : type === 5123 ? 2 : 4) : 12;
  const stride = v.byteStride === undefined ? width : integer(v.byteStride, width);
  const start = integer(v.byteOffset === undefined ? 0 : v.byteOffset), length = integer(v.byteLength, 1);
  const offset = integer(a.byteOffset === undefined ? 0 : a.byteOffset), align = indices ? width : 4;
  check(start + length <= bytes.byteLength && stride <= 252 && stride % align === 0 &&
    offset % align === 0 && start % align === 0 && offset + (count - 1) * stride + width <= length,
    "Misaligned or out-of-bounds accessor.");
  return { count, start: start + offset, stride };
}

function transform(node: Dict) {
  if (node.matrix !== undefined) {
    check(node.translation === undefined && node.rotation === undefined && node.scale === undefined,
      "A node cannot specify both a matrix and TRS.");
    const m = vector(node.matrix, 16);
    check(m[3] === 0 && m[7] === 0 && m[11] === 0 && m[15] === 1, "Expected an affine matrix.");
    return new Matrix4().fromArray(m);
  }
  const t = new Vector3(), q = new Quaternion(), s = new Vector3(1, 1, 1);
  if (node.translation !== undefined) t.fromArray(vector(node.translation, 3));
  if (node.scale !== undefined) s.fromArray(vector(node.scale, 3));
  if (node.rotation !== undefined) {
    q.fromArray(vector(node.rotation, 4));
    check(Math.abs(q.length() - 1) < 1e-4, "Expected a unit quaternion.");
    q.normalize();
  }
  return new Matrix4().compose(t, q, s);
}

/** Static default scene only. Bake indexed geometry and instances into millimetres, Z up. */
export function readEquipmentGlb(data: ArrayBuffer): number[] {
  const { doc, bytes } = unpack(data);
  const meshes = array(doc.meshes), nodes = array(doc.nodes), scenes = array(doc.scenes);
  const scene = item(scenes, doc.scene === undefined && scenes.length === 1 ? 0 : doc.scene);
  const points: number[] = [];
  const position = new Vector3();

  function draw(raw: unknown, world: Matrix4, flip: boolean) {
    const primitive = object(raw);
    check(primitive.mode === undefined || primitive.mode === 4, "Only TRIANGLES primitives are supported.");
    const pos = accessor(doc, bytes, object(primitive.attributes).POSITION, false);
    const idx = primitive.indices === undefined ? undefined : accessor(doc, bytes, primitive.indices, true);
    const count = idx?.count ?? pos.count;
    check(count % 3 === 0, "Incomplete triangle.");
    check(count <= (9 * maxTriangles - points.length) / 3, "Limit the scene to 5000 triangles including instances.");
    for (let i = 0; i < count; i++) {
      // Mirrored transforms reverse handedness. Swap the last two vertices of each face.
      let k = flip && i % 3 !== 0 ? i + (i % 3 === 1 ? 1 : -1) : i;
      if (idx) {
        const at = idx.start + k * idx.stride;
        k = idx.stride === 1 ? bytes.getUint8(at) : idx.stride === 2 ? bytes.getUint16(at, true) : bytes.getUint32(at, true);
        check(k < pos.count && k !== 2 ** (8 * idx.stride) - 1, "Invalid triangle index.");
      }
      const at = pos.start + k * pos.stride;
      position.set(bytes.getFloat32(at, true), bytes.getFloat32(at + 4, true), bytes.getFloat32(at + 8, true));
      position.applyMatrix4(world).multiplyScalar(1000);
      const { x, y, z } = position;
      check(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), "Non-finite vertex.");
      points.push(x || 0, -z || 0, y || 0);
    }
  }

  const seen = new Set<number>();
  const stack: { id: number; parent: Matrix4 }[] = [];
  function enqueue(list: unknown, parent: Matrix4) {
    const children = array(list);
    for (let i = children.length - 1; i >= 0; i--) {
      const id = integer(children[i]);
      check(id < nodes.length && !seen.has(id), "Invalid, cyclic or repeated scene node.");
      seen.add(id);
      stack.push({ id, parent });
    }
  }
  enqueue(scene.nodes, new Matrix4());
  while (stack.length) {
    const { id, parent } = stack.pop()!;
    const node = object(nodes[id]);
    const world = parent.clone().multiply(transform(node));
    const determinant = world.determinant();
    check(world.elements.every(Number.isFinite) && Number.isFinite(determinant) && determinant !== 0,
      "Invalid or singular node transform.");
    if (node.mesh !== undefined) {
      const primitives = array(item(meshes, node.mesh).primitives);
      check(primitives.length, "Empty mesh.");
      for (const primitive of primitives) draw(primitive, world, determinant < 0);
    }
    if (node.children !== undefined) enqueue(node.children, world);
  }
  check(points.length, "No triangles in the active scene.");
  return points;
}
