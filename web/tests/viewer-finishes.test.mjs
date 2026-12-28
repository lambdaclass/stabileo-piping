import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { MeshBatch } from "../src/viewer-parts.ts";
import {
  NEUTRAL_SURFACE, isNeutralSurface, patchSurfaceShader, pipeTintOf, steelClassOf, surfaceOf,
} from "../src/viewer-finishes.ts";

test("every catalogue grade and its printed name resolve to one steel family", async () => {
  const catalog = await readFile(new URL("../../crates/piping-ir/src/catalog.rs", import.meta.url), "utf8");
  const grades = catalog.match(/pub enum MaterialGrade \{([^}]*)\}/)[1].match(/\w+/g).filter(g => g !== "Custom");
  assert.ok(grades.length >= 17);
  const expected = g => /^A312/.test(g) ? "stainless" : /^A335/.test(g) ? "alloy" : "carbon";
  for (const grade of grades) {
    const key = grade[0].toLowerCase() + grade.slice(1);
    assert.equal(steelClassOf({ name: "", grade: key }), expected(grade), key);
  }
  const names = [...catalog.matchAll(/name: "((?:ASTM|API) [^"]+)"/g)].map(m => m[1]);
  assert.ok(names.length >= 17);
  for (const name of names) {
    const family = /A312/.test(name) ? "stainless" : /A335/.test(name) ? "alloy" : "carbon";
    assert.equal(steelClassOf({ name, grade: "custom" }), family, name);
  }
});

test("a material the model does not identify keeps the neutral finish and the palette colour", () => {
  for (const material of [undefined, {}, { name: "Reference steel", grade: "custom" }, { name: "Custom Alloy", grade: "custom" }, { name: "Line 304 header", grade: "" }]) {
    const steel = steelClassOf(material);
    assert.equal(steel, "unknown");
    assert.deepEqual(surfaceOf("metal", "pipe", steel), NEUTRAL_SURFACE);
    assert.equal(pipeTintOf(steel), undefined);
  }
  for (const name of ["Line 316", "Header P11", "Bypass 304", "Process 321"]) {
    assert.equal(steelClassOf({ name }), "unknown");
  }
});

test("a named coating wins over the base grade, and free text finds stainless and chrome-moly", () => {
  assert.equal(steelClassOf({ name: "A53 Gr. B galvanized", grade: "a53GrB" }), "galvanized");
  assert.equal(steelClassOf({ name: "Acero galvanizado", grade: "custom" }), "galvanized");
  assert.equal(steelClassOf({ name: "Stainless 316L", grade: "custom" }), "stainless");
  assert.equal(steelClassOf({ name: "SS316", grade: "custom" }), "stainless");
  assert.equal(steelClassOf({ name: "1.25Cr-0.5Mo P11", grade: "custom" }), "alloy");
  assert.equal(steelClassOf({ name: "Carbon steel", grade: "custom" }), "carbon");
});

test("steel families and drawing roles get distinct, bounded surfaces", () => {
  const families = ["stainless", "carbon", "alloy", "galvanized"];
  const pipes = families.map(f => surfaceOf("metal", "pipe", f));
  assert.equal(new Set(pipes.map(String)).size, families.length);
  // Stainless is the smoothest and most reflective bare wall; galvanized the dullest.
  assert.ok(pipes[0][0] < Math.min(...pipes.slice(1).map(p => p[0])));
  assert.ok(pipes[3][0] > Math.max(...pipes.slice(0, 3).map(p => p[0])));
  assert.ok(pipes[0][1] > pipes[1][1]);
  // Only the bare wall follows the recorded material: a flange or casing never does.
  assert.deepEqual(surfaceOf("metal", "flange", "stainless"), surfaceOf("metal", "flange", "carbon"));
  assert.deepEqual(surfaceOf("paint", "pumpCasing", "stainless"), surfaceOf("paint", "pumpCasing"));
  assert.ok(surfaceOf("metal", "weld")[0] > surfaceOf("metal", "flange")[0]);
  assert.ok(surfaceOf("paint", "handwheel")[0] < surfaceOf("paint", "baseplate")[0]);
  assert.equal(surfaceOf("metal", "gasket")[1], 0);
  assert.ok(isNeutralSurface(surfaceOf("paint", "flowArrow")) && isNeutralSurface(surfaceOf("metal", undefined)));
  // With the studio base values (roughness ≤ 0.44, metalness ≤ 0.62) nothing leaves the PBR range.
  for (const batch of ["metal", "paint", "support"]) for (const role of ["pipe", "weld", "flange", "bolt", "gasket", "spring", "vessel", "supportPlate", "valveBody", "motor", "handwheel", "actuator", "baseplate", "post"]) {
    for (const steel of [...families, "unknown"]) {
      const [rough, metal] = surfaceOf(batch, role, steel);
      assert.ok(rough > 0 && rough * 0.44 <= 1 && metal >= 0 && metal <= 2.5, `${batch}/${role}/${steel}`);
    }
  }
  assert.notEqual(pipeTintOf("stainless"), pipeTintOf("galvanized"));
  assert.equal(pipeTintOf("carbon"), undefined);
});

test("a batch stores finishes per vertex in one mesh and allocates nothing for neutral parts", () => {
  const colour = { kind: "fixed", hex: 0x808080 };
  const plain = new MeshBatch(new THREE.MeshStandardMaterial());
  plain.add(new THREE.BoxGeometry(1, 1, 1), null, colour, "edge:1");
  plain.add(new THREE.BoxGeometry(1, 1, 1), null, colour, "edge:2", NEUTRAL_SURFACE);
  assert.equal(plain.build(false).geometry.getAttribute("surface"), undefined);

  const batch = new MeshBatch(new THREE.MeshStandardMaterial());
  const box = () => new THREE.BoxGeometry(1, 1, 1);
  const count = box().getAttribute("position").count;
  batch.add(box(), null, colour, "edge:1");
  batch.add(box(), null, colour, "edge:2", surfaceOf("metal", "pipe", "stainless"));
  batch.add(box(), null, colour, "edge:3");
  const mesh = batch.build(false);
  const surface = mesh.geometry.getAttribute("surface");
  assert.equal(surface.itemSize, 2);
  assert.equal(surface.count, count * 3);
  const at = i => [surface.getX(i), surface.getY(i)].map(v => +v.toFixed(4));
  assert.deepEqual(at(0), [0, 0]);
  assert.deepEqual(at(count), [-0.28, 0.45]);
  assert.deepEqual(at(count * 2 - 1), [-0.28, 0.45]);
  assert.deepEqual(at(count * 2), [0, 0]);
  // Selection previews and recolouring still address the part by key.
  assert.equal(batch.partGeometry("edge:2").getAttribute("position").count, count);
});

test("the surface patch fits the installed standard shader and handles missing anchors", () => {
  const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
  assert.equal(patchSurfaceShader(shader), true);
  assert.match(shader.vertexShader, /attribute vec2 surface;[\s\S]*vSurface = surface;/);
  assert.match(shader.fragmentShader, /float metalnessFactor = metalness;|#include <metalnessmap_fragment>/);
  assert.match(shader.fragmentShader, /roughnessFactor \* \(1\.0 \+ surfaceMix \* vSurface\.x\)/);
  assert.ok(shader.fragmentShader.indexOf("surfaceMix * vSurface.y") > shader.fragmentShader.indexOf("#include <metalnessmap_fragment>"));
  assert.equal(patchSurfaceShader({ vertexShader: "void main(){}", fragmentShader: "void main(){}" }), false);
});
