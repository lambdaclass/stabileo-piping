import { validLength, cursorLeg, sketchPoint, sketchPoints, type SketchLeg, type LegAxis } from "./pipe-sketch.ts";
import type { Vec3 } from "./types.ts";

type Projection = (p: Vec3) => number[];

const round = (x: number) => Number(x.toFixed(4));
const label = (n: number) => (n > 0 ? "+" : "") + round(n);

export function sketchEditor(
  host: HTMLElement,
  dialog: HTMLDialogElement,
  origin: () => Vec3 | undefined,
  target: () => Vec3 | undefined,
  project: Projection,
  step: () => number,
  changed: () => void,
  newLine = false,
) {
  host.innerHTML = `<div class="dp-row dp-tools">
    <div role="group" aria-label="Next direction" class="dp-axes">${["X", "Y", "Z"].map((a) => '<button data-axis="' + a + '" type="button">' + a + "</button>").join("")}</div>
    <button class="btn btn-xs dp-back">Undo leg</button>
    <button class="btn btn-xs dp-forward">Redo</button></div>
    <div class="dp-row dp-entry">
     <label>Signed run · m<input name="distance" type="number" step="any" placeholder="+ / −"></label>
     <label>Grade · %<input name="grade" type="number" min="-20" max="20" step="any" value="0"></label>
     <button type="button" class="btn btn-sm btn-primary dp-add">Add leg</button>
    </div>
    <div class="dp-table"></div>
    <div class="dp-row dp-custom" hidden><label>Loss K per non-90° bend<input name="customK" type="number" step="any" min="0" placeholder="Enter fitting loss"></label></div>
    <small class="dp-instruction">Pick an axis, then click on the drawing or type a signed length and press Enter.</small>`;
  const overlay = document.createElement("div");
  overlay.className = "dp-dimensions";
  dialog.append(overlay);
  const find = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)!;
  const distance = find<HTMLInputElement>("[name=distance]"),
    grade = find<HTMLInputElement>("[name=grade]"),
    loss = find<HTMLInputElement>("[name=customK]");
  const list = find(".dp-table"),
    back = find<HTMLButtonElement>(".dp-back"),
    forward = find<HTMLButtonElement>(".dp-forward");
  let axis: LegAxis = "X";
  const legs: SketchLeg[] = [],
    redo: SketchLeg[] = [];
  const path = () => {
    const p = origin();
    return p ? sketchPoints(p, legs) : [];
  };
  const active = () => !host.hidden && !dialog.classList.contains("dp-moving");
  const color = { X: "#ffc279", Y: "#94e6bf", Z: "#91cafe" };
  function select(a: LegAxis) {
    axis = a;
    grade.disabled = a === "Z";
    distance.setCustomValidity("");
    for (const btn of host.querySelectorAll<HTMLButtonElement>("[data-axis]"))
      btn.setAttribute("aria-pressed", String(a === btn.dataset.axis));
    overlay.querySelector(".dp-ruler")?.remove();
  }
  function dimension(a: Vec3, b: Vec3, axis: LegAxis, text: string, ghost = false) {
    const [x, y] = project(a),
      [u, v] = project(b);
    const len = Math.hypot(u - x, v - y);
    if (len < 6) return;
    const item = document.createElement("div");
    if (ghost) {
      item.className = "dp-ruler";
      const line = document.createElement("i");
      Object.assign(line.style, {
        left: x + "px",
        top: y + "px",
        width: len + "px",
        transform: "rotate(" + Math.atan2(v - y, u - x) + "rad)",
      });
      item.append(line);
    }
    const tag = document.createElement("span");
    tag.textContent = text;
    const offset = ghost ? 0 : u >= x ? -20 : 20;
    Object.assign(tag.style, {
      left: (u + x) / 2 - (offset * (v - y)) / len + "px",
      top: (v + y) / 2 + (offset * (u - x)) / len + "px",
      color: color[axis],
    });
    if (ghost || len > 44) item.append(tag);
    overlay.append(item);
    if (!ghost && tag.isConnected) {
      const taken = Array.from(dialog.querySelectorAll<HTMLElement>(".dp-nodes button,.dp-dimensions span"))
        .filter((other) => other !== tag)
        .map((other) => other.getBoundingClientRect());
      for (const gap of [offset, -offset, 2 * offset, -2 * offset, 3 * offset, -3 * offset]) {
        tag.style.left = (u + x) / 2 - (gap * (v - y)) / len + "px";
        tag.style.top = (v + y) / 2 + (gap * (u - x)) / len + "px";
        const r = tag.getBoundingClientRect();
        if (
          !taken.some(
            (t) => t.left < r.right + 3 && r.left < t.right + 3 && t.top < r.bottom + 3 && r.top < t.bottom + 3,
          )
        )
          return;
      }
      tag.remove();
    }
  }
  function paint() {
    overlay.replaceChildren();
    if (!active()) return;
    const points = path();
    if (!points.length) return;
    legs.forEach((leg, i) =>
      dimension(
        points[i],
        points[i + 1],
        leg.axis,
        leg.axis + " " + label(leg.distance) + " m" + (leg.grade ? " · " + label(leg.grade) + "%" : ""),
      ),
    );
    const p = points.at(-1)!;
    if (legs.length && !target()) {
      const dot = document.createElement("b");
      const [x, y] = project(p);
      Object.assign(dot.style, { left: x + "px", top: y + "px" });
      overlay.append(dot);
    }
  }
  const chosenGrade = () => (axis === "Z" ? 0 : grade.valueAsNumber);
  function cursor(e: MouseEvent) {
    overlay.querySelector(".dp-ruler")?.remove();
    const p = path().at(-1);
    if (!p || target() || !Number.isFinite(chosenGrade()) || Math.abs(chosenGrade()) > 20) return;
    const leg = cursorLeg(p, axis, chosenGrade(), step(), project, e.clientX, e.clientY);
    if (leg) dimension(p, sketchPoint(p, leg), axis, axis + " " + label(leg.distance) + " m", true);
    return leg;
  }
  function add(leg?: SketchLeg) {
    if (!origin() || target() || !leg) return;
    if (!validLength(leg.distance) || legs.length >= 100) {
      distance.setCustomValidity(
        legs.length >= 100 ? "Up to 100 runs." : "Enter a nonzero length up to 1000000 m.",
      );
      distance.reportValidity();
      return;
    }
    if (!Number.isFinite(leg.grade) || Math.abs(leg.grade) > 20) {
      grade.required = true;
      grade.reportValidity();
      return;
    }
    legs.push(leg);
    redo.length = 0;
    distance.value = "";
    grade.value = "0";
    select(leg.axis === "X" ? "Y" : "X");
    changed();
    list.scrollTop = list.scrollHeight;
  }
  function refresh() {
    list.replaceChildren();
    grade.disabled = axis === "Z" || !!target() || !origin();
    back.disabled = !legs.length;
    forward.disabled = !redo.length;
    for (const el of host.querySelectorAll<HTMLButtonElement>(".dp-add,[data-axis]"))
      el.disabled = !origin() || !!target();
    distance.disabled = !origin() || !!target();
    const points = path();
    let custom = false;
    const all = target() ? [...points, target()!] : points;
    for (let i = 1; i < all.length - 1; i++) {
      const a = all[i - 1],
        p = all[i],
        b = all[i + 1];
      const u = a.map((x, j) => x - p[j]),
        v = b.map((x, j) => x - p[j]);
      if (Math.abs(u.reduce((s, x, j) => s + x * v[j], 0)) > 1e-7 * Math.hypot(...u) * Math.hypot(...v))
        custom = true;
    }
    find(".dp-custom").hidden = newLine || !custom;
    legs.forEach((leg, i) => {
      const line = document.createElement("div");
      const number = document.createElement("span");
      number.textContent = i + 1 + " · " + leg.axis;
      const edit = document.createElement("input");
      edit.type = "number";
      edit.step = "any";
      edit.value = String(leg.distance);
      edit.setAttribute("aria-label", "Run " + (i + 1) + " length in m");
      edit.onchange = () => {
        const v = edit.valueAsNumber;
        if (!validLength(v)) {
          edit.value = String(leg.distance);
          return;
        }
        leg.distance = v;
        redo.length = 0;
        changed();
      };
      const slope = document.createElement("span");
      slope.textContent = leg.grade ? label(leg.grade) + "%" : "—";
      const z = document.createElement("span");
      z.textContent = "Z " + round(points[i + 1][2]) + " m";
      line.append(number, edit, slope, z);
      list.append(line);
    });
    paint();
  }
  for (const button of host.querySelectorAll<HTMLButtonElement>("[data-axis]"))
    button.onclick = () => {
      select(button.dataset.axis as LegAxis);
      distance.focus();
    };
  back.onclick = () => {
    const leg = legs.pop();
    if (leg) {
      redo.push(leg);
      select(leg.axis);
      changed();
    }
  };
  forward.onclick = () => {
    const leg = redo.pop();
    if (leg) {
      legs.push(leg);
      changed();
    }
  };
  find(".dp-add").onclick = () => add({ axis, distance: distance.valueAsNumber, grade: chosenGrade() });
  distance.oninput = () => distance.setCustomValidity("");
  distance.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      find(".dp-add").click();
    }
  };
  loss.oninput = () => changed();
  dialog.addEventListener("keydown", (e) => {
    if (
      !active() ||
      !origin() ||
      target() ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.target instanceof HTMLSelectElement
    )
      return;
    const key = e.key.toUpperCase();
    if (["X", "Y", "Z"].includes(key)) {
      e.preventDefault();
      select(key as LegAxis);
      distance.focus();
      distance.select();
    }
    if (e.key === "Backspace" && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      back.click();
    }
  });
  select("X");
  return {
    active,
    refresh,
    paint,
    cursor,
    place: (e: MouseEvent) => add(cursor(e)),
    leave: () => overlay.querySelector(".dp-ruler")?.remove(),
    clear: () => {
      legs.length = redo.length = 0;
      distance.value = loss.value = "";
      grade.value = "0";
      select("X");
      overlay.replaceChildren();
    },
    get points() {
      return path().slice(1);
    },
    get k() {
      return loss.value ? loss.valueAsNumber : undefined;
    },
  };
}
