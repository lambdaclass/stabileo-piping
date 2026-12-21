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
            </fieldset>
          </div>
          <section><small>45° / 90° · R = 1.5 × DN<br>Project targets and illustrative prices</small>
          <button class="btn btn-primary btn-sm" type="submit">Compare routes</button></section>
        </form>
        <div role="status"></div>
        <div class="pr-output" hidden>
          <section>
            <label>Sort <select name="rank"><option value="balanced">Balanced</option><option value="expansion">Lowest expansion</option><option value="nozzle">Lowest Table 5</option><option value="loss">Lowest head loss</option><option value="cost">Lowest cost</option></select></label>
            <select name="camera" aria-label="Preview camera"><option>Iso</option><option>Top</option><option>Front</option></select>
          </section>
          <div class="pr-scroll"><table>
          <thead><tr><th>Route</th><th>Move</th><th class="pr-count" title="Suction rest position from header" hidden>Rest at</th><th>EXP</th><th>Table 5</th><th class="pr-mu" title="Table 5 with zero friction" hidden>μ = 0</th><th>Loss m</th><th>Estimate</th></tr></thead>
          <tbody></tbody></table></div>
          <div class="pr-info"></div>
          <details><summary>Pump arrangement, access and straight lengths</summary><div class="pr-legs"></div></details>
          <details><summary>Load cases and solver notes</summary><div class="pr-notes"></div></details>
          <details><summary>Ranking and exclusions</summary>
            <p>Network verdict first, then pump checks and approval status. Balanced gives equal weight to EXP, Table 5, loss and estimate, scaled to the range within each group. EXP covers the network. Table 5 is the highest selected pump ratio across load cases. Loss is the worst sum on the two connecting lines of a selected pump. Estimate adds the elbow allowance to the network cost, which already includes the rests. Extra USD / rest adds installation cost.</p>
            <p class="pr-scope" hidden>Search one sliding rest on each horizontal suction offset at the same share from the header, or none. A second solve sets friction to zero on all rests, guides and stops. Each trial takes the less favorable eligibility tier of the two solves. Scores use as-modelled values. Applying a trial keeps the entered friction. Verify all support seats and steel independently.</p>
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
    rests.onchange = () => {
      restInputs.hidden = restInputs.disabled = !rests.checked;
    };
    let worker: Worker | undefined, study: Report | undefined, chosen: Option | undefined, search: Search;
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
      // The triangles mark analytical seats only. There is no assumption of
      // a structural member or a particular shoe size below the pipe.
      for (const { position } of draft.rests) {
        const [x, y, z] = position;
        const d = camera.value === "Top" ? 0.33 : 0;
        const h = d ? 0 : 0.33;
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
      draft = route(net, search, r.pattern, catalog);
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
      if (r.frictionless) {
        const repeat = r.frictionless;
        const f = line(
          info,
          "μ = 0 · " + repeat.decision + " " + pct(repeat.nozzle) + " · Network " + repeat.verdict,
        );
        if (repeat.dutyNeedsReview || repeat.verdict !== "pass" || repeat.decision !== "Table 5")
          f.className = "pr-decision";
        if (draft.rests.length)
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
              ? "Unknown"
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
      const metrics = (m: Metrics, repeat?: Metrics) => {
        const cells = dataCells(m);
        if (search.rests) cells.splice(2, 0, pct(repeat?.nozzle));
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
          ...(search.rests ? [pct(r.pattern.restFraction)] : []),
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
        ...(rests.checked ? { rests: { friction: value("mu"), extraUsd: value("restCost") } } : {}),
      };
      try {
        patterns(search);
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
              selected: chosen.pattern,
              rack: rack?.name,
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
      apply(draft.network);
    };
    document.body.append(dlg);
    dlg.showModal();
    window.addEventListener("resize", draw);
  };
}
