import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { OrthographicCamera, PerspectiveCamera } from "three";

type ViewerCamera = OrthographicCamera | PerspectiveCamera;

// Three r187 routes wheel, dolly drag and pinch through the same two hooks.
// They are absent from @types/three. Keep that dependency local to this adapter.
interface OrbitInput extends OrbitControls<ViewerCamera> {
  _updateZoomParameters(x: number, y: number): void;
  _pan(dx: number, dy: number): void;
}
const OrbitBase = OrbitControls as new (camera: ViewerCamera, element?: HTMLElement) => OrbitInput;

export class ViewportControls extends OrbitBase {
  split = false;

  override _updateZoomParameters(x: number, y: number) {
    if (this.split && this.domElement) {
      const { left, width } = this.domElement.getBoundingClientRect();
      // Map each pane onto the full input rectangle consumed by OrbitControls.
      x = left + 2 * (x - left) - (x >= left + width / 2 ? width : 0);
    }
    super._updateZoomParameters(x, y);
  }

  override _pan(dx: number, dy: number) {
    // Perspective panning uses height on both axes, orthographic uses width for X.
    super._pan(this.split && "isOrthographicCamera" in this.object ? 2 * dx : dx, dy);
  }
}
