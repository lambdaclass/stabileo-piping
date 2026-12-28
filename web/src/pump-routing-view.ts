import { nozzleBendNote } from "./nozzle-schedule.ts";
import type { RouteRack } from "./bypass-rack.ts";
import type { PipingNetwork } from "./types.ts";
import { offerPortal, type PortalCheck } from "./pump-portal-view.ts";
import { MAX_BEARING_LAYOUTS } from "./pump-rack.ts";
import { pipeSpans } from "./bypass-pipe-clearance.ts";
import {
  inspectPump,
  patterns,
  rank,
  route,
  type Metrics,
  type Option,
  type Search,
  type Objective,
} from "./pump-routing.ts";
import type { moveEquipment } from "./equipment-move-view.ts";
import "./pump-routing.css";

type Report = {
  base: Metrics;
  baseFrictionless?: Metrics;
  rows: Option[];
  rejected: [string, number][];
  version: string;
  networkSha256: string;
  total: number;
};
const num = (v: number | undefined, d = 1) => (v != null && Number.isFinite(v) ? v.toFixed(d) : "—");
const pct = (v?: number | null) => (v == null ? "—" : num(v * 100) + "%");
const money = (v?: number) => (v == null ? "—" : "$" + Math.round(v).toLocaleString("en-US"));
const travel = (r: Option) => num(Math.hypot(...r.pattern.offset) * 1000, 0);
const dataCells = (m: Metrics) => [pct(m.expansion), pct(m.nozzle), num(m.loss, 3), money(m.cost)];
function line(parent: HTMLElement, text: string) {
  const l = document.createElement("div");
  l.textContent = text;
  parent.append(l);
  return l;
}

function showSpan(
  root: HTMLElement,
  member: number,
  span: NonNullable<Metrics["beamCases"]>[number]["span"],
) {
  if (!span) {
    line(root, "M" + member + " · Incomplete simultaneous loads");
    return;
  }
  const { lengthM, startKn, endKn, peakKnm, diagram } = span;
  const detail = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent =
    "M" + member + " · " + num(lengthM, 2) + " m span · Peak |M| " + num(peakKnm, 3) + " kN·m";
  detail.append(summary);
  const x = (s: number) => 12 + (336 * s) / lengthM;
  const y = (m: number) => 50 - (34 * m) / (peakKnm || 1);
  const coords = diagram.map((d) => x(d.stationM) + "," + y(d.momentKnm)).join(" ");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 360 97");
  svg.setAttribute("aria-label", "Bending moment from start to end, sagging positive");
  svg.setAttribute("role", "img");
  svg.innerHTML =
    '<path d="M12 50H348" stroke="#7193ab"/><polyline fill="#178c9424" stroke="#087b84" stroke-width="2" points="' +
    coords +
    '"/>';
  for (const p of span.points) {
    const mark = document.createElementNS(svg.namespaceURI, "text");
    mark.setAttribute("x", String(x(p.stationM)));
    mark.setAttribute("y", "68");
    mark.setAttribute("text-anchor", "middle");
    mark.setAttribute("fill", "currentColor");
    mark.textContent = "N" + p.node;
    svg.append(mark);
  }
  detail.append(svg);
  line(detail, "Upward reactions · start " + num(startKn, 3) + " kN · end " + num(endKn, 3) + " kN");
  line(
    detail,
    "Simply supported · vertical forces at new seats only. Excludes existing loads, lateral forces, steel weight and frame continuity.",
  );
  root.append(detail);
}
function showBearingLoads(
  info: HTMLElement,
  r: Option,
  rack: RouteRack,
  valid: () => boolean,
  network: PipingNetwork,
  pumps: number[],
) {
  const checks: PortalCheck[] = [];
  const panel = document.createElement("div");
  panel.className = "pr-bearing";
  info.append(panel);
  const head = document.createElement("section");
  panel.append(head);
  const title = line(head, "Pipe → beam · kN");
  title.className = "pr-new";
  const source = document.createElement("select");
  source.setAttribute("aria-label", "Simultaneous seat loads");
  head.append(source);
  const values = document.createElement("div");
  values.className = "pr-loads";
  const spanBox = document.createElement("div");
  spanBox.className = "pr-span";
  panel.append(values, spanBox);
  const choices: (() => void)[] = [];
  for (const metrics of [r.metrics, r.frictionless]) {
    const loads = metrics?.seatLoads;
    if (!loads) continue;
    for (const id of new Set(loads.map((l) => l.conditionId))) {
      const rows = loads.filter((l) => l.conditionId === id);
      for (const [key, label] of [
        ["opeForceKn", "OPE"],
        ["susForceKn", "SUS installed"],
        ["susHeldForceKn", "SUS held"],
      ] as const) {
        if (!rows.some((row) => row[key])) continue;
        source.add(new Option(id + " · " + label + (metrics === r.frictionless ? " · μ=0" : "")));
        choices.push(() => {
          values.replaceChildren();
          spanBox.replaceChildren();
          checks.length = 0;
          for (const c of metrics.beamCases ?? []) {
            if (c.conditionId !== id || c.key !== key) continue;
            showSpan(spanBox, c.member, c.span);
            const beam = rack.beams.find((b) => b.id === c.member);
            if (c.span && beam?.portal)
              offerPortal(
                spanBox,
                beam,
                r,
                rows,
                key,
                metrics === r.frictionless,
                valid,
                checks,
                network,
                pumps,
              );
          }
          for (const name of ["Seat", "Beam", "Gap mm", "Fx", "Fy", "Fz"]) line(values, name);
          for (const row of rows) {
            const rest = r.rests.find((s) => s.node === row.node)!;
            line(values, "N" + row.node);
            line(values, "M" + row.member);
            line(values, num(rest.bearing!.gapM * 1000, 1));
            for (const i of [0, 1, 2]) {
              const f = row[key]?.[i];
              line(
                values,
                f === undefined
                  ? "—"
                  : f === 0
                    ? "0"
                    : (f > 0 ? "+" : "") + num(f, Math.abs(f) < 0.001 ? 5 : 3),
              );
            }
          }
        });
      }
    }
  }
  source.onchange = () => choices[source.selectedIndex]();
  choices[0]();
  line(panel, "Global axes at pipe centerline · Gap below insulation · Steel capacity unchecked");
  return checks;
}

export function suggestRoutes(
  download: (name: string, contents: string, mime: string) => void,
): typeof moveEquipment {
  return (net, id, viewer, catalog, readRack, current, apply) => {
    const rack = readRack(),
      pose = viewer.capturePose(),
      snapshot = JSON.stringify([net, catalog, rack]);
    const boxes = viewer.rackEnvelopes().map(({ spec, bounds, error }) => ({
      spec,
      error,
      min: bounds.min.toArray(),
      max: bounds.max.toArray(),
    }));
    const dlg = document.createElement("dialog");
    dlg.className = "modal-card";
    dlg.id = "pump-routes";
    dlg.innerHTML = `
      <header class="modal-head"><h2>Suggest pump routes</h2><button class="icon-close" aria-label="Close routes">×</button></header>
      <div class="pr-body">
        <form>
          <div class="pr-pumps"></div>
          <div class="pr-inputs">
            <label>Axis<select name="axis"><option>+X</option><option>−X</option><option>+Y</option><option>−Y</option></select></label>
            <label>Travel ≤ mm<input name="travel" type="number" min="1" max="100000" step="any" value="2000" required></label>
            <label>Inlet ≥ DN ×<input name="inlet" type="number" min="0" step="any" value="6" required></label>
            <label>Spool ≥ mm<input name="spool" type="number" min="0" step="any" value="150" required></label>
            <label>USD / elbow<input name="price" type="number" min="0" step="any" value="180" required></label>
          </div>
          <div class="pr-rest">
            <label><input type="checkbox" name="rests"> Search suction rests</label>
            <fieldset disabled hidden>
              <label>Friction μ<input name="mu" type="number" value="0.30" min="0" step="any" required></label>
              <label>Extra USD / rest<input name="restCost" type="number" value="0" min="0" step="any" required></label>
              <label><input type="checkbox" name="bearing"> Require rack beams</label>
              <label class="pr-gap">Gap ≤ mm<input name="gap" type="number" min="50" step="any" value="200" required disabled></label>
            </fieldset>
          </div>
          <section><small>45° / 90° · R = 1.5 × DN<br>Project targets and illustrative prices</small>
          <button class="btn btn-primary btn-sm" type="submit">Compare routes</button></section>
        </form>
        <div role="status"></div>
        <div class="pr-output" hidden>
          <section>
            <label>Sort <select name="rank"><option value="balanced">Balanced</option><option value="expansion">Lowest expansion</option><option value="nozzle">Lowest Table 5</option><option value="loss">Lowest head loss</option><option value="cost">Lowest cost</option><option value="beam" hidden>Lowest beam |M|</option></select></label>
            <select name="camera" aria-label="Preview camera"><option>Iso</option><option>Top</option><option>Front</option></select>
          </section>
          <div class="pr-scroll"><table>
          <thead><tr><th>Route</th><th>Move</th><th class="pr-count" title="Suction rest position from header" hidden>Rest at</th><th title="Highest expansion ratio across the modeled and any zero-friction solves">EXP</th><th>Table 5</th><th class="pr-mu" title="Table 5 with zero friction" hidden>μ = 0</th><th class="pr-max-beam" hidden title="Largest simple-span bending from new vertical seat loads across both solves, OPE and installed SUS">|M| kN·m</th><th title="Largest inlet + outlet loss per pump in metres of local liquid, excluding elevation">Loss m</th><th>Estimate</th></tr></thead>
          <tbody></tbody></table></div>
          <div class="pr-info"></div>
          <details><summary>Pump arrangement, access and straight lengths</summary><div class="pr-legs"></div></details>
          <details><summary>Load cases and solver notes</summary><div class="pr-notes"></div></details>
          <details><summary>Ranking and exclusions</summary>
            <p>Network verdict first, then pump checks and approval status. Balanced gives equal weight to EXP, Table 5, loss and estimate, scaled to the range within each group. EXP covers the network. Table 5 is the highest selected pump ratio across load cases. Loss adds the absolute head losses of the inlet and outlet pipes in metres of local liquid, including fittings and excluding elevation. The highest pump total governs. Estimate adds the elbow allowance to the network cost, which already includes the rests. Extra USD / rest adds installation cost.</p>
            <p class="pr-scope" hidden><span class="pr-method"></span> A second solve sets friction to zero on all rests, guides and stops. Each trial takes the less favorable eligibility tier of the two solves. Expansion, nozzle and beam scores use the worse of both solves. Applying a trial keeps the entered friction. Verify all support seats and steel independently.</p>
            <div class="pr-excluded"></div>
          </details>
          <label class="pr-confirm"><input type="checkbox"> I reviewed the open checks and moved restraints.</label>
          <footer><button class="btn btn-sm" id="pr-save">Study JSON</button><button class="btn btn-sm btn-primary" id="pr-apply" disabled>Apply trial &amp; solve</button></footer>
        </div>
      </div>`;
    const get = <T extends HTMLElement = HTMLElement>(q: string) => dlg.querySelector<T>(q)!;
    const form = get<HTMLFormElement>("form"),
      pumps = get(".pr-pumps"),
      status = get("[role=status]"),
      out = get(".pr-output");
    const confirm = get<HTMLInputElement>(".pr-confirm input"),
      commit = get<HTMLButtonElement>("#pr-apply");
    const order = get<HTMLSelectElement>("[name=rank]"),
      camera = get<HTMLSelectElement>("[name=camera]");
    const body = get<HTMLTableSectionElement>("tbody");
    for (const edge of net.edges.filter((e) => e.kind.kind === "pump")) {
      const label = document.createElement("label"),
        box = document.createElement("input");
      box.type = "checkbox";
      box.value = String(edge.id);
      box.checked = edge.id === id;
      box.disabled = edge.id === id;
      label.append(box, "E" + edge.id + " " + (edge.name ?? ""));
      pumps.append(label);
    }
    const rests = get<HTMLInputElement>("[name=rests]");
    const restInputs = get<HTMLFieldSetElement>(".pr-rest fieldset");
    const bearing = get<HTMLInputElement>("[name=bearing]");
    const gap = get<HTMLInputElement>("[name=gap]");
    bearing.onchange = () => {
      gap.disabled = !bearing.checked;
    };
    rests.onchange = () => {
      restInputs.hidden = restInputs.disabled = !rests.checked;
    };
    let worker: Worker | undefined, study: Report | undefined, chosen: Option | undefined, search: Search;
    let portalChecks: PortalCheck[] = [];
    let draft: ReturnType<typeof route> | undefined;
    const valid = () => dlg.open && current() && snapshot === JSON.stringify([net, catalog, readRack()]);
    const restore = () => {
      viewer.previewAccess();
      if (current()) viewer.applyPose(pose.eye, pose.target, pose.orthographic, pose.zoom);
    };
    function reset(reason: string) {
      worker?.terminate();
      worker = undefined;
      study = undefined;
      chosen = undefined;
      portalChecks = [];
      draft = undefined;
      commit.disabled = true;
      confirm.checked = false;
      out.hidden = true;
      status.textContent = reason;
      restore();
    }
    function draw() {
      if (!draft || !chosen || !dlg.open) return;
      const paths = pipeSpans(draft.network, draft.affected, 0, (e) =>
        e.kind.kind === "pipe" ? 0 : undefined,
      )
        .filter((s) => s.selected)
        .map((s) => s.points.map((p) => p.toArray()));
      // Draw the bearing line to the measured beam top, without assuming
      // a shoe profile. Unconstrained points retain the schematic triangles.
      const marked = new Set<number>();
      for (const { position, bearing } of draft.rests) {
        const [x, y, z] = position;
        const d = camera.value === "Top" ? 0.33 : 0;
        const h = d ? 0 : bearing ? z - bearing.topM : 0.33;
        if (bearing && !marked.has(bearing.member)) {
          const beam = rack!.beams.find((b) => b.id === bearing.member)!;
          paths.push([
            [beam.a[0], beam.a[1], beam.top],
            [beam.b[0], beam.b[1], beam.top],
          ]);
          marked.add(beam.id);
        }
        paths.push([position, [x - 0.19, y - d, z - h], [x + 0.19, y - d, z - h], position]);
      }
      const inset =
        document.getElementById("viewport-stage")!.getBoundingClientRect().right -
        dlg.getBoundingClientRect().left;
      viewer.previewRelocation(search.pumps, chosen.pattern.offset, paths, Math.max(0, inset), camera.value);
    }
    function select(r: Option, row: HTMLTableRowElement) {
      if (!valid()) return reset("Model or reference changed. Reopen the study.");
      chosen = r;
      portalChecks = [];
      draft = route(net, search, r.pattern, catalog, rack);
      commit.disabled = true;
      confirm.checked = false;
      for (const tr of body.rows) tr.dataset.current = String(tr === row);
      const m = r.metrics,
        info = get(".pr-info"),
        notes = get(".pr-notes"),
        legs = get(".pr-legs");
      info.replaceChildren();
      notes.replaceChildren();
      legs.replaceChildren();
      line(
        info,
        m.decision +
          "  ·  " +
          (m.verdict === "pass" ? "Network checks passed" : "Network " + m.verdict.toUpperCase()),
      ).className = "pr-decision";
      const geometry = nozzleBendNote(m.ignoredBendNodes);
      if (geometry) line(info, geometry).className = "pr-warning";
      if (r.frictionless) {
        const repeat = r.frictionless;
        const f = line(
          info,
          "μ = 0 · " + repeat.decision + " " + pct(repeat.nozzle) + " · Network " + repeat.verdict,
        );
        if (repeat.dutyNeedsReview || repeat.verdict !== "pass" || repeat.decision !== "Table 5")
          f.className = "pr-decision";
        const repeatNote = nozzleBendNote(repeat.ignoredBendNodes);
        if (repeatNote && repeatNote !== geometry) line(info, "μ = 0 · " + repeatNote).className = "pr-warning";
        if (m.seatLoads && rack)
          portalChecks = showBearingLoads(info, r, rack, valid, draft.network, search.pumps);
        else if (draft.rests.length)
          line(
            info,
            "△  New suction rests · " +
              draft.rests.map((s) => "N" + s.node).join(", ") +
              " · " +
              pct(r.pattern.restFraction) +
              " from header · Check bearing and capacity",
          ).className = "pr-new";
        else line(info, "No new rests");
      }
      line(
        info,
        "Peak stress " +
          pct(m.peak) +
          "   ·   Inlet " +
          num(r.inlet) +
          " DN   ·   NPSH margin " +
          num(m.npsh, 2) +
          " m",
      );
      line(
        info,
        "Teal · " +
          travel(r) +
          " mm · Axial shares at inlet / outlet " +
          pct(r.pattern.inletFraction) +
          " / " +
          pct(r.pattern.outletFraction),
      );
      line(
        info,
        "Connections · " + r.elbows + " new elbows · Moving " + (draft.restraints.join(", ") || "free ports"),
      );
      for (const id of search.pumps) {
        const { incoming, outgoing, notes } = inspectPump(draft.network, id, catalog);
        line(
          legs,
          "E" +
            id +
            " · From nozzle to branch · Inlet " +
            (incoming.join(" → ") || "—") +
            " / Outlet " +
            (outgoing.join(" → ") || "—"),
        );
        for (const rest of draft.rests.filter((s) => s.pump === id))
          line(
            legs,
            "New rest N" + rest.node + " · XYZ " + rest.position.map((x) => num(x, 3)).join(", ") + " m",
          );
        const directions = r.removal.find((d) => d.pump === id)?.directions;
        line(
          legs,
          "Motor pull · 1.4 m, 50 mm side allowance · " +
            (directions?.join(" ") ?? "No motor envelope supplied.") +
            (directions?.length === 0 ? "All six directions obstructed." : ""),
        );
        for (const n of notes) line(legs, n);
        for (const side of ["inlet", "outlet"])
          line(
            legs,
            side +
              " · " +
              draft.legs
                .filter((l) => l.pump === id && l.side === side)
                .map(
                  (l) =>
                    "E" + l.edge + " " + num(l.straightM * 1000, 0) + " mm" + (l.nozzle ? " (port)" : ""),
                )
                .join(" · "),
          );
      }
      line(
        legs,
        "Tangent lengths only. Verify fit-up, slope, nozzle alignment, supports and maintenance access independently.",
      );
      for (const c of [
        ...m.cases,
        ...(r.frictionless?.cases.map((c) => ({ ...c, frictionlessRepeat: true })) ?? []),
      ])
        line(
          notes,
          "E" +
            c.pump +
            " · " +
            c.conditionId +
            (c.operating ? " OPE" : " SUS") +
            " · " +
            c.supportBasis +
            (c.frictionlessRepeat ? " μ=0 repeat" : "") +
            " · T5 " +
            pct(c.table5) +
            " · Annex F " +
            pct(c.annexF) +
            " · " +
            (c.passed == null
              ? c.geometryHeld
                ? "Incomplete" + (c.requiresPurchaserApproval ? " · Approval required" : "")
                : "Unknown"
              : !c.passed
                ? "Fail"
                : c.requiresPurchaserApproval
                  ? "Approval required"
                  : "Table 5"),
        );
      for (const n of [...m.reasons, ...r.warnings, ...m.notes]) line(notes, n);
      if (r.frictionless)
        for (const n of [...r.frictionless.reasons, ...r.frictionless.notes]) line(notes, "μ = 0 · " + n);
      draw();
    }
    function render() {
      if (!study) return;
      body.replaceChildren();
      const base = body.insertRow();
      get(".pr-count").hidden = get(".pr-mu").hidden = get(".pr-scope").hidden = !search.rests;
      const onSteel = search.rests?.maxGapM !== undefined;
      get("option[value=beam]").hidden = !onSteel;
      get(".pr-max-beam").hidden = !onSteel;
      if (!onSteel && order.value === "beam") order.value = "balanced";
      get(".pr-count").textContent = onSteel ? "Beam" : "Rest at";
      get(".pr-count").title = onSteel ? "Transverse rack members" : "Suction rest position from header";
      get(".pr-method").textContent = onSteel
        ? "Require one seat per pump on a transverse beam. Sample up to " +
          MAX_BEARING_LAYOUTS +
          " beam combinations per geometry. Beam sort uses maximum simple-span bending from new vertical seat loads, OPE and installed SUS. Excluded geometries count once. No steel or shoe cost is included."
        : "Search one sliding rest on each horizontal suction offset at the same share from the header, or none.";
      const metrics = (m: Metrics, repeat?: Metrics) => {
        const cells = dataCells(m);
        if (m.ignoredBendNodes?.length) cells[1] += " · " + m.decision;
        if (search.rests) {
          cells.splice(2, 0, pct(repeat?.nozzle) + (repeat?.ignoredBendNodes?.length ? " · " + repeat.decision : ""));
          cells[0] = pct(
            m.expansion != null && repeat?.expansion != null
              ? Math.max(m.expansion, repeat.expansion)
              : undefined,
          );
        }
        if (onSteel)
          cells.splice(
            3,
            0,
            num(m.beam != null && repeat?.beam != null ? Math.max(m.beam, repeat.beam) : undefined, 3),
          );
        return cells;
      };
      for (const c of [
        "Current",
        "—",
        ...(search.rests ? ["—"] : []),
        ...metrics(study.base, study.baseFrictionless),
      ])
        base.insertCell().textContent = c;
      const sorted = rank(study.rows, order.value as Objective);
      for (const [i, r] of sorted.entries()) {
        const tr = body.insertRow(),
          btn = document.createElement("button");
        btn.textContent = i + 1 + " · " + r.pattern.angle + "°";
        tr.title =
          "Inlet / outlet axial shares " +
          pct(r.pattern.inletFraction) +
          " / " +
          pct(r.pattern.outletFraction) +
          " · " +
          r.metrics.decision;
        btn.onclick = () => select(r, tr);
        tr.insertCell().append(btn);
        const move = travel(r) + (search.rests ? "" : " mm");
        get("thead th:nth-child(2)").textContent = search.rests ? "Move mm" : "Move";
        for (const c of [
          move,
          ...(search.rests
            ? [
                r.pattern.members
                  ? [...new Set(r.pattern.members)].map((id) => "M" + id).join("/")
                  : pct(r.pattern.restFraction),
              ]
            : []),
          ...metrics(r.metrics, r.frictionless),
        ])
          tr.insertCell().textContent = c;
        tr.onclick = (e) => {
          if (e.target !== btn) select(r, tr);
        };
      }
      get(".pr-scroll").scrollTop = 0;
      const excluded = get(".pr-excluded");
      excluded.replaceChildren();
      for (const [why, count] of study.rejected) line(excluded, count + " × " + why);
      select(sorted[0], body.rows[1]);
    }
    order.onchange = render;
    camera.onchange = draw;
    confirm.onchange = () => (commit.disabled = !confirm.checked || !draft);
    form.oninput = () => reset("Inputs changed. Compare again.");
    form.onsubmit = (e) => {
      e.preventDefault();
      reset("Preparing alternatives…");
      if (!valid()) return reset("Model or reference changed. Reopen the study.");
      const value = (n: string) => get<HTMLInputElement>("[name=" + n + "]").valueAsNumber;
      const axis = get<HTMLSelectElement>("[name=axis]").selectedIndex;
      const distance = (value("travel") / 1000) * (axis % 2 ? -1 : 1);
      search = {
        pumps: Array.from(pumps.querySelectorAll<HTMLInputElement>(":checked"), (el) => Number(el.value)),
        travel: axis < 2 ? [distance, 0, 0] : [0, distance, 0],
        minInletDn: value("inlet"),
        minStraightM: value("spool") / 1000,
        elbowUsd: value("price"),
        ...(rests.checked
          ? {
              rests: {
                friction: value("mu"),
                extraUsd: value("restCost"),
                ...(bearing.checked ? { maxGapM: value("gap") / 1000 } : {}),
              },
            }
          : {}),
      };
      try {
        patterns(search);
        if (search.rests?.maxGapM !== undefined && !rack)
          return reset("Show a placed rack before requiring beams.");
        const job = (worker = new Worker(new URL("./pump-routing.worker.ts", import.meta.url), {
          type: "module",
        }));
        job.onmessage = ({ data }) => {
          if (job !== worker) return;
          if (!valid()) return reset("Model or reference changed. Reopen the study.");
          if (data.error) return reset(data.error);
          if (data.progress != null) {
            status.textContent = "Comparing " + data.progress + " / " + data.total + " patterns…";
            return;
          }
          job.terminate();
          worker = undefined;
          if (!data.rows.length)
            return reset(
              "No routes to compare. " +
                data.rejected.map(([why, n]: [string, number]) => n + " × " + why).join(" "),
            );
          study = data;
          status.textContent =
            data.rows.length + " of " + data.total + " patterns compared · Trial layouts only";
          out.hidden = false;
          render();
        };
        job.onerror = (e) => {
          if (worker === job) reset(e.message || "Could not run the routing study.");
        };
        job.postMessage({ net, search, rack, catalog, boxes });
      } catch (e) {
        reset(String(e));
      }
    };
    get("#pr-save").onclick = () => {
      if (!valid()) return reset("Model or reference changed. Reopen the study.");
      if (study && draft && chosen)
        download(
          "pump-routes.json",
          JSON.stringify(
            {
              format: "piping-pump-routes/1",
              search,
              ...study,
              objective: order.value,
              rows: rank(study.rows, order.value as Objective),
              lossBasis: "Maximum per pump of summed absolute inlet and outlet pipe losses in metres of local liquid, including fittings and excluding elevation.",
              selected: chosen.pattern,
              rack: rack?.name,
              ...(search.rests?.maxGapM !== undefined
                ? {
                    bearingStudy: {
                      beams: rack!.beams,
                      selectedPortals: portalChecks,
                      maxLayoutsPerGeometry: MAX_BEARING_LAYOUTS,
                      seatLoads:
                        "Forces by pipe on seat at pipe centerline, global XYZ in kN. OPE held, SUS installed, optional SUS held. Independent conditions and friction variants. No steel capacity or shoe design.",
                      beamCases:
                        "Simple spans under new vertical seat forces only. Reactions upward in kN, sagging positive in kN·m, station in m from beam start. Null span means incomplete simultaneous loads. Beam objective uses OPE and installed SUS across both friction variants. No weight, lateral forces, existing loads or frame continuity.",
                      gap: "Insulated pipe underside to top of transverse beam, m.",
                    },
                  }
                : {}),
              legs: draft.legs,
              addedRests: draft.rests,
              restraints: draft.restraints,
              review: search.pumps.map((id) => inspectPump(draft!.network, id, catalog)),
            },
            null,
            2,
          ),
          "application/json",
        );
    };
    const dispose = () => {
      worker?.terminate();
      window.removeEventListener("resize", draw);
      restore();
      dlg.remove();
    };
    dlg.onclose = dispose;
    get(".icon-close").onclick = () => dlg.close();
    commit.onclick = () => {
      if (!valid()) return reset("Model or reference changed. Reopen the study.");
      if (!draft || !confirm.checked) return;
      dlg.onclose = null;
      dlg.close();
      dispose();
      if (chosen?.pattern.members)
        viewer.placeRackSeats(
          draft.rests.map((s) => ({ node: s.node, position: s.position, topM: s.bearing!.topM })),
        );
      apply(draft.network);
    };
    document.body.append(dlg);
    dlg.showModal();
    window.addEventListener("resize", draw);
  };
}
