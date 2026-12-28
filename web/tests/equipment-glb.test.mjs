import { test } from "node:test";
import assert from "node:assert/strict";
import { readEquipmentGlb } from "../src/equipment-glb.ts";

// Synthetic triangular face with a fourth float per position to exercise interleaved data.
function fixture(indexBytes = 0) {
  const bytes = Buffer.alloc(52 + 3 * indexBytes);
  [1, 0, 0, 42, 0, 1, 0, 42, 0, 0, 1, 42].forEach((v, i) => bytes.writeFloatLE(v, 4 + 4 * i));
  const primitive = { attributes: { POSITION: 0 } };
  const doc = {
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [primitive] }],
    buffers: [{ byteLength: bytes.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 52, byteStride: 16 }],
    accessors: [{ bufferView: 0, byteOffset: 4, type: "VEC3", count: 3, componentType: 5126 }],
  };
  if (indexBytes) {
    primitive.indices = 1;
    primitive.mode = 4;
    [2, 0, 1].forEach((v, i) => bytes.writeUIntLE(v, 52 + indexBytes * i, indexBytes));
    doc.bufferViews.push({ buffer: 0, byteOffset: 52, byteLength: 3 * indexBytes, target: 34963 });
    doc.accessors.push({ bufferView: 1, type: "SCALAR", count: 3, componentType: [0, 5121, 5123, 0, 5125][indexBytes] });
  }
  return { doc, bytes };
}

function glb({ doc, bytes }) {
  const text = Buffer.from(JSON.stringify(doc));
  const pad = n => Math.ceil(n / 4) * 4;
  const bin = 20 + pad(text.length);
  const out = Buffer.alloc(bin + 8 + pad(bytes.length));
  out.write("glTF");
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(pad(text.length), 12);
  out.write("JSON", 16);
  out.fill(32, 20, bin);
  text.copy(out, 20);
  out.writeUInt32LE(pad(bytes.length), bin);
  out.write("BIN", bin + 4);
  bytes.copy(out, bin + 8);
  return out.buffer;
}
const xyz = [1000, 0, 0, 0, 0, 1000, 0, -1000, 0];

test("GLB imports interleaved positions in mm, Y up to Z up, with optional unsigned indices", () => {
  assert.deepEqual(readEquipmentGlb(glb(fixture())), xyz);
  for (const width of [1, 2, 4]) {
    const mesh = fixture(width);
    assert.deepEqual(readEquipmentGlb(glb(mesh)), [...xyz.slice(6), ...xyz.slice(0, 6)]);
    mesh.bytes.writeUIntLE(3, 52, width);
    assert.throws(() => readEquipmentGlb(glb(mesh)), /triangle index/);
  }
});

test("active scene composes parent TRS with a child affine matrix and corrects mirrored winding", () => {
  const mesh = fixture();
  mesh.doc.scene = 1;
  mesh.doc.scenes.push({ nodes: [1] });
  mesh.doc.nodes.push(
    { children: [2], translation: [1, 2, 3], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [2, 1, 1] },
    { mesh: 0, matrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1] },
  );
  const out = readEquipmentGlb(glb(mesh));
  const expected = [1000, -3000, 2000, 1000, -4000, 4000, 0, -3000, 4000];
  assert.equal(out.length, expected.length);
  out.forEach((x, i) => assert.ok(Math.abs(x - expected[i]) < 1e-8));
});

test("one mesh can appear under distinct nodes, with reflected indexed faces and multiple primitives", () => {
  const mesh = fixture(2);
  mesh.doc.meshes[0].primitives.push({ attributes: { POSITION: 0 } });
  mesh.doc.nodes.push({ mesh: 0, scale: [-1, 1, 1] });
  mesh.doc.scenes[0].nodes.push(1);
  assert.deepEqual(readEquipmentGlb(glb(mesh)), [
    ...xyz.slice(6), ...xyz.slice(0, 6), ...xyz,
    0, -1000, 0, 0, 0, 1000, -1000, 0, 0,
    -1000, 0, 0, 0, -1000, 0, 0, 0, 1000,
  ]);
});

test("file and expanded triangle limits include all instances", () => {
  const mesh = fixture(1);
  mesh.doc.nodes = Array.from({ length: 5000 }, () => ({ mesh: 0 }));
  mesh.doc.scenes[0].nodes = mesh.doc.nodes.map((_, i) => i);
  assert.equal(readEquipmentGlb(glb(mesh)).length, 45000);
  mesh.doc.nodes.push({ mesh: 0 });
  mesh.doc.scenes[0].nodes.push(5000);
  assert.throws(() => readEquipmentGlb(glb(mesh)), /5000/);
  assert.throws(() => readEquipmentGlb(new ArrayBuffer(10 * 1024 * 1024 + 1)), /10 MiB/);
});

test("GLB rejects URIs and unsupported resources even outside the selected mesh", () => {
  for (const change of [
    d => d.buffers[0].uri = "https://invalid.example/parts.bin",
    d => d.buffers[0].uri = "data:application/octet-stream;base64,AAAA",
    d => d.images = [{ bufferView: 0, mimeType: "image/png" }],
    d => d.textures = [{ source: 0 }],
    d => d.animations = [{}],
    d => d.skins = [{}],
    d => d.nodes.push({ skin: 0 }),
    d => d.meshes[0].primitives[0].attributes.JOINTS_0 = 1,
    d => d.meshes[0].primitives[0].targets = [{}],
    d => d.accessors[0].sparse = {},
    d => d.meshes[0].primitives[0].extensions = { KHR_draco_mesh_compression: {} },
    d => d.bufferViews[0].extensions = { EXT_meshopt_compression: {} },
    d => d.extensionsRequired = ["EXT_meshopt_compression"],
  ]) {
    const { doc, bytes } = fixture();
    change(doc);
    assert.throws(() => readEquipmentGlb(glb({ doc, bytes })), /static geometry/, String(change));
  }
});

test("invalid graph, transforms, accessors and geometry fail before any partial result escapes", () => {
  for (const change of [
    d => d.asset.version = "1.0",
    d => d.scene = 3,
    d => d.scenes[0].nodes = [],
    d => d.nodes[0].children = [0],
    d => d.nodes[0].children = [2],
    d => d.nodes[0].mesh = 3,
    d => d.nodes[0].rotation = [0, 0, 0, 0],
    d => d.nodes[0].scale = [1, 0, 1],
    d => d.nodes[0].translation = [1, 2],
    d => d.nodes[0].matrix = Array(16).fill(1),
    d => Object.assign(d.nodes[0], { scale: [1, 1, 1], matrix: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1] }),
    d => d.meshes[0].primitives.push({ mode: 5, attributes: { POSITION: 0 } }),
    d => d.buffers[0].byteLength++,
    d => d.bufferViews[0].byteStride = 8,
    d => d.bufferViews[0].byteLength = 44,
    d => d.bufferViews[0].buffer = 1,
    d => d.accessors[0].byteOffset = 2,
    d => d.accessors[0].normalized = true,
    d => d.accessors[0].count = 1e20,
    d => d.accessors[0].componentType = 5123,
    d => d.accessors[1].count = 2,
    d => d.accessors[1].componentType = 5122,
    (_, bytes) => bytes.writeFloatLE(NaN, 4),
  ]) {
    const { doc, bytes } = fixture(4);
    change(doc, bytes);
    assert.throws(() => readEquipmentGlb(glb({ doc, bytes })), /GLB:/, String(change));
  }
});

test("malformed or truncated GLB containers fail deterministically", () => {
  const data = glb(fixture(1));
  for (const n of [0, 8, 24, data.byteLength - 1]) assert.throws(() => readEquipmentGlb(data.slice(0, n)), /GLB:/);
  const bin = 20 + new DataView(data).getUint32(12, true);
  for (const offset of [0, 4, 8, 12, 16, 20, bin, bin + 4, data.byteLength - 1]) {
    const bad = data.slice(0);
    new Uint8Array(bad)[offset] ^= 1;
    assert.throws(() => readEquipmentGlb(bad), /GLB:/);
  }
});
