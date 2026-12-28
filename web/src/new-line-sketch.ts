import { sketchEditor } from "./pipe-sketch-view.ts";
import type { Vec3 } from "./types.ts";

// Orthographic sketch coordinates. Draw at the actual start elevation even
// when the model origin is far outside the current viewport.
export function sketchNewLine(
  start: Vec3,
  label: string,
  validate: (legs: Vec3[]) => string[],
  commit: (legs: Vec3[], close: () => void) => void,
) {
  const d = document.createElement("dialog");
  d.id = "draw-pipe";
  d.className = "dp-new";
  d.setAttribute("aria-label", "Sketch new line");
  d.innerHTML = `<div class="dp-surface"><canvas></canvas></div>
 <div class="dp-heading">NEW LINE <span>Centerline sketch</span></div>
 <section><header><b>Sketch new line</b><button class="icon-close" aria-label="Close sketch">×</button></header>
 <div class="dp-body">
 <div class="dp-row"><strong></strong><select aria-label="Drawing view"><option>Isometric</option><option>Plan</option></select></div>
 <div class="dp-sketch"></div><div class="dp-row"><label>Grid · mm<select name="grid"><option>50</option><option selected>100</option><option>250</option><option>500</option></select></label>
 <button class="btn btn-sm dp-reset">Start over</button></div>
 <label><input type="checkbox" name="stations"> Add midpoint nodes on horizontal runs</label>
 <small class="dp-count"></small>
 <div class="dp-check" role="status"></div>
 <small>Use legs replaces the rows. Review any manual rests before replacing. Review elbow and support settings there before solving. Enable 90° bend losses in New model if needed.</small>
 <footer><button class="btn btn-sm dp-cancel">Cancel</button><button class="btn btn-sm btn-primary dp-apply" disabled>Use legs</button></footer>
 </div></section>`;
  const find = <T extends HTMLElement = HTMLElement>(s: string) => d.querySelector<T>(s)!;
  const surface = find(".dp-surface"),
    canvas = find<HTMLCanvasElement>("canvas");
  const view = find<HTMLSelectElement>(".dp-row select"),
    apply = find<HTMLButtonElement>(".dp-apply");
  find("strong").textContent = label;
  let project: (p: Vec3) => number[] = () => [0, 0];
  const editor = sketchEditor(
    find(".dp-sketch"),
    d,
    () => start,
    () => undefined,
    (p) => project(p),
    () => Number(find<HTMLSelectElement>("[name=grid]").value) / 1000,
    refresh,
    true,
  );
  const stations = find<HTMLInputElement>("[name=stations]");
  const vectors = () => {
    let prev = start;
    return editor.points.map((p) => {
      const delta = p.map((x, i) => Number((x - prev[i]).toFixed(9))) as Vec3;
      prev = p;
      return delta;
    });
  };
  function planLegs() {
    const original = vectors();
    const legs: Vec3[] = [],
      marks: Vec3[] = [];
    let p = start;
    for (const delta of original) {
      if (stations.checked && delta[2] === 0 && Math.hypot(...delta) >= 0.1) {
        const half = delta.map((x) => x / 2) as Vec3;
        legs.push(half, [...half]);
        marks.push(p.map((x, j) => x + half[j]) as Vec3);
      } else legs.push(delta);
      p = p.map((x, j) => x + delta[j]) as Vec3;
    }
    return { legs, marks };
  }
  function draw() {
    const rect = surface.getBoundingClientRect(),
      w = rect.width,
      h = rect.height;
    const ctx = canvas.getContext("2d")!,
      ratio = Math.min(2, devicePixelRatio);
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    ctx.scale(ratio, ratio);
    const pts = [start, ...editor.points];
    const plan = view.value === "Plan";
    const flat = (p: Vec3) => {
      const x = p[0] - start[0],
        y = p[1] - start[1],
        z = p[2] - start[2];
      return plan ? [x, -y] : [(x + y) * Math.SQRT1_2, (x - y - 2 * z) / Math.sqrt(6)];
    };
    const coords = pts.map(flat);
    const bounds = [0, 1].map((i) => {
      const v = coords.map((q) => q[i]);
      return [Math.min(...v), Math.max(...v)];
    });
    const scale = Math.min(...bounds.map(([a, b], i) => (0.67 * (i ? h : w)) / Math.max(i ? 7 : 10, b - a)));
    const local = (p: Vec3) =>
      flat(p).map((v, i) => (i ? h : w) / 2 + scale * (v - (bounds[i][0] + bounds[i][1]) / 2));
    project = (p) => {
      const [x, y] = local(p);
      return [rect.left + x, rect.top + y];
    };
    function line(a: Vec3, b: Vec3, color: string, width = 1) {
      const [x, y] = local(a),
        [u, v] = local(b);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(u, v);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    const spacing = 10 ** Math.ceil(Math.log10(18 / scale)),
      n = Math.ceil((Math.hypot(w, h) * 2) / scale / spacing);
    const grid = (x: number, y: number): Vec3 => [start[0] + x * spacing, start[1] + y * spacing, start[2]];
    for (let i = -n; i <= n; i++) {
      const color = i === 0 ? "#548096" : i % 5 === 0 ? "#345368" : "#294457";
      line(grid(i, -n), grid(i, n), color);
      line(grid(-n, i), grid(n, i), color);
    }
    if (!plan) {
      ctx.setLineDash([4, 5]);
      pts.forEach((p) => line(p, [p[0], p[1], start[2]], "#88a6b6"));
      ctx.setLineDash([]);
    }
    ctx.lineCap = "round";
    for (const [i, p] of pts.entries()) {
      if (i === 0) continue;
      line(pts[i - 1], p, "#102634", 11);
      line(pts[i - 1], p, "#1eb6b2", 8);
      line(pts[i - 1], p, "#85fafa", 3);
    }
    ctx.font = "600 12px system-ui";
    for (const [i, p] of pts.entries()) {
      const [x, y] = local(p);
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, 2 * Math.PI);
      ctx.fillStyle = i ? "#b6f8f7" : "#ffbe67";
      ctx.fill();
      if (!i) ctx.fillText("START", x - 47, y - 12);
    }
    const { marks } = planLegs();
    for (const mark of marks) {
      const [u, v] = local(mark);
      ctx.fillStyle = "#ffc279";
      ctx.strokeStyle = "#243342";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(u, v, 5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
    const [, y] = local(pts.at(-1)!);
    for (const [i, a] of ["X", "Y", "Z"].entries()) {
      if (plan && i === 2) continue;
      const p: Vec3 = [...pts.at(-1)!];
      p[i] += 60 / scale;
      const color = ["#ffc279", "#94e6bf", "#91cafe"][i];
      const [u, v] = local(p);
      line(pts.at(-1)!, p, color, 1.7);
      ctx.fillStyle = color;
      ctx.fillText("+" + a, u - 8, v + (v > y ? 14 : -6));
    }
    ctx.fillStyle = "#adc8d9";
    ctx.fillText("Grid lines every " + spacing + " m   ·   Z " + start[2] + " m", 24, h - 24);
    editor.paint();
  }
  function refresh() {
    const { legs, marks } = planLegs(),
      issues = validate(legs),
      status = find(".dp-check");
    find(".dp-count").textContent = stations.checked
      ? marks.length + " free nodes for support studies · no restraints added"
      : "";

    const end = editor.points.at(-1) ?? start;
    status.textContent = legs.length
      ? (issues.join(" ") ||
          legs.length +
            " runs · " +
            legs.reduce((s, v) => s + Math.hypot(...v), 0).toFixed(3) +
            " m before trims") +
        "\nEnd · " +
        end.join(", ") +
        " m"
      : "Start · " + start.join(", ") + " m";
    status.dataset.level = legs.length && issues.length ? "warn" : "";
    apply.disabled = !!issues.length;
    draw();
    editor.refresh();
  }
  surface.onmousemove = editor.cursor;
  surface.onmouseleave = editor.leave;
  surface.onclick = editor.place;
  view.onchange = draw;
  stations.onchange = refresh;
  find(".dp-reset").onclick = () => {
    editor.clear();
    refresh();
  };
  find(".dp-cancel").onclick = find(".icon-close").onclick = () => d.close();
  apply.onclick = () => {
    const { legs } = planLegs();
    if (!validate(legs).length) {
      commit(legs, () => d.close());
    }
  };
  d.onclose = () => {
    window.removeEventListener("resize", draw);
    d.remove();
  };
  document.body.append(d);
  d.showModal();
  refresh();
  window.addEventListener("resize", draw);
}
