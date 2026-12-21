import "./draw-pipe.css";
import { tapHandles } from "./tap-handles.ts";
import { tapEditor } from "./pipe-taps-view.ts";
import type { VisualCatalog } from "./catalog.ts";
import { runGrips } from "./draw-pipe-grips.ts";
import { elevationGrip } from "./route-elevation.ts";
import { sketchEditor } from "./pipe-sketch-view.ts";
import { drawOptions, type DrawTrial } from "./draw-pipe.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";
import type { PipingViewer3D } from "./viewer3d.ts";
import type { RouteRack } from "./bypass-rack.ts";

export function drawPipe(
  source: PipingNetwork,
  viewer: PipingViewer3D,
  selected: number | undefined,
  readRack: () => RouteRack | undefined,
  current: () => boolean,
  finish: (next?: PipingNetwork) => void,
  catalog?: VisualCatalog,
) {
  let net = source;
  const rack = readRack(),
    volumes = viewer.rackEnvelopes(),
    pose = viewer.capturePose(),
    display = viewer.getDisplayOptions();
  const fingerprint = JSON.stringify([source, rack, catalog]);
  const dialog = document.createElement("dialog");
  dialog.id = "draw-pipe";
  dialog.setAttribute("aria-label", "Draw pipe");
  dialog.innerHTML = `<div class="dp-surface"></div><div class="dp-nodes"></div>
    <section>
      <header><b>Draw pipe</b><button aria-label="Close drawing" class="icon-close">×</button></header>
      <div class="dp-body">
        <div class="dp-row"><strong>Connection</strong><button class="btn btn-xs dp-pick" aria-pressed="false" title="Pick a tie-in on a straight pipe">Pick pipe</button><button type="button" class="btn btn-xs dp-fit">Fit</button><select aria-label="Drawing view"><option>Isometric</option><option>Plan</option></select></div>
        <div class="dp-mode"><button type="button" aria-pressed="true">Auto route</button><button type="button" aria-pressed="false">Continuous</button></div>
        <div class="dp-row dp-ends"><label>From<select name="from"></select></label><span>→</span><label>To<select name="to"></select></label></div>
        <div class="dp-taps"></div><div class="dp-coords">
          <div class="dp-row">${["X", "Y", "Z"].map((k) => "<label>" + k + ' · m<input type="number" step="any" name="' + k + '"></label>').join("")}</div>
        </div><div class="dp-sketch" hidden></div>
          <div class="dp-row dp-demand"><label>End demand · L/s<input type="number" value="0" min="0" step="any" name="demand"></label>
          <label class="dp-grid">Grid · mm<select name="grid"><option>50</option><option selected>100</option><option>250</option><option>500</option></select></label></div>
        <small class="dp-tip"></small>
        <div class="dp-rule"></div>
        <div class="dp-row"><strong>Routing</strong><button class="btn btn-xs dp-reset">Start over</button></div>
        <div class="dp-row dp-elevation"><label>Elevation<select name="elevation"><option>Direct</option><option>Via Z</option></select></label>
        <label>Via Z · m<input type="number" name="via" disabled step="any"></label></div>
        <div class="dp-routes"></div>
        <button class="btn btn-sm dp-move" hidden>Move runs in 3D</button>
        <div class="dp-offset" hidden></div>
        <div class="dp-geometry"></div>
        <div class="dp-check" role="status"></div>
        <button hidden type="button" class="btn btn-sm dp-higher">Find a higher route</button>
        <div class="dp-results"></div>
        <small class="dp-note"></small>
        <footer><button class="btn btn-sm dp-cancel">Cancel</button><button class="btn btn-sm btn-primary dp-apply" disabled>Apply &amp; solve</button></footer>
      </div>
    </section>`;
  const get = <T extends HTMLElement = HTMLElement>(s: string) => dialog.querySelector<T>(s)!;
  const field = (name: string) => get<HTMLInputElement>('[name="' + name + '"]');
  const from = get<HTMLSelectElement>("[name=from]"),
    to = get<HTMLSelectElement>("[name=to]");
  const surface = get(".dp-surface"),
    markers = get(".dp-nodes"),
    panel = get("section");
  const camera = get<HTMLSelectElement>(".dp-row select"),
    tip = get(".dp-tip");
  const routes = get(".dp-routes"),
    geometry = get(".dp-geometry"),
    results = get(".dp-results");
  const higher = get<HTMLButtonElement>(".dp-higher");
  const check = get(".dp-check"),
    note = get(".dp-note"),
    apply = get<HTMLButtonElement>(".dp-apply");
  from.add(new Option("Pick a node…", ""));
  to.add(new Option("New point", ""));
  for (const node of net.nodes) {
    const label = "N" + node.id + (node.name ? " · " + node.name : "");
    for (const list of [from, to]) list.add(new Option(label, String(node.id)));
  }
  const taps = tapEditor(source, catalog, from, to, get(".dp-taps"), update);
  const pick = get<HTMLButtonElement>(".dp-pick");
  pick.disabled = !taps.sites.size;
  let staged: ReturnType<typeof taps.stage> = { net, ids: [] };
  const id = (list: HTMLSelectElement) => staged.ids[list === from ? 0 : 1] ?? Number(list.value);
  const node = (list: HTMLSelectElement) => net.nodes.find((n) => n.id === id(list))!;
  const picking = () => pick.getAttribute("aria-pressed") === "true";
  const stopPicking = () => pick.setAttribute("aria-pressed", "false");
  function stage() {
    staged = { net: source, ids: [] };
    net = source;
    taps.sync();
    staged = taps.stage();
    net = staged.net;
  }
  let trial: DrawTrial | undefined,
    task: Worker | undefined,
    timer = 0;
  const coords = ["X", "Y", "Z"].map(field);
  const points = () => net.nodes.map((n) => n.position);
  let frame: ReturnType<typeof viewer.drawPipeFrame>;
  const plane = () => coords[2].valueAsNumber;
  const handles = tapHandles(
    dialog,
    taps,
    (p) => frame.project(p),
    () => Number(field("grid").value) / 1000,
    update,
    (site, at) => {
      const end = !!from.value;
      (end ? to : from).value = "E" + site.edge;
      const slot = taps.slots[end ? 1 : 0];
      slot.sync();
      slot.set(at);
      if (end) {
        stopPicking();
        update();
      } else start();
    },
  );
  const sketchHost = get(".dp-sketch");
  const sketch = sketchEditor(
    sketchHost,
    dialog,
    () => (from.value ? node(from)?.position : undefined),
    () => (to.value ? node(to)?.position : undefined),
    (p) => frame.project(p),
    () => Number(field("grid").value) / 1000,
    update,
  );
  let preferredOrder: string | undefined;
  const lift = elevationGrip(
    dialog,
    (p) => frame.project(p),
    () => Number(field("grid").value) / 1000,
    (height) => {
      preferredOrder = trial?.order ?? preferredOrder;
      field("elevation").value = height == null ? "Direct" : "Via Z";
      field("via").value = height == null ? "" : String(height);
      update();
    },
    field("via"),
  );
  const move = get<HTMLButtonElement>(".dp-move");
  const runs = runGrips(
    dialog,
    (p) => frame.project(p),
    () => Number(field("grid").value) / 1000,
    () => camera.value === "Plan",
    previewRuns,
    resizeDrawing,
  );
  move.onclick = () => {
    if (!trial) return;
    stopPicking();
    runs.open(trial.points);
  };
  function previewRuns(points: Vec3[]) {
    reset();
    try {
      const [next] = drawOptions(
        net,
        {
          from: id(from),
          to: to.value ? id(to) : points.at(-1)!,
          corners: points.slice(1, -1),
          demandLps: to.value ? 0 : field("demand").valueAsNumber,
        },
        rack,
        volumes,
      );
      show(next);
      return true;
    } catch (e) {
      viewer.previewRelocation(
        [],
        [0, 0, 0],
        points.slice(1).map((p, i) => [points[i], p]),
        0,
        "Keep",
        0xff7847,
      );
      fail(e instanceof Error ? e.message : String(e));
      return false;
    }
  }
  function positionGrip() {
    lift(!runs.points && !sketch.active() && camera.value !== "Plan" ? trial?.points : undefined);
  }
  const modes = dialog.querySelectorAll<HTMLButtonElement>(".dp-mode button");
  modes.forEach(
    (btn, i) =>
      (btn.onclick = () => {
        if (sketchHost.hidden === (i === 0)) return;
        sketchHost.hidden = i === 0;
        modes.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        start();
      }),
  );
  const stale = () => !current() || JSON.stringify([source, readRack(), catalog]) !== fingerprint;
  function cancelSolve() {
    clearTimeout(timer);
    task?.terminate();
    task = undefined;
    apply.disabled = true;
    results.replaceChildren();
  }
  function reset() {
    cancelSolve();
    trial = undefined;
    positionGrip();
    higher.hidden = move.hidden = true;
    viewer.previewAccess();
    routes.replaceChildren();
    geometry.textContent = check.textContent = note.textContent = "";
    check.removeAttribute("data-level");
  }
  function fail(text: string) {
    check.dataset.level = "warn";
    check.textContent = text;
    apply.disabled = true;
  }
  function solve(t: DrawTrial) {
    check.dataset.level = "clear";
    check.textContent = "New runs clear · Solving trial…";
    timer = window.setTimeout(() => {
      const worker = (task = new Worker(new URL("./draw-pipe.worker.ts", import.meta.url), {
        type: "module",
      }));
      worker.onerror = () => {
        if (task === worker) fail("Trial solver unavailable.");
        worker.terminate();
      };
      worker.onmessage = ({ data: d }) => {
        worker.terminate();
        if (worker !== task || trial !== t || !dialog.open) return;
        if (d.error || d.status === "unavailable") return fail(d.error || "Trial did not converge.");
        check.textContent = "New runs clear · Network " + d.status.toUpperCase();
        if (d.status !== "pass" || d.approvals) check.dataset.level = "warn";
        const value = (x: number | undefined, factor: number, digits: number, suffix: string) =>
          x != null && Number.isFinite(x) ? (factor * x).toFixed(digits) + suffix : "—";
        for (const [label, v] of [
          ["Peak stress", value(d.ratio, 100, 1, "%")],
          ["Peak velocity", value(d.velocity, 1, 2, " m/s")],
        ]) {
          const box = document.createElement("div"),
            b = document.createElement("b");
          box.textContent = label;
          b.textContent = v;
          box.append(b);
          results.append(box);
        }
        const lines = [
          ...(d.approvals ? ["Pump review requires purchaser approval."] : []),
          ...d.notes,
          ...t.warnings,
        ];
        if (lines.length) {
          const info = document.createElement("details"),
            summary = document.createElement("summary");
          summary.textContent = "Review notes (" + lines.length + ")";
          info.append(summary);
          for (const line of lines) {
            const p = document.createElement("p");
            p.textContent = line;
            info.append(p);
          }
          results.append(info);
        }
        apply.disabled = false;
      };
      worker.postMessage(t.network);
    }, 180);
  }
  function show(t: DrawTrial) {
    cancelSolve();
    trial = t;
    positionGrip();
    for (const btn of routes.querySelectorAll("button"))
      btn.setAttribute("aria-pressed", String(btn.dataset.order === t.order));
    const bad = t.conflicts.length > 0;
    higher.hidden = !bad || sketch.active() || !!runs.points;
    move.hidden =
      !!runs.points ||
      t.points.slice(1).some((p, i) => {
        const prev = t.points[i];
        return p[2] !== prev[2] && (p[0] !== prev[0] || p[1] !== prev[1]);
      });
    higher.disabled = false;
    viewer.previewRelocation([], [0, 0, 0], t.path, 0, "Keep", bad ? 0xff7847 : 0x0cd2c7);
    const k = t.runs[0].kind;
    const bends = t.runs.length - 1;
    const graded = t.runs.some((e) => e.kind.kind === "pipe" && e.kind.minorLossK != null);
    geometry.textContent =
      "DN " +
      k.dn +
      " · Sch " +
      k.schedule +
      " · " +
      t.length.toFixed(2) +
      " m along axis\n" +
      (bends
        ? bends +
          (bends === 1 ? " elbow" : " elbows") +
          (graded ? " · R " : " · 90° · R ") +
          Math.round(t.radius * 1000) +
          " mm"
        : "Straight run");
    note.textContent =
      (to.value
        ? "Node demands unchanged. "
        : field("demand").valueAsNumber === 0
          ? "Zero demand at new end. "
          : "New demand at free end. ") + "Review supports, tee details, losses and equipment bodies.";
    if (staged.ids.some((x) => x != null))
      note.textContent =
        "Apply splits the selected pipes. Check tee losses and branch details. " + note.textContent;
    if (bad) return fail(t.conflicts.join("\n"));
    solve(t);
  }
  function update() {
    if (runs.points) {
      get(".dp-demand").hidden = false;
      tip.textContent =
        "Fixed ends · " +
        from.selectedOptions[0].text +
        " → " +
        (to.value ? to.selectedOptions[0].text : runs.points.at(-1)!.join(", ") + " m");
      previewRuns(runs.points);
      return;
    }
    reset();
    try {
      stage();
    } catch (e) {
      markers.replaceChildren();
      handles.paint(picking());
      tip.textContent = "";
      sketch.paint();
      return fail(e instanceof Error ? e.message : String(e));
    }
    const manual = sketch.active();
    get(".dp-coords").hidden = manual || !!to.value;
    get(".dp-demand label").hidden = !!to.value;
    get(".dp-demand").hidden = !!to.value && (manual || camera.value === "Plan");
    get(".dp-elevation").hidden = manual;
    get(".dp-routes").hidden = manual;
    field("via").disabled = field("elevation").value !== "Via Z";
    placePins();
    if (manual) sketch.refresh();
    else sketch.paint();
    tip.textContent = !from.value
      ? "Pick a start node or use Pick pipe for a new tie-in."
      : to.value
        ? "Snapped to N" + id(to) + " · " + node(to).position.join(", ") + " m"
        : "Pick a node to connect, or click the grid plane at Z to set a new end.";
    if (picking())
      tip.textContent =
        "Click a pipe at the desired station, or pick its E label for the midpoint. Drag A or B to adjust.";
    if (!from.value) return;
    const drawn = manual ? sketch.points : [];
    if (manual) {
      const end = drawn.at(-1) ?? node(from).position;
      tip.textContent = to.value
        ? "Finish on N" + id(to)
        : "At " + end.map((v) => Number(v.toFixed(4))).join(", ") + " m";
    }
    if (!to.value && (manual ? !drawn.length : coords.some((c) => !c.value))) return;
    try {
      const trials = drawOptions(
        net,
        {
          from: id(from),
          to: to.value ? id(to) : manual ? drawn.at(-1)! : (coords.map((c) => c.valueAsNumber) as Vec3),
          ...(manual ? { corners: to.value ? drawn : drawn.slice(0, -1), customBendK: sketch.k } : {}),
          viaZ: field("via").disabled ? undefined : field("via").valueAsNumber,
          demandLps: to.value ? 0 : field("demand").valueAsNumber,
        },
        rack,
        volumes,
      );
      for (const t of trials) {
        const btn = document.createElement("button");
        btn.textContent = t.order;
        btn.dataset.order = t.order;
        btn.className = "btn btn-xs";
        btn.onclick = () => {
          preferredOrder = t.order;
          show(t);
        };
        routes.append(btn);
      }
      show(trials.find((t) => t.order === preferredOrder) ?? trials[0]);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }
  function start() {
    preferredOrder = undefined;
    to.value = "";
    sketch.clear();
    field("via").value = "";
    field("elevation").value = "Direct";
    for (const c of coords) c.value = "";
    try {
      stage();
    } catch {
      return update();
    }
    if (from.value) coords[2].value = String(node(from).position[2]);
    update();
  }
  function refit() {
    const all = runs.points ? [...runs.points] : points();
    if (!runs.points) {
      if (trial) all.push(...trial.points);
      else if (sketch.active()) all.push(...sketch.points);
    }
    frame = viewer.drawPipeFrame(all, panel.offsetWidth + 16, camera.value === "Plan");
    const { rect } = frame;
    Object.assign(surface.style, {
      left: rect.left + "px",
      top: rect.top + "px",
      width: rect.width + "px",
      height: rect.height + "px",
    });
    if (runs.points) return runs.paint();
    placePins();
    positionGrip();
    sketch.paint();
  }
  function placePins() {
    markers.replaceChildren();
    handles.paint(picking());
    // Marker collisions are screen-space only. Keep all IDs in both selects.
    const selected = [from, to].filter((s) => s.value);
    const taken: { x: number; y: number; w: number }[] = [];
    for (const n of [...selected.map(node), ...(picking() ? [] : source.nodes)]) {
      if (!n || staged.ids.includes(n.id)) continue;
      const [x, y] = frame.project(n.position);
      const w = 12 + 4 * String(n.id).length;
      if (taken.some((p) => Math.abs(p.x - x) < w + p.w && Math.abs(p.y - y) < 22)) continue;
      taken.push({ x, y, w });
      const pin = document.createElement("button");
      pin.textContent = "N" + n.id;
      pin.dataset.id = String(n.id);
      pin.style.left = x + "px";
      pin.style.top = y + "px";
      pin.title = "N" + n.id + " · " + n.position.join(", ") + " m";
      pin.onclick = () => {
        if (!from.value) {
          from.value = String(n.id);
          start();
        } else {
          to.value = String(n.id);
          update();
        }
      };
      pin.dataset.selected =
        from.value && n.id === id(from) ? "start" : to.value && n.id === id(to) ? "end" : "";

      markers.append(pin);
    }
    if (!picking()) return;
    for (const s of taps.sites.values()) {
      const key = "E" + s.edge;
      if (key === from.value || key === to.value) continue;
      const [x, y] = frame.project(s.position(s.middle));
      const w = 20 + 4 * String(s.edge).length;
      if (taken.some((p) => Math.abs(p.x - x) < p.w + w && Math.abs(p.y - y) < 24)) continue;
      taken.push({ x, y, w });
      const btn = document.createElement("button");
      btn.dataset.edge = String(s.edge);
      btn.style.left = x + "px";
      btn.style.top = y + "px";
      btn.textContent = "⊕ " + key;
      btn.title = "Tie into " + key + " · " + s.middle + " m from N" + s.from;
      btn.onclick = () => {
        if (!from.value) {
          from.value = key;
          start();
        } else {
          to.value = key;
          stopPicking();
          update();
        }
      };
      markers.append(btn);
    }
  }
  pick.onclick = () => {
    pick.setAttribute("aria-pressed", String(!picking()));
    update();
  };
  function close(next?: PipingNetwork) {
    if (!dialog.open) return;
    trial = undefined;
    cancelSolve();
    window.removeEventListener("resize", resizeDrawing);
    dialog.close();
    dialog.remove();
    viewer.previewAccess();
    viewer.setDisplayOptions(display);
    if (current()) viewer.applyPose(pose.eye, pose.target, pose.orthographic, pose.zoom);
    finish(next);
  }
  function resizeDrawing() {
    try {
      refit();
      update();
    } catch {
      close();
    }
  }
  from.onchange = start;
  to.onchange = () => {
    if (!to.value && !sketch.active()) start();
    else update();
  };
  get(".dp-reset").onclick = () => {
    stopPicking();
    from.value = "";
    field("elevation").value = "Direct";
    field("demand").value = "0";
    start();
    refit();
  };
  get(".dp-cancel").onclick = get("header button").onclick = () => close();
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  camera.onchange = resizeDrawing;
  get(".dp-fit").onclick = refit;
  for (const el of dialog.querySelectorAll(".dp-coords input,.dp-demand input,.dp-elevation input"))
    (el as HTMLInputElement).oninput = update;
  field("elevation").onchange = () => {
    if (
      field("elevation").value === "Via Z" &&
      !field("via").value &&
      node(from) &&
      (!to.value || node(to))
    ) {
      const ceiling = Math.max(node(from).position[2], to.value ? node(to).position[2] : plane());
      field("via").value = String(Math.round((ceiling + 1) * 1000) / 1000);
    }
    update();
  };
  higher.onclick = async () => {
    const original = trial;
    if (!original) return;
    higher.disabled = true;
    const startZ = Math.max(...original.points.map((p) => p[2]));
    const target = to.value ? id(to) : original.points.at(-1)!;
    const request = { from: id(from), to: target, demandLps: to.value ? 0 : field("demand").valueAsNumber };
    // Check both horizontal orders on a bounded half-metre elevation grid.
    for (let i = 1; i <= 12; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (!dialog.open || original !== trial) return;
      const z = (Math.floor(startZ * 2) + i) / 2;
      check.textContent = "Trying Z = " + z + " m…";
      try {
        const [route] = drawOptions(net, { ...request, viaZ: z }, rack, volumes);
        if (route.conflicts.length) continue;
        field("elevation").value = "Via Z";
        field("via").value = String(z);
        preferredOrder = route.order;
        update();
        refit();
        return;
      } catch {
        /* Some elevations leave too little pipe after trimming. */
      }
    }
    fail("No clear path in the next 12 half-metre elevations. " + original.conflicts.join("\n"));
    higher.hidden = true;
  };
  function onPlane(e: MouseEvent) {
    if (!from.value || !Number.isFinite(plane())) return;
    const pt = frame.intersect(e.clientX, e.clientY, plane());
    if (!pt) return;
    const step = Number(field("grid").value);
    return pt.map((v, i) => (i === 2 ? plane() : (Math.round((v * 1000) / step) * step) / 1000));
  }
  surface.onmouseleave = () => {
    sketch.leave();
    handles.leave();
  };
  surface.onmousemove = (e) => {
    if (runs.points) return;
    if (picking()) return handles.hover(e);
    if (sketch.active()) {
      sketch.cursor(e);
      return;
    }
    if (to.value) return;
    const pt = onPlane(e);
    if (pt) tip.textContent = "Grid · " + pt.join(", ") + " m · Click to place end";
  };
  surface.onclick = (e) => {
    if (runs.points) return;
    if (picking()) return handles.hover(e, true);
    if (sketch.active()) return sketch.place(e);
    if (to.value) return;
    const pt = onPlane(e);
    if (!pt) return;
    coords.forEach((c, i) => (c.value = String(pt[i])));
    update();
  };
  apply.onclick = () => {
    try {
      if (stale()) throw Error("Model or steelwork changed. Reopen Draw pipe.");
      if (trial && !apply.disabled && !trial.conflicts.length) close(trial.network);
    } catch (e) {
      fail(String(e));
    }
  };
  document.body.append(dialog);
  dialog.showModal();
  try {
    refit();
    viewer.setDisplayOptions({ nodeNumbers: false, equipmentTags: false, stressTags: false });
    if (selected !== undefined) from.value = String(selected);
    start();
    window.addEventListener("resize", resizeDrawing);
  } catch (e) {
    dialog.close();
    dialog.remove();
    viewer.setDisplayOptions(display);
    throw e;
  }
}
