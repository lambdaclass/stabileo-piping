import { cursorLeg } from "./pipe-sketch.ts";
import type { Vec3 } from "./types.ts";

// Only a horizontal reach can be lifted as a unit. The two terminal
// risers are rebuilt by the router, keeping the original nodes fixed.
export function levelGrip(points: Vec3[]) {
  let centre: Vec3 | undefined,
    longest = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    if (a[2] !== b[2]) continue;
    if (centre && centre[2] !== a[2]) return;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length > longest) {
      longest = length;
      centre = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, a[2]];
    }
  }
  return centre;
}

export function elevationGrip(
  dialog: HTMLDialogElement,
  project: (p: Vec3) => number[],
  step: () => number,
  apply: (height: number | undefined) => void,
  via: HTMLInputElement,
) {
  const grip = document.createElement("button");
  grip.type = "button";
  grip.className = "dp-lift";
  grip.hidden = true;
  grip.title = "Drag vertically to change the route elevation, or use the arrow keys";
  grip.setAttribute("aria-label", "Move route elevation");
  const guide = document.createElement("div");
  guide.className = "dp-rise";
  guide.hidden = true;
  dialog.append(guide, grip);
  let point: Vec3 | undefined;
  let drag:
    | { id: number; start: Vec3; x: number; y: number; initial: number | undefined; offset: number }
    | undefined;
  const place = (entry: Vec3) => {
    const [x, y] = project(entry);
    Object.assign(grip.style, { left: x + "px", top: y + "px" });
    grip.textContent = "↕  Z " + Number(entry[2].toFixed(4)) + " m";
    grip.hidden = false;
    if (drag) {
      const [u, v] = project(drag.start);
      guide.hidden = false;
      Object.assign(guide.style, {
        left: u + "px",
        top: v + "px",
        width: Math.hypot(x - u, y - v) + "px",
        transform: "rotate(" + Math.atan2(y - v, x - u) + "rad)",
      });
    }
  };
  function change(offset: number) {
    if (!drag || drag.offset === offset) return;
    drag.offset = offset;
    const [x, y, z] = drag.start;
    const height = Number((z + offset).toFixed(9));
    apply(offset === 0 ? drag.initial : height);
    place([x, y, height]);
  }
  function finish(cancel: boolean) {
    if (!drag) return;
    // A short riser may fail the bend-trim check. Restore the last
    // valid route on release instead of stranding a hidden handle.
    if (cancel || !point) change(0);
    const id = drag.id;
    drag = undefined;
    guide.hidden = true;
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
    if (point) place(point);
    else grip.hidden = true;
  }
  grip.onpointerdown = (e) => {
    if (e.button !== 0 || drag || !point) return;
    grip.setPointerCapture(e.pointerId);
    drag = {
      id: e.pointerId,
      start: point,
      x: e.clientX,
      y: e.clientY,
      initial: via.disabled ? undefined : via.valueAsNumber,
      offset: 0,
    };
  };
  grip.onpointermove = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const [x, y] = project(drag.start);
    const delta = cursorLeg(drag.start, "Z", 0, step(), project, x + e.clientX - drag.x, y + e.clientY - drag.y);
    change(delta?.distance ?? 0);
  };
  grip.onpointerup = (e) => {
    if (drag?.id === e.pointerId) finish(false);
  };
  grip.onpointercancel = grip.onlostpointercapture = () => finish(true);
  grip.onkeydown = (e) => {
    if (!point || drag || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const start = point;
    const initial = via.disabled ? undefined : via.valueAsNumber;
    const sign = e.key === "ArrowUp" ? 1 : -1;
    const pitch = step();
    // Skip elevations that cannot accommodate the elbow tangencies.
    for (let i = 1; i <= 32; i++) {
      apply(Number((start[2] + sign * i * pitch).toFixed(9)));
      if (point) return;
    }
    apply(initial);
  };
  dialog.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && drag) {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      }
    },
    true,
  );
  return (points?: Vec3[]) => {
    point = points && levelGrip(points);
    if (!drag) {
      if (point) place(point);
      else grip.hidden = true;
    }
  };
}
