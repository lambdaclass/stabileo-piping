import * as THREE from 'three';

export type JointDrawing = {
  kind: 'singleBellows' | 'tiedUniversal';
  lengthMm: number;
  pipeOdMm: number;
  bellowsOdMm: number;
};

/** Derived proportions, all in mm. Depends only on kind, length and the two diameters. */
type Layout = {
  half: number;
  pipeR: number;
  boreR: number;
  bellowsR: number;
  flangeR: number;
  faceR: number;
  flangeT: number;
  faceT: number;
  neck: number;
  bellowsLen: number;
  convolutions: number;
  collarW: number;
  collarR: number;
  rodR: number;
  nutR: number;
  rodOffset: number;
  lugW: number;
  maxRadial: number;
};

const RADIAL_SEGMENTS = 48;

function layoutOf(spec: JointDrawing): Layout {
  const tied = spec.kind === 'tiedUniversal';
  const L = spec.lengthMm;
  const d = spec.pipeOdMm;
  const pipeR = d / 2;
  const bellowsR = spec.bellowsOdMm / 2;
  const flangeR = Math.max(1.1 * bellowsR, 1.3 * pipeR);
  const flangeT = Math.min(0.12 * d, 0.05 * L);
  const neck = tied ? Math.min(0.45 * d, 0.13 * L) : Math.min(0.3 * d, 0.1 * L);
  const inner = L - 2 * flangeT - 2 * neck;
  const bellowsLen = tied ? Math.min(0.3 * inner, d) : Math.min(inner, 2 * d);
  const height = bellowsR - pipeR;
  const pitch = Math.max(1.2 * height, 0.1 * d);
  const convolutions = Math.min(24, Math.max(3, Math.round(bellowsLen / pitch)));
  const rodR = 0.035 * d;
  const nutR = 0.07 * d;
  const rodOffset = flangeR + 1.15 * nutR;
  const lugW = 3 * nutR;
  return {
    half: L / 2,
    pipeR,
    boreR: 0.88 * pipeR,
    bellowsR,
    flangeR,
    faceR: pipeR + 0.55 * (flangeR - pipeR),
    flangeT,
    faceT: 0.18 * flangeT,
    neck,
    bellowsLen,
    convolutions,
    collarW: Math.min(0.06 * d, 0.08 * bellowsLen),
    collarR: pipeR + Math.min(0.35 * height, 0.06 * pipeR),
    rodR,
    nutR,
    rodOffset,
    lugW,
    maxRadial: tied ? rodOffset + lugW / 2 : flangeR,
  };
}

/**
 * Largest distance from the X axis reached by any part, in mm. Use it to frame the
 * camera and to place annotations clear of the model.
 */
export function jointMaxRadialMm(spec: JointDrawing): number {
  return layoutOf(spec).maxRadial;
}

/**
 * Surface of revolution about the X axis. `profile` is a polyline of [x, r] pairs whose
 * outward side is on the left when walking it (+x along an outer wall). With
 * `smooth` the normals are averaged along the profile; without it every edge keeps
 * its own normal, so corners stay sharp while the circumference stays smooth.
 */
function revolve(profile: Array<[number, number]>, smooth: boolean): THREE.BufferGeometry {
  const edges = profile.length - 1;
  const edgeNormals: Array<[number, number]> = [];
  for (let i = 0; i < edges; i++) {
    const dx = profile[i + 1][0] - profile[i][0];
    const dr = profile[i + 1][1] - profile[i][1];
    const len = Math.hypot(dx, dr) || 1;
    edgeNormals.push([-dr / len, dx / len]);
  }
  // Rings of (x, r, nx, nr): one per profile point if smooth, two per edge if not.
  const rings: Array<[number, number, number, number]> = [];
  if (smooth) {
    for (let i = 0; i <= edges; i++) {
      const a = edgeNormals[Math.max(0, i - 1)];
      const b = edgeNormals[Math.min(edges - 1, i)];
      const nx = a[0] + b[0];
      const nr = a[1] + b[1];
      const len = Math.hypot(nx, nr) || 1;
      rings.push([profile[i][0], profile[i][1], nx / len, nr / len]);
    }
  } else {
    for (let i = 0; i < edges; i++) {
      rings.push([profile[i][0], profile[i][1], edgeNormals[i][0], edgeNormals[i][1]]);
      rings.push([profile[i + 1][0], profile[i + 1][1], edgeNormals[i][0], edgeNormals[i][1]]);
    }
  }
  const stride = RADIAL_SEGMENTS + 1;
  const positions = new Float32Array(rings.length * stride * 3);
  const normals = new Float32Array(rings.length * stride * 3);
  let o = 0;
  for (const [x, r, nx, nr] of rings) {
    for (let j = 0; j <= RADIAL_SEGMENTS; j++) {
      const t = (j / RADIAL_SEGMENTS) * Math.PI * 2;
      const c = Math.cos(t);
      const s = Math.sin(t);
      positions[o] = x;
      positions[o + 1] = r * c;
      positions[o + 2] = r * s;
      normals[o] = nx;
      normals[o + 1] = nr * c;
      normals[o + 2] = nr * s;
      o += 3;
    }
  }
  const index: number[] = [];
  const step = smooth ? 1 : 2;
  for (let e = 0; e < edges; e++) {
    const a = e * step * stride;
    const b = a + stride;
    for (let j = 0; j < RADIAL_SEGMENTS; j++) {
      index.push(a + j, a + j + 1, b + j, b + j, a + j + 1, b + j + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/** Closed hollow ring (tube with end faces) between x0 and x1. */
function ring(x0: number, x1: number, rInner: number, rOuter: number): THREE.BufferGeometry {
  return revolve(
    [
      [x0, rOuter],
      [x1, rOuter],
      [x1, rInner],
      [x0, rInner],
      [x0, rOuter],
    ],
    false,
  );
}

/** Corrugated shell: U-shaped convolutions between the pipe radius and the bellows radius. */
function bellows(x0: number, x1: number, lay: Layout): THREE.BufferGeometry {
  const perConvolution = 16;
  const steps = lay.convolutions * perConvolution;
  const profile: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const wave = 0.5 - 0.5 * Math.cos(t * lay.convolutions * Math.PI * 2);
    // Flatten crests and roots slightly so the convolutions read as U-shaped, not sinusoidal.
    const shaped = wave * wave * (3 - 2 * wave);
    profile.push([x0 + (x1 - x0) * t, lay.pipeR + (lay.bellowsR - lay.pipeR) * shaped]);
  }
  return revolve(profile, true);
}

/** Lug plate with a rounded tip, normal to X, reaching from the pipe wall past the rod. */
function lug(x0: number, thickness: number, side: 1 | -1, lay: Layout): THREE.BufferGeometry {
  const w = lay.lugW / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-w, 0.94 * lay.pipeR);
  shape.lineTo(w, 0.94 * lay.pipeR);
  shape.lineTo(w, lay.rodOffset);
  shape.absarc(0, lay.rodOffset, w, 0, Math.PI, false);
  shape.lineTo(-w, 0.94 * lay.pipeR);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 16,
  });
  geometry.rotateY(Math.PI / 2);
  if (side < 0) geometry.rotateX(Math.PI);
  geometry.translate(x0, 0, 0);
  return geometry;
}

function alongX(geometry: THREE.BufferGeometry, x: number, y: number): THREE.BufferGeometry {
  geometry.rotateZ(-Math.PI / 2);
  geometry.translate(x, y, 0);
  return geometry;
}

/**
 * Schematic expansion joint in millimetres, neutral position, centred on the origin with
 * its axis on X from -lengthMm/2 to +lengthMm/2. End A is at -X, end B at +X. Tie rods of
 * a tied universal joint lie in the XY plane at y = ±rod offset. Every call builds its own geometries and materials.
 */
export function jointModel(spec: JointDrawing): THREE.Group {
  const lay = layoutOf(spec);
  const tied = spec.kind === 'tiedUniversal';
  const group = new THREE.Group();
  group.name = `joint-${spec.kind}`;

  const metal = (color: number, extra: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, metalness: 0.35, roughness: 0.5, ...extra });
  const materials = {
    pipe: metal(0x60768c),
    flange: metal(0x34414f),
    face: metal(0xa9b6c3),
    bellows: metal(0xe0b04a, { roughness: 0.38, side: THREE.DoubleSide }),
    collar: metal(0x8a5a1c),
    rod: metal(0xe2622d),
    lug: metal(0x4a5f75),
    nut: metal(0x1f252c, { flatShading: true }),
  };
  for (const [role, material] of Object.entries(materials)) material.name = `joint-${role}`;

  const add = (name: string, geometry: THREE.BufferGeometry, material: THREE.Material) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    group.add(mesh);
  };

  const flangeInner = lay.half - lay.flangeT;
  const neckInner = flangeInner - lay.neck;

  for (const [end, s] of [['a', -1], ['b', 1]] as Array<['a' | 'b', 1 | -1]>) {
    const span = (from: number, to: number): [number, number] =>
      s > 0 ? [from, to] : [-to, -from];
    add(
      `flange-${end}`,
      ring(...span(flangeInner, lay.half - lay.faceT), lay.boreR, lay.flangeR),
      materials.flange,
    );
    add(
      `flange-face-${end}`,
      ring(...span(lay.half - lay.faceT, lay.half), lay.boreR, lay.faceR),
      materials.face,
    );
    add(`neck-${end}`, ring(...span(neckInner, flangeInner), lay.boreR, lay.pipeR), materials.pipe);
  }

  // Bellows spans [from, to] on the +X side for each entry; mirrored names carry the end.
  const bellowsSpans: Array<[string, number, number]> = tied
    ? [
        ['bellows-a', -neckInner, -neckInner + lay.bellowsLen],
        ['bellows-b', neckInner - lay.bellowsLen, neckInner],
      ]
    : [['bellows', -lay.bellowsLen / 2, lay.bellowsLen / 2]];

  if (!tied && lay.bellowsLen / 2 < neckInner) {
    // Long single joint: pipe stubs carry the bellows out to the necks.
    add('stub-a', ring(-neckInner, -lay.bellowsLen / 2, lay.boreR, lay.pipeR), materials.pipe);
    add('stub-b', ring(lay.bellowsLen / 2, neckInner, lay.boreR, lay.pipeR), materials.pipe);
  }

  for (const [name, x0, x1] of bellowsSpans) {
    add(name, bellows(x0, x1, lay), materials.bellows);
    add(`${name}-collar-a`, ring(x0, x0 + lay.collarW, lay.boreR, lay.collarR), materials.collar);
    add(`${name}-collar-b`, ring(x1 - lay.collarW, x1, lay.boreR, lay.collarR), materials.collar);
  }

  if (tied) {
    add(
      'center-pipe',
      ring(-neckInner + lay.bellowsLen, neckInner - lay.bellowsLen, lay.boreR, lay.pipeR),
      materials.pipe,
    );

    const nutH = 0.18 * lay.neck;
    const lugT = 0.22 * lay.neck;
    const outerNutX = flangeInner - 0.08 * lay.neck - nutH / 2;
    const lugOuterX = flangeInner - 0.26 * lay.neck;
    const innerNutX = lugOuterX - lugT - nutH / 2;
    const rodHalf = flangeInner - 0.02 * lay.neck;

    for (const [sideName, side] of [['pos-y', 1], ['neg-y', -1]] as Array<[string, 1 | -1]>) {
      const y = side * lay.rodOffset;
      add(
        `tie-rod-${sideName}`,
        alongX(new THREE.CylinderGeometry(lay.rodR, lay.rodR, 2 * rodHalf, 20), 0, y),
        materials.rod,
      );
      for (const [end, s] of [['a', -1], ['b', 1]] as Array<['a' | 'b', 1 | -1]>) {
        const lugX0 = s > 0 ? lugOuterX - lugT : -lugOuterX;
        add(`lug-${end}-${sideName}`, lug(lugX0, lugT, side, lay), materials.lug);
        for (const [where, x] of [['outer', outerNutX], ['inner', innerNutX]] as Array<[string, number]>) {
          add(
            `nut-${end}-${sideName}-${where}`,
            alongX(new THREE.CylinderGeometry(lay.nutR, lay.nutR, nutH, 6), s * x, y),
            materials.nut,
          );
        }
      }
    }
  }

  group.userData = {
    kind: spec.kind,
    lengthMm: spec.lengthMm,
    maxRadialMm: lay.maxRadial,
    axis: 'x',
    tieRodOffsetMm: tied ? lay.rodOffset : null,
    convolutions: lay.convolutions,
  };
  return group;
}
