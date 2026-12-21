import { nearestTap, snapTap, tapProjection, type Project } from "./tap-projection.ts";
import type { tapEditor } from "./pipe-taps-view.ts";
import type { TapSite } from "./pipe-taps.ts";

type View = NonNullable<ReturnType<typeof tapProjection>>;
function rail(el: HTMLElement, v: View) {
  Object.assign(el.style, {
    left: v.x + "px",
    top: v.y + "px",
    width: v.length + "px",
    transform: "rotate(" + Math.atan2(v.dy, v.dx) + "rad)",
  });
}
function pin(el: HTMLElement, p: number[]) {
  el.style.left = p[0] + "px";
  el.style.top = p[1] + "px";
}
const metres = (at: number) => Number(at.toFixed(3)) + " m";

export function tapHandles(
  dialog: HTMLDialogElement,
  editor: ReturnType<typeof tapEditor>,
  project: Project,
  step: () => number,
  update: () => void,
  pick: (site: TapSite, at: number) => void,
) {
  const ghost = document.createElement("div");
  ghost.className = "dp-target";
  ghost.hidden = true;
  const highlight = document.createElement("div");
  highlight.className = "dp-span";
  highlight.hidden = true;
  dialog.append(ghost, highlight);
  let views: View[] = [];
  const leave = () => {
    ghost.hidden = highlight.hidden = true;
  };
  const hover = (e: MouseEvent, commit = false) => {
    leave();
    const hit = nearestTap(views, e.clientX, e.clientY);
    if (!hit) return;
    if (hit === "ambiguous") {
      pin(ghost, [e.clientX, e.clientY]);
      ghost.textContent = "Overlapping runs · choose an E label";
      ghost.hidden = false;
      return;
    }
    const { site } = hit,
      at = snapTap(site, hit.at, step());
    if (commit) return pick(site, at);
    rail(highlight, tapProjection(site, project)!);
    pin(ghost, project(site.position(at)));
    ghost.textContent = "E" + site.edge + " · " + metres(at) + " from N" + site.from;
    ghost.hidden = highlight.hidden = false;
  };
  let drag: { view: View; initial: number; pointer: number; x: number; y: number; index: number } | undefined;
  const grips = editor.slots.map(({ site, value, set }, index) => {
    const handle = document.createElement("button");
    const track = document.createElement("div");
    const letter = index ? "B" : "A";
    handle.type = "button";
    handle.className = "dp-station";
    handle.dataset.slot = letter;
    track.className = "dp-span";
    handle.hidden = track.hidden = true;
    dialog.append(track, handle);
    function move(at: number) {
      if (value.valueAsNumber === at) return;
      set(at);
      update();
    }
    function finish(cancel: boolean) {
      if (!drag || drag.index !== index) return;
      const { pointer, initial } = drag;
      drag = undefined;
      delete handle.dataset.drag;
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      if (cancel) move(initial);
    }
    handle.onpointerdown = (e) => {
      const s = site(),
        v = s && tapProjection(s, project);
      if (e.button !== 0 || drag || !v) return;
      handle.setPointerCapture(e.pointerId);
      handle.dataset.drag = "true";
      drag = { view: v, initial: value.valueAsNumber, pointer: e.pointerId, index, x: e.clientX, y: e.clientY };
    };
    handle.onpointermove = (e) => {
      if (!drag || drag.index !== index || drag.pointer !== e.pointerId) return;
      const { view, initial, x, y } = drag;
      const [ox, oy] = project(view.site.position(initial));
      const target = view.station(ox + e.clientX - x, oy + e.clientY - y);
      const pitch = step();
      const delta = Math.round((target - initial) / pitch);
      move(snapTap(view.site, initial + delta * pitch, 0.001));
    };
    handle.onpointerup = (e) => {
      if (e.pointerId === drag?.pointer) finish(false);
    };
    handle.onpointercancel = handle.onlostpointercapture = () => finish(true);
    handle.onkeydown = (e) => {
      const s = site();
      if (!s || drag) return;
      const dir = ["ArrowLeft", "ArrowDown"].includes(e.key)
        ? -1
        : ["ArrowRight", "ArrowUp"].includes(e.key)
          ? 1
          : 0;
      if (!dir) return;
      e.preventDefault();
      move(snapTap(s, value.valueAsNumber + dir * step(), 0.001));
    };
    return {
      finish,
      paint() {
        const s = site(),
          at = value.valueAsNumber;
        const v = s && tapProjection(s, project);
        if (!s || !v || !Number.isFinite(at) || at < s.min || at > s.max) {
          handle.hidden = track.hidden = true;
          return;
        }
        handle.hidden = track.hidden = false;
        rail(track, v);
        pin(handle, project(s.position(at)));
        handle.title = "Drag along E" + s.edge + " or use the arrow keys";
        handle.setAttribute("aria-label", "Move tie-in " + letter + " on E" + s.edge);
        handle.textContent = letter;
        handle.dataset.label = "E" + s.edge + " · " + metres(at);
      },
    };
  });
  dialog.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && drag) {
        e.preventDefault();
        e.stopPropagation();
        grips[drag.index].finish(true);
      }
    },
    true,
  );
  function paint(picking: boolean) {
    leave();
    views = [];
    for (const grip of grips) grip.paint();
    if (!picking) return;
    const used = editor.slots.map((s) => s.site()?.edge);
    for (const s of editor.sites.values()) {
      if (used.includes(s.edge)) continue;
      const v = tapProjection(s, project);
      if (v) views.push(v);
    }
  }
  return { paint, hover, leave };
}
