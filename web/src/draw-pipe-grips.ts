import { axisIndex, cursorLeg, segmentAxis, type LegAxis } from "./pipe-sketch.ts";
import { offsetAxes, offsetRun, type RunSelection } from "./draw-pipe-offset.ts";
import type { Vec3 } from "./types.ts";

const metres = (x: number) => Number(x.toFixed(4)) + " m";
const midpoint = ({ points, run }: RunSelection) =>
  points[run].map((v, j) => (v + points[run + 1][j]) / 2) as Vec3;

export function runGrips(
  dialog: HTMLDialogElement,
  project: (point: Vec3) => number[],
  step: () => number,
  plan: () => boolean,
  preview: (points: Vec3[]) => boolean,
  refit: () => void,
) {
  const layer = document.createElement("div");
  layer.className = "dp-grips";
  layer.hidden = true;
  dialog.append(layer);
  const tools = dialog.querySelector<HTMLElement>(".dp-offset")!;
  tools.innerHTML = `<div class="dp-row"><strong>Move runs</strong>
      <button class="btn btn-xs dp-restore">Undo move</button><button class="btn btn-xs dp-repeat">Redo</button></div>
    <div class="dp-row"><label>Selected run<select name="run"></select></label></div>
    <div class="dp-row"><strong>Move along</strong><div class="dp-axes" aria-label="Move along" role="group">
      ${["X", "Y", "Z"].map((axis) => '<button data-move="' + axis + '">' + axis + "</button>").join("")}</div></div>
    <div class="dp-row dp-entry"><label><span></span><input lang="en" type="number" step="any" name="runLocation" required></label>
      <button class="btn btn-sm dp-set">Set position</button></div>
    <small class="dp-hint"></small>
    <button class="btn btn-xs dp-discard">Discard moves &amp; return</button>`;
  const find = <T extends HTMLElement = HTMLElement>(s: string) => tools.querySelector<T>(s)!;
  const select = find<HTMLSelectElement>("select");
  const location = find<HTMLInputElement>("input");
  const undo = find<HTMLButtonElement>(".dp-restore");
  const redo = find<HTMLButtonElement>(".dp-repeat");
  const hint = find("small");
  const axes = tools.querySelectorAll<HTMLButtonElement>("[data-move]");
  let current: RunSelection | undefined;
  type Move = { before: RunSelection; after: RunSelection };
  const past: Move[] = [],
    future: Move[] = [];
  let drag:
    { id: number; start: RunSelection; x: number; y: number; delta: number; valid: boolean } | undefined;

  function pin(item: HTMLElement, x: number, y: number) {
    item.style.left = x + "px";
    item.style.top = y + "px";
    layer.append(item);
  }
  function line(a: Vec3, b: Vec3, style: string) {
    const [x, y] = project(a),
      [u, v] = project(b);
    const item = document.createElement("i");
    item.className = style;
    item.style.width = Math.hypot(u - x, v - y) + "px";
    item.style.transform = "rotate(" + Math.atan2(v - y, u - x) + "rad)";
    pin(item, x, y);
  }
  function choose(points: Vec3[], run: number, axis?: LegAxis) {
    const available = offsetAxes(points, run);
    current = { points, run, axis: axis && available.includes(axis) ? axis : available[0] };
    paint();
  }
  function paint() {
    layer.replaceChildren();
    if (!current) return;
    const { points, run, axis } = current;
    const j = axisIndex(axis);
    const centre = midpoint(current);
    const [cx, cy] = project(centre);
    const previous = past.at(-1);
    const from =
      drag?.start ??
      (previous?.after.points === points && previous.after.run === run ? previous.before : undefined);
    if (from) {
      const a = from.points[from.run],
        b = from.points[from.run + 1];
      line(a, b, "dp-original");
      line(a, points[run], "dp-guide");
      line(b, points[run + 1], "dp-guide");
    }
    line(points[run], points[run + 1], "dp-active-run");
    for (const [point, label] of [
      [points[0], "Start"],
      [points.at(-1)!, "End"],
    ] as const) {
      const [x, y] = project(point);
      const mark = document.createElement("span");
      mark.className = "dp-fixed";
      mark.textContent = label;
      pin(mark, x, y);
    }
    select.disabled = !!drag;
    if (drag?.valid !== false) {
      select.replaceChildren();
      points.slice(1).forEach((p, i) => {
        const a = points[i];
        const along = segmentAxis(a, p);
        select.add(
          new Option(
            "Run " +
              (i + 1) +
              "  ·  " +
              along +
              "  ·  " +
              metres(Math.abs(p[axisIndex(along)] - a[axisIndex(along)])),
            String(i),
          ),
        );
      });
      select.value = String(run);
      for (const button of axes) {
        const key = button.dataset.move as LegAxis;
        button.disabled = !offsetAxes(points, run).includes(key);
        button.setAttribute("aria-pressed", String(axis === key));
      }
    }
    find(".dp-entry span").textContent = axis + " coordinate · m";
    location.value = String(points[run][j]);
    undo.disabled = !past.length || !!drag;
    redo.disabled = !future.length || !!drag;
    hint.textContent =
      plan() && axis === "Z"
        ? "Use Isometric to drag vertically, or set the Z coordinate."
        : "Drag a numbered grip along the selected axis. Both endpoints stay fixed. Added bends need room for trims.";
    const occupied = [[cx, cy]];
    function grip(i: number) {
      const [x, y] = project(midpoint({ points, run: i, axis }));
      const selected = i === run;
      if (!selected && (drag || occupied.some(([u, v]) => Math.hypot(u - x, v - y) < 28))) return;
      occupied.push([x, y]);
      const button = document.createElement("button");
      button.className = "dp-run";
      button.dataset.run = String(i + 1);
      button.textContent = String(i + 1);
      button.setAttribute("aria-label", "Move run " + (i + 1));
      button.setAttribute("aria-pressed", String(selected));
      button.onpointerdown = (e) => {
        if (e.button !== 0 || drag) return;
        layer.setPointerCapture(e.pointerId);
        choose(points, i, axis);
        drag = { id: e.pointerId, start: current!, x: e.clientX, y: e.clientY, delta: 0, valid: true };
      };
      button.onclick = (e) => {
        if (!e.detail && !drag) {
          choose(points, i, axis);
          layer.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
        }
      };
      pin(button, x, y);
    }
    points.slice(1).forEach((_, i) => grip(i));
    const tag = document.createElement("span");
    tag.className = "dp-move-label";
    tag.textContent =
      axis +
      " " +
      metres(centre[j]) +
      (drag?.delta ? "   ·   " + (drag.delta > 0 ? "+" : "") + metres(drag.delta) : "");
    pin(tag, cx, cy);
  }

  function commit(previous: RunSelection) {
    past.push({ before: previous, after: current! });
    future.length = 0;
    paint();
  }
  function finish(cancel: boolean) {
    if (!drag) return;
    const { id, start, delta, valid } = drag;
    drag = undefined;
    if (layer.hasPointerCapture(id)) layer.releasePointerCapture(id);
    if (delta && valid && !cancel) return commit(start);
    current = start;
    if (delta) preview(start.points);
    paint();
    if (!cancel && !valid) hint.textContent = "Move reverted. Check connection directions and elbow room.";
  }
  layer.onpointermove = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const { start } = drag;
    if (plan() && start.axis === "Z") return;
    const centre = midpoint(start),
      [x, y] = project(centre);
    const offset = cursorLeg(
      centre,
      start.axis,
      0,
      step(),
      project,
      x + e.clientX - drag.x,
      y + e.clientY - drag.y,
    );
    const delta = offset?.distance ?? 0;
    if (drag.delta === delta) return;
    drag.delta = delta;
    current = offsetRun(start, delta);
    drag.valid = preview(current.points);
    paint();
  };
  layer.onpointerup = (e) => {
    if (drag?.id === e.pointerId) finish(false);
  };
  layer.onpointercancel = layer.onlostpointercapture = () => finish(true);
  dialog.addEventListener(
    "keydown",
    (e) => {
      if (!drag) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") finish(true);
    },
    true,
  );
  select.onchange = () => {
    if (current && !drag) choose(current.points, Number(select.value), current.axis);
  };
  axes.forEach(
    (btn) =>
      (btn.onclick = () => {
        if (current && !drag) choose(current.points, current.run, btn.dataset.move as LegAxis);
      }),
  );
  const set = find(".dp-set");
  set.onclick = () => {
    if (!current || drag || !location.reportValidity()) return;
    const delta = location.valueAsNumber - current.points[current.run][axisIndex(current.axis)];
    if (!delta) return;
    const next = offsetRun(current, delta);
    if (!preview(next.points)) {
      const reason = dialog.querySelector(".dp-check")!.textContent;
      preview(current.points);
      location.value = String(current.points[current.run][axisIndex(current.axis)]);
      hint.textContent = "Move reverted. " + reason;
      return;
    }
    const previous = current;
    current = next;
    commit(previous);
  };
  location.onkeydown = (e) => {
    if (e.key === "Enter") set.click();
  };
  function restore(source: Move[], target: Move[], side: keyof Move) {
    if (!current || drag || !source.length) return;
    const move = source.pop()!;
    target.push(move);
    current = move[side];
    preview(current.points);
    paint();
  }
  undo.onclick = () => restore(past, future, "before");
  redo.onclick = () => restore(future, past, "after");
  find(".dp-discard").onclick = () => {
    if (drag) return;
    current = undefined;
    past.length = future.length = 0;
    layer.replaceChildren();
    tools.hidden = layer.hidden = true;
    dialog.classList.remove("dp-moving");
    refit();
  };
  return {
    open(points: Vec3[]) {
      dialog.classList.add("dp-moving");
      tools.hidden = layer.hidden = false;
      const run = points.slice(1).findIndex((p, i) => p[2] === points[i][2]);
      choose(points, Math.max(0, run));
      refit();
    },
    paint,
    get points() {
      return current?.points;
    },
  };
}
