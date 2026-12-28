import * as THREE from "three";

// Spiral sampling in view space. A neighbour blocks light only on the outward
// side of the tangent plane, with a smooth falloff over the last 20 cm.
// Limit the footprint on a close-up. A small angular bias rejects the facets
// of a smooth pipe and rounding errors in the depth buffer.
const occlusionShader = /* glsl */ `
uniform bool useStudioOcclusion;
uniform highp sampler2D studioDepth;
uniform mat4 studioInverseProjection;

float studioVisibility(vec3 point, vec3 normal) {
  vec2 size = vec2(textureSize(studioDepth, 0));
  float metresPerPixel = 2.0 * studioInverseProjection[1][1] / (size.y * gl_FragCoord.w);
  float radius = min(0.24 / metresPerPixel, 64.0);
  if (radius < 1.0) return 1.0;
  // A fixed per-pixel rotation softens sampling bands without temporal noise.
  float angle = 0.4 * fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))));
  vec2 dir = vec2(cos(angle), sin(angle));
  const mat2 turn = mat2(-0.737369, 0.675490, -0.675490, -0.737369);
  float blocked = 0.0;
  int samples = int(clamp(2.0 * radius, 8.0, 32.0));
  for (int i = 0; i < samples; ++i) {
    float t = (float(i) + 0.5) / float(samples);
    vec2 pixel = floor(gl_FragCoord.xy + dir * (1.0 + t * (radius - 1.0)));
    dir = turn * dir;
    if (any(lessThan(pixel, vec2(0.0))) || any(greaterThanEqual(pixel, size))) continue;
    float depth = texelFetch(studioDepth, ivec2(pixel), 0).r;
    if (depth >= 1.0) continue;
    vec3 screen = vec3((pixel + 0.5) / size, depth);
    vec4 neighbour = studioInverseProjection * vec4(screen * 2.0 - 1.0, 1.0);
    vec3 delta = neighbour.xyz / neighbour.w - point;
    float distanceM = max(length(delta), 0.0001);
    float cosine = dot(normal, delta) / distanceM;
    blocked += max(cosine - 0.09, 0.0) * (1.0 - smoothstep(0.04, 0.24, distanceM));
  }
  return 1.0 - min(0.84, blocked * (3.6 / float(samples)));
}
`;

// OrbitControls repeatedly converts the camera pose to/from spherical
// coordinates. Ignore double-precision roundoff, not a real change of pose.
function sameView(a: THREE.Matrix4, b: THREE.Matrix4): boolean {
  for (let i = 0; i < 16; i++) {
    const x = a.elements[i], y = b.elements[i];
    if (Math.abs(x - y) > 1e-12 * Math.max(1, Math.abs(x), Math.abs(y))) return false;
  }
  return true;
}

/** Screen-space ambient occlusion for opaque Studio batches only. */
export class StudioOcclusion {
  private readonly depthScene = new THREE.Scene();
  private readonly depthMaterial = new THREE.MeshDepthMaterial({ colorWrite: false });
  private readonly view = new THREE.Matrix4();
  private readonly uniforms = {
    useStudioOcclusion: { value: false },
    studioDepth: { value: null as THREE.DepthTexture | null },
    studioInverseProjection: { value: new THREE.Matrix4() },
  };
  private target?: THREE.WebGLRenderTarget;

  patch(shader: { fragmentShader: string; uniforms: Record<string, THREE.IUniform> }): void {
    Object.assign(shader.uniforms, this.uniforms);
    shader.fragmentShader = occlusionShader + shader.fragmentShader.replace(
      "#include <aomap_fragment>",
      `#include <aomap_fragment>
       if (useStudioOcclusion) {
         float visibility = studioVisibility(-vViewPosition, normal);
         reflectedLight.indirectDiffuse *= visibility;
         reflectedLight.indirectSpecular *= visibility;
       }`,
    );
  }

  invalidate(): void {
    // Geometry belongs to the viewer. Drop references before it replaces a batch.
    this.depthScene.clear();
  }

  private prepare(renderer: THREE.WebGLRenderer, camera: THREE.Camera, groups: THREE.Group[]): void {
    const { width, height } = renderer.domElement;
    camera.updateMatrixWorld();
    const inverse = this.uniforms.studioInverseProjection.value;
    if (this.depthScene.children.length && this.target?.width === width && this.target.height === height &&
        sameView(this.view, camera.matrixWorldInverse) && inverse.equals(camera.projectionMatrixInverse)) return;

    // MeshBatch already bakes transforms into world coordinates. Reuse its buffers
    // without drawing annotations, faded runs, insulation, creases or the ground.
    if (!this.depthScene.children.length) {
      for (const group of groups) if (group.visible) {
        for (const mesh of group.children) if (mesh instanceof THREE.Mesh && mesh.visible && mesh.castShadow)
          this.depthScene.add(new THREE.Mesh(mesh.geometry, this.depthMaterial));
      }
    }
    this.target ??= new THREE.WebGLRenderTarget(width, height, {
      depthTexture: new THREE.DepthTexture(width, height), format: THREE.RedFormat,
    });
    this.target.setSize(width, height);
    this.uniforms.studioDepth.value = this.target.depthTexture;
    inverse.copy(camera.projectionMatrixInverse);
    this.view.copy(camera.matrixWorldInverse);
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(this.target);
      renderer.render(this.depthScene, camera);
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, groups: THREE.Group[]): void {
    this.prepare(renderer, camera, groups);
    // Other cameras (the four linked projections) never sample this view's depth.
    this.uniforms.useStudioOcclusion.value = true;
    try {
      renderer.render(scene, camera);
    } finally {
      this.uniforms.useStudioOcclusion.value = false;
    }
  }

  dispose(): void {
    this.invalidate();
    this.target?.dispose();
    this.target = undefined;
    this.uniforms.studioDepth.value = null;
    this.depthMaterial.dispose();
  }
}
