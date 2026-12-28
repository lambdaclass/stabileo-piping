import { ifcPanel } from "./pipe-ifc-view.ts";
import { lineDxf } from "./line-dxf.ts";
import { spoolDetailSheets } from "./spool-detail.ts";
import { engine } from "./engine.ts";
import { lineSupports, type SupportReview } from "./line-supports.ts";
import { supportView } from "./line-support-view.ts";
import type { SupportLoadSheet } from "./types.ts";
import type { PipingNetwork, PipingBundle } from "./types.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import { pipe_metal_area_m2 as area } from "./wasm/piping_wasm.js";
import { lineGroups, lineSchedule, type LineSchedule } from "./line-schedule.ts";
import { lineDrawing, registerCsv, rowsPerSheet, type SheetInfo } from "./line-drawing.ts";
import { fittingRegister } from "./line-takeoff.ts";
import { planSpools } from "./line-spools.ts";
import { spoolLengths } from "./spool-lengths.ts";
import { planBasis, renamedPlan, parseBreaks, type EndAllowance, type LinePlan } from "./line-plan.ts";
import { buildLineReview, compactLengths, reviewFor, spoolTable, takeoff } from "./line-review.ts";
import { equipmentLoads } from "./plant-equipment-loads.ts";
import { inspectEquipment } from "./plant-equipment.ts";
import { checkPipingClasses, pipingClassRules } from "./piping-class.ts";
import { checkWelds, readWelds, weldNodes, weldTable, WELD_HEADER, type LineWeld } from "./line-weld.ts";
import "./line-drawing.css";

export function openLineDrawings(
  net: PipingNetwork,
  revision: string,
  warningCount: number,
  valid: () => boolean,
  download: (filename: string, content: string, mime: string) => void,
  pressures?: ReadonlyMap<number, number>,
  applyPlan?: (plan: LinePlan, previousLine?: string) => void,
  bundle?: PipingBundle,
  locateSupport?: (id: number) => void,
  rack?: import("./bypass-rack.ts").RouteRack,
) {
  const classes = new Map(
    checkPipingClasses(net, pipingClassRules(net.pipingClasses), pressures, area).map((c) => [c.id, c]),
  );
  const equipment = inspectEquipment(net, net.plantEquipment ?? []);
  if (equipment.errors.size)
    throw Error("Review Equipment before issuing sheets. " + [...equipment.errors.values()][0]);
  const loads = bundle?.network === net ? equipmentLoads(bundle) : [];
  const placed = [...equipment.placed.values()];
  const whole = lineSchedule(net, area);
  if (!whole.rows.length) throw Error("No runs to draw.");
  const groups = lineGroups(whole);
  const numbers = new Set(groups.map((g) => g.number));
  const unmatched = net.linePlans?.filter((p) => !numbers.has(p.line)) ?? [];
  const scopes = [{ number: "All runs", schedule: whole }, ...(groups.some((g) => g.number) ? groups : [])];
  const networkSha256 = sha256Hex(new TextEncoder().encode(JSON.stringify(net)));
  const d = document.createElement("dialog");
  d.id = "line-drawings";
  d.className = "modal-card";
  d.innerHTML = `<header class="modal-head"><h2>Line sheets</h2><div class="sub-pills">
    <button class="sub-pill active">Drawing</button><button class="sub-pill">Spool list</button>
    <button class="sub-pill">Materials</button><button class="sub-pill">Joints</button><button class="sub-pill">Lengths</button>
    <button class="sub-pill">Welds</button><button class="sub-pill">Fittings</button><button class="sub-pill">Supports</button></div>
    <button class="btn btn-xs" data-package>Line package HTML</button>
    <button class="icon-close" aria-label="Close line sheets">×</button></header>
    <div class="ld-actions"><label>Line <select aria-label="Drawing line"></select></label>
    <label>Split at <input aria-label="Spool break nodes" placeholder="N13, N16"></label>
    <label>Scope <select aria-label="Spool scope"></select></label>
    <button class="btn btn-xs" data-detail hidden>Spool detail</button>
    <button class="btn btn-xs" data-flip>Reverse view</button>
    <span class="ld-page"><button class="btn btn-xs" aria-label="Previous sheet">‹</button> <b></b> <button class="btn btn-xs" aria-label="Next sheet">›</button></span>
    <button class="btn btn-sm" data-dxf aria-expanded="false" aria-controls="ld-dxf-panel">3D axes DXF</button>
    <button class="btn btn-sm" data-ifc aria-expanded="false" aria-controls="ld-ifc-panel">IFC4 axes</button>
    <button class="btn btn-sm btn-primary" data-export>Save SVG</button></div>
    <div class="ld-plan"><b></b><span></span><button class="btn btn-xs" data-reset>Reset plan</button><button class="btn btn-xs btn-primary" data-apply>Apply plan</button></div>
    <form class="ld-ends" hidden>
      <label>Run <select aria-label="Allowance run"></select></label>
      <label>From mm <input name="from" type="number" step="any" min="0" required></label>
      <label>To mm <input name="to" type="number" step="any" min="0" required></label>
      <label>Source <input name="source" maxlength="160" placeholder="Drawing and revision" required></label>
      <button class="btn btn-xs" type="submit">Set deductions</button><button type="button" data-remove class="btn btn-xs">Remove</button>
      <button type="button" data-cancel class="btn btn-xs">Cancel edit</button>
    </form>
    <form class="ld-ends ld-welds" hidden>
      <label>Entry <select aria-label="Weld entry"></select></label>
      <label>Weld ID <input name="weld-id" maxlength="20" placeholder="W-01" required></label>
      <label>Node <select aria-label="Weld node" name="weld-node" required></select></label>
      <label>Made in <select aria-label="Weld location" name="weld-place" required>
        <option value="">Choose</option><option value="shop">Shop</option><option value="field">Field</option></select></label>
      <label>Detail <input name="weld-detail" maxlength="160" placeholder="Butt weld, pipe to elbow" required></label>
      <label>Source <input name="weld-source" maxlength="160" placeholder="Drawing and revision" required></label>
      <button class="btn btn-xs" type="submit">Set weld</button><button type="button" data-weld-remove class="btn btn-xs">Remove weld</button>
      <button type="button" data-weld-cancel class="btn btn-xs">Cancel weld edit</button>
    </form>
    <section id="ld-dxf-panel" aria-label="3D axes export" hidden>
      <div><strong></strong>
        <p>Full selection · 1:1 mm · global XYZ, Z up · centreline lengths. Bends use chords or axes.</p>
        <p>Layout review only. Check the recorded warnings and resolve cutting dimensions separately.</p>
      </div>
      <button class="btn btn-sm btn-primary" data-save-dxf>Save DXF</button>
    </section>
    <section id="ld-ifc-panel" aria-label="IFC4 axes export" hidden></section>
    <div class="ld-sheet"></div>
    <footer><span role="status"></span><code></code></footer>`;
  const [lines, spools] = d.querySelectorAll("select");
  const input = d.querySelector("input")!;
  const get = (q: string) => d.querySelector<HTMLElement>(q)!;
  const pane = get(".ld-sheet"),
    status = get('[role="status"]');
  const [prev, next] = d.querySelectorAll<HTMLButtonElement>(".ld-page button");
  const tabs = d.querySelectorAll<HTMLButtonElement>(".sub-pill");
  const save = d.querySelector<HTMLButtonElement>("[data-export]")!;
  const dxf = d.querySelector<HTMLButtonElement>("[data-dxf]")!;
  const cad = get("#ld-dxf-panel");
  const saveDxf = d.querySelector<HTMLButtonElement>("[data-save-dxf]")!;
  function showDxf(open: boolean) {
    cad.hidden = !open;
    dxf.setAttribute("aria-expanded", String(open));
  }
  const ifc=ifcPanel(d,net,download,()=>{
    if(valid()) return true;
    render();
    return false;
  },()=>showDxf(false));
  dxf.onclick = () => { ifc.close(); showDxf(cad.hidden); };
  get("code").textContent = networkSha256.slice(0, 12);
  for (const [i, g] of scopes.entries()) lines.add(new Option(g.number || "Unassigned", String(i)));
  if (scopes.length > 1) lines.value = String(scopes.findIndex((s, i) => i > 0 && !!s.number));
  const detail = get("[data-detail]");
  let detailed = false;
  let tab = 0,
    page = 0,
    flip = true;
  const btn = (q: string) => d.querySelector<HTMLButtonElement>(q)!;
  const apply = btn("[data-apply]"),
    pack = btn("[data-package]"),
    reset = btn("[data-reset]");
  const form = d.querySelector("form")!;
  const run = form.querySelector("select")!;
  const [from, to, source] = form.querySelectorAll("input");
  const remove = btn("[data-remove]"),
    cancel = btn("[data-cancel]");
  const weldForm = d.querySelector<HTMLFormElement>(".ld-welds")!;
  const [entry, weldNode, weldPlace] = weldForm.querySelectorAll("select");
  const [weldId, weldDetail, weldSource] = weldForm.querySelectorAll("input");
  const weldRemove = btn("[data-weld-remove]"),
    weldCancel = btn("[data-weld-cancel]");
  const named = () => lines.selectedIndex > 0 && !!scopes[lines.selectedIndex].number;
  let basis = "",
    saved: LinePlan | undefined,
    allowances: EndAllowance[] = [],
    welds: LineWeld[] = [],
    draft = false,
    obsolete = false,
    editing = false;
  let lastLine = lines.value;
  const setEnds = () => {
    const rec = allowances.find((a) => a.run === Number(run.value));
    from.value = String(rec?.fromMm ?? "");
    to.value = String(rec?.toMm ?? "");
    source.value = rec?.source ?? "";
    remove.disabled = !rec;
    cancel.hidden = true;
    editing = false;
  };
  const setWeld = () => {
    const rec = welds.find((w) => w.id === entry.value);
    weldId.value = rec?.id ?? "";
    weldNode.value = rec ? String(rec.node) : "";
    weldPlace.value = rec?.place ?? "";
    weldDetail.value = rec?.detail ?? "";
    weldSource.value = rec?.source ?? "";
    weldRemove.disabled = !rec;
    weldCancel.hidden = true;
  };
  const loadPlan = () => {
    const { number, schedule } = scopes[lines.selectedIndex];
    saved = named() ? net.linePlans?.find((p) => p.line === number) : undefined;
    basis = planBasis(net, schedule);
    obsolete = !!saved && saved.basis !== basis;
    allowances = obsolete ? [] : [...(saved?.allowances ?? [])];
    welds = obsolete ? [] : [...(saved?.welds ?? [])];
    input.value = obsolete ? "" : (saved?.breaks.map((n) => "N" + n).join(", ") ?? "");
    lastLine = lines.value;
    setEnds();
  };
  const table = (data: string[][]) => {
    const grid = document.createElement("table");
    grid.className = "data-table";
    const header = grid.createTHead().insertRow(),
      body = grid.createTBody();
    data.forEach((row, i) => {
      const tr = i ? body.insertRow() : header;
      for (const v of row) {
        const td = document.createElement(i ? "td" : "th");
        td.textContent = v;
        tr.append(td);
      }
    });
    pane.append(grid);
    if (data.length === 1) pane.append("No entries for this scope.");
  };
  const error = (e: unknown) => {
    status.textContent = e instanceof Error ? e.message : String(e);
    status.classList.add("error");
  };
  const reviewUnmatched = (schedule: LineSchedule) => {
    const panel = document.createElement("section");
    panel.className = "ld-unmatched";
    panel.append(
      "Saved plans have no matching line. Select the renamed line to check for an exact match, restore the original number in the worksheet, or remove an obsolete plan.",
    );
    for (const plan of unmatched) {
      const detail = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent =
        plan.line +
        " · " +
        (plan.welds?.length ?? 0) +
        " welds · " +
        plan.breaks.length +
        " splits · " +
        plan.allowances.length +
        " deductions";
      detail.append(summary);
      const entries = [
        ...(plan.welds ?? []).map((w) => [w.id, "N" + w.node, w.place, w.detail, w.source].join(" · ")),
        ...plan.breaks.map((n) => "Split at N" + n),
        ...plan.allowances.map((a) => "E" + a.run + " · " + a.fromMm + " / " + a.toMm + " mm · " + a.source),
      ];
      for (const text of entries) {
        const row = document.createElement("div");
        row.textContent = text;
        detail.append(row);
      }
      const action = (label: string, next: LinePlan, remove = false) => {
        const b = document.createElement("button");
        b.className = "btn btn-xs";
        b.textContent = label;
        b.disabled = !applyPlan;
        b.onclick = () => {
          if (!valid()) return error("Project changed. Reopen Line sheets.");
          if (remove && !window.confirm("Remove the saved splits, deductions and welds for " + plan.line + "?"))
            return;
          try {
            applyPlan?.(next, plan.line);
            d.close();
          } catch (e) {
            error(e);
          }
        };
        detail.append(b);
      };
      const recovered = named() && renamedPlan(net, schedule, plan);
      if (recovered) action("Restore on " + recovered.line, recovered);
      action(
        "Remove plan for " + plan.line,
        { line: plan.line, basis: plan.basis, breaks: [], allowances: [] },
        true,
      );
      panel.append(detail);
    }
    pane.append(panel);
  };
  // Resolve on demand. A line package and its support preview share the same raw totals.
  let supportSheets: SupportLoadSheet[] | undefined;
  let supportError = "";
  let pending = false;
  const supportRegister = (scope: LineSchedule): SupportReview | string => {
    if (!supportSheets) return supportError || "No support results";
    try {
      return lineSupports(net, scope, supportSheets, rack);
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };
  const requestSheets = async (packageRequested: boolean) => {
    if (pending) return;
    pending = true;
    const original = lines.value;
    pack.disabled = true;
    status.textContent = "Computing support loads for all conditions…";
    try {
      const results = [];
      for (let i = 0; i < Math.max(1, net.conditions.length); ++i) {
        if (!d.open) return;
        if (!valid()) throw Error("Project changed. Reopen Line sheets.");
        results.push(await engine.supportLoadSheet(net, i));
      }
      if (!d.open) return;
      if (!valid()) throw Error("Project changed. Reopen Line sheets.");
      supportSheets = results;
    } catch (e) {
      supportError = e instanceof Error ? e.message : String(e);
    } finally {
      pending = false;
    }
    if (!d.open || editing) return;
    render();
    if (packageRequested && original === lines.value && !pack.disabled) pack.click();
  };
  const render = (resetScope = false) => {
    pane.replaceChildren();
    showDxf(false);
    ifc.reset(tab!==0);
    dxf.hidden = tab !== 0;
    dxf.disabled = saveDxf.disabled = save.disabled = apply.disabled = pack.disabled = true;
    saveDxf.onclick = null;
    save.onclick = apply.onclick = pack.onclick = null;
    status.classList.remove("error");
    detail.hidden = true;
    get(".ld-page").hidden = get("[data-flip]").hidden = tab !== 0;
    form.hidden = weldForm.hidden = true;
    spools.disabled = tab === 1;
    const { number, schedule } = scopes[lines.selectedIndex];
    const overview = lines.selectedIndex === 0 && !!net.linePlans?.length;
    get(".ld-plan b").textContent = obsolete ? "Review required" : "Plan";
    get(".ld-plan span").textContent = "";
    apply.hidden = !named();
    reset.disabled = false;
    draft = named();
    try {
      if (!valid()) throw Error("Project changed. Reopen Line sheets.");
      if (unmatched.length) {
        draft = false;
        input.disabled = reset.disabled = spools.disabled = prev.disabled = next.disabled = true;
        get(".ld-plan b").textContent = "Review required";
        reviewUnmatched(schedule);
        return error("Resolve unmatched plans before exporting sheets or editing welds.");
      }
      if (obsolete)
        throw Error("Line geometry or connections changed. Reset the saved plan and review it before reapplying.");
      const breaks = parseBreaks(input.value);
      const planned = planSpools(net, schedule, breaks);
      const plan: LinePlan = { line: number, basis, breaks, allowances, ...(welds.length ? { welds } : {}) };
      draft = !!(saved
        ? JSON.stringify(plan) !== JSON.stringify(saved)
        : breaks.length || allowances.length || welds.length);
      const nodes = welds.length || tab === 5 ? weldNodes(schedule) : [];
      const nodesOnLine = new Set(nodes.map((n) => n.id));
      const bad = welds.find((w) => !nodesOnLine.has(w.node));
      if (tab === 5 && named()) {
        const id = entry.value;
        entry.replaceChildren(
          new Option("New weld", ""),
          ...welds.map((w) =>
            new Option(w.id + " · N" + w.node + (nodesOnLine.has(w.node) ? "" : " · off line"), w.id),
          ),
        );
        entry.value = bad?.id ?? welds.find((w) => w.id === id)?.id ?? "";
        weldNode.replaceChildren(
          new Option("Choose", ""),
          ...nodes.map((n) => new Option("N" + n.id + (n.tag ? " · " + n.tag : ""), String(n.id))),
        );
        weldForm.hidden = false;
        setWeld();
      }
      if (bad)
        throw Error(
          "Weld " + bad.id + " is at N" + bad.node + ", off this line. In Welds, change its node or remove the entry.",
        );
      const allRows = new Map(schedule.rows.map((r) => [r.id, r]));
      const invalid = allowances.find((a) => {
        const row = allRows.get(a.run);
        return !row?.straightM || row.kind !== "Pipe" || a.fromMm + a.toMm >= row.straightM * 1000;
      });
      if (invalid)
        throw Error("Review end deductions on E" + invalid.run + ". Reset this plan to remove invalid values.");
      const index = resetScope ? "" : spools.value;
      spools.replaceChildren(new Option("Full line", ""));
      for (const p of planned) spools.add(new Option(p.id + " · " + p.line.pipeLengthM.toFixed(2) + " m", p.id));
      const selected = tab === 1 ? undefined : planned.find((p) => p.id === index);
      spools.value = selected?.id ?? "";
      const scope: LineSchedule = selected?.line ?? schedule;
      const base: SheetInfo = {
        project: net.name,
        title: overview ? "Overview · excludes saved plans" : number || "Unassigned",
        networkSha256,
        warningCount,
        breaks,
        welds,
        revision,
        draft,
      };
      const { info, ports } = reviewFor(scope, classes, placed, { ...base, spool: selected?.id });
      detail.hidden = tab !== 0 || !selected;
      if (detail.hidden) detailed = false;
      detail.textContent = detailed ? "Isometric" : "Spool detail";
      get("[data-flip]").hidden = tab !== 0 || detailed;
      const detailPages = detailed ? spoolDetailSheets(net, scope, info, allowances) : undefined;
      const count = detailPages?.length ?? Math.ceil(scope.rows.length / rowsPerSheet);
      page = Math.max(0, Math.min(page, count - 1));
      prev.disabled = page === 0;
      next.disabled = page >= count - 1;
      get(".ld-page b").textContent = page + 1 + " / " + count;
      const file = [
        "line",
        info.title,
        info.spool || "",
        [(detailed ? "detail-" : "sheet-") + (page + 1), "spools", "materials", "joints", "lengths", "welds", "fittings", "supports"][tab],
        networkSha256.slice(0, 8),
      ]
        .filter(Boolean)
        .join("-")
        .replace(/[^a-zA-Z0-9_.-]+/g, "-");
      get(".ld-plan b").textContent = draft ? "Unsaved plan" : saved ? "Saved plan" : "Line plan";
      get(".ld-plan span").textContent =
        planned.length +
        " spools · " +
        breaks.length +
        " manual splits · " +
        allowances.length +
        (allowances.length === 1 ? " run" : " runs") +
        " with deductions · " +
        welds.length +
        (welds.length === 1 ? " weld recorded" : " welds recorded") +
        (overview
          ? " · Overview excludes saved plans. Select a numbered line for its package."
          : named()
            ? ""
            : " · Select a numbered line to save a plan.");
      reset.disabled = !saved && !draft;
      apply.disabled = !draft || !applyPlan;
      apply.onclick = () => {
        try {
          if (!valid()) throw Error("Project changed. Reopen Line sheets.");
          applyPlan?.(plan);
          d.close();
        } catch (e) {
          error(e);
        }
      };
      pack.disabled = draft || overview || pending;
      pack.title = overview
        ? "Select a numbered line for its saved plan"
        : draft
          ? "Apply this line plan before downloading its package"
          : "All sheets and registers for the selected line";
      pack.onclick = () => {
        try {
          if (!valid()) throw Error("Project changed. Reopen Line sheets.");
          if (!supportSheets && !supportError) return void requestSheets(true);
          const html = buildLineReview(
            net,
            schedule,
            planned,
            base,
            flip,
            classes,
            placed,
            loads,
            allowances,
            welds,
            supportRegister(schedule),
          );
          download(
            "review-" + base.title.replace(/[^a-zA-Z0-9_.-]+/g, "-") + "-" + networkSha256.slice(0, 8) + ".html",
            html,
            "text/html;charset=utf-8",
          );
        } catch (e) {
          error(e);
        }
      };
      let content: string;
      if (detailPages) {
        content = detailPages[page];
        pane.innerHTML = content;
        status.textContent = "Review each end deduction in Lengths. HOLD marks an unresolved net length.";
      } else if (tab === 0) {
        content = lineDrawing(scope, info, page, flip);
        pane.innerHTML = content;
        status.textContent = "Select a node on the drawing to add or remove a planning split.";
        for (const el of pane.querySelectorAll<SVGCircleElement>("circle[data-node]")) {
          const n = Number(el.dataset.node);
          el.onclick = () => {
            const next = breaks.includes(n) ? breaks.filter((id) => id !== n) : [...breaks, n];
            try {
              planSpools(net, schedule, next);
            } catch (e) {
              error(e);
              return;
            }
            input.value = next.map((id) => "N" + id).join(", ");
            render(true);
          };
        }
      } else if (tab === 7) {
        if (!supportSheets && !supportError) return void requestSheets(false);
        const review = supportRegister(scope);
        if (typeof review === "string") return error("Support loads withheld. " + review);
        supportView(pane, review, table, (id) => {
          if (!valid()) return error("Project changed. Reopen Line sheets.");
          if (!canClose()) return;
          d.close();
          locateSupport?.(id);
        }, () => {
          if (!valid()) return error("Project changed. Reopen Line sheets.");
          download(file + "-totals.csv", registerCsv(review.totalsCsv, info), "text/csv;charset=utf-8");
        });
        content = registerCsv(review.csv, info);
        status.textContent = "Export CSV includes both totals per support, candidate beam moments and network warnings.";
      } else {
        const data =
          tab === 1
            ? spoolTable(planned)
            : tab === 4
              ? spoolLengths(net, scope, allowances)
              : tab === 5
                ? weldTable(net, scope, welds, planned, breaks, schedule)
                : tab === 6
                  ? fittingRegister(net, scope)
                  : takeoff(net, scope, ports)[tab === 2 ? "materials" : "joints"];
        if (tab === 4 && named()) {
          const id = run.value;
          const candidates = scope.rows.filter(
            (r) => r.kind === "Pipe" && r.straightM !== undefined && r.straightM > 0,
          );
          run.replaceChildren(
            ...candidates.map((r) => new Option("E" + r.id + " · N" + r.from.id + " → N" + r.to.id, String(r.id))),
          );
          if (candidates.some((r) => String(r.id) === id)) run.value = id;
          form.hidden = !candidates.length;
          setEnds();
        }
        table(tab === 4 ? compactLengths(data) : data);
        content = registerCsv(data, info);
        status.textContent = [
          "",
          "Pipe groups only. Select a spool in Drawing to inspect its sheet.",
          "Review quantities before purchasing.",
          "Confirm joint types and welds against the detail design.",
          "Lengths in mm. Net requires two sourced deductions. Review only.",
          named()
            ? "Entered welds only. Nodes and splits add none. This is not fabrication approval."
            : "Select a numbered line to record welds.",
          "Blank quantities are excluded. Flanges can also appear in Materials. Count them once.",
        ][tab];
      }
      status.textContent += "   Operating · " + info.check + "   /   Design · " + info.designCheck;
      if (tab === 0) {
        const label = [info.title, info.spool, scope.rows.length + " runs", draft ? "Unsaved draft" : ""]
          .filter(Boolean).join(" · ");
        get("#ld-dxf-panel strong").textContent = label;
        ifc.show(scope.rows.map(row=>row.id),{
          scope: (lines.selectedIndex === 0 ? info.title : "Line " + info.title) + (info.spool ? " / Spool " + info.spool : ""),
          networkSha256, revision: revision.trim() || "not assigned", draft, warningCount,
        });
        dxf.disabled = saveDxf.disabled = false;
        saveDxf.onclick = () => {
          if (!valid()) {
            render();
            return;
          }
          try {
            const data = lineDxf(scope, info);
            const name = ["axes", info.title, info.spool, draft ? "draft" : "", networkSha256.slice(0, 8)]
              .filter(Boolean).join("-").replace(/[^a-zA-Z0-9_.-]+/g, "-");
            download(name + ".dxf", data, "application/dxf");
          } catch (e) {
            error(e);
          }
        };
      }
      save.disabled = false;
      save.textContent = tab ? "Export CSV" : "Save SVG";
      save.onclick = () => {
        if (!valid()) {
          render();
          return;
        }
        download(
          file + (tab ? ".csv" : ".svg"),
          content,
          tab ? "text/csv;charset=utf-8" : "image/svg+xml;charset=utf-8",
        );
      };
    } catch (e) {
      pane.replaceChildren();
      save.disabled = pack.disabled = apply.disabled = true;
      prev.disabled = next.disabled = true;
      // Keep an outdated register readable, so it can be checked before the plan is reset.
      if (obsolete && tab === 5 && saved?.welds) {
        pane.append("Previous register for reference. Its locations need review.");
        table([
          WELD_HEADER.slice(0, 6).filter((h) => h !== "Tag"),
          ...saved.welds.map((w) => [
            w.id,
            "N" + w.node,
            w.place === "shop" ? "Shop" : "Field",
            w.detail,
            w.source,
          ]),
        ]);
      }
      error(e);
    }
  };
  const lock = (pending: boolean) => {
    editing = pending;
    cancel.hidden = weldCancel.hidden = !pending;
    entry.disabled = pending;
    lines.disabled = spools.disabled = run.disabled = input.disabled = reset.disabled = pending;
    for (const b of tabs) b.disabled = pending;
    if (pending) {
      ifc.reset(true);
      remove.disabled = weldRemove.disabled = dxf.disabled = saveDxf.disabled = save.disabled = pack.disabled = apply.disabled = true;
      status.classList.remove("error");
      status.textContent =
        tab === 5
          ? "Set this weld with its node, location, detail and source, or cancel this edit."
          : "Set both deductions and record their source, or cancel this edit.";
    }
  };
  form.oninput = (e) => {
    if (e.target !== run) lock(true);
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const row = scopes[lines.selectedIndex].schedule.rows.find((r) => r.id === Number(run.value));
    const a = {
      run: Number(run.value),
      fromMm: from.valueAsNumber,
      toMm: to.valueAsNumber,
      source: source.value.trim(),
    };
    if (!a.source || ![a.fromMm, a.toMm].every((v) => Number.isFinite(v) && v >= 0))
      return error("Enter two non-negative deductions and a source.");
    if (!row?.straightM || a.fromMm + a.toMm >= row.straightM * 1000)
      return error("Deductions must leave a positive straight length.");
    allowances = [...allowances.filter((v) => v.run !== a.run), a].sort((a, b) => a.run - b.run);
    lock(false);
    render();
  };
  cancel.onclick = () => {
    lock(false);
    render();
  };
  remove.onclick = () => {
    allowances = allowances.filter((a) => a.run !== Number(run.value));
    render();
  };
  run.onchange = setEnds;
  weldForm.oninput = (e) => {
    if (e.target !== entry) lock(true);
  };
  weldForm.onsubmit = (e) => {
    e.preventDefault();
    const record = {
      id: weldId.value,
      node: weldNode.value ? Number(weldNode.value) : undefined,
      place: weldPlace.value,
      detail: weldDetail.value,
      source: weldSource.value,
    };
    try {
      const { number, schedule } = scopes[lines.selectedIndex];
      const at = welds.findIndex((w) => w.id === entry.value);
      const next = readWelds(at < 0 ? [...welds, record] : welds.map((w, i) => (i === at ? record : w)), number);
      // Allow one bad imported location to be repaired at a time.
      const changed = next[at < 0 ? next.length - 1 : at];
      checkWelds(schedule, [changed]);
      const other = net.linePlans?.find(
        (p) =>
          p.line !== number &&
          p.welds?.some((w) => w.node === changed.node && w.id.toUpperCase() === changed.id.toUpperCase()),
      );
      if (other)
        throw Error("Weld " + changed.id + " at N" + changed.node + " is already recorded on " + other.line + ".");
      welds = next;
    } catch (e) {
      return error(e);
    }
    entry.value = "";
    lock(false);
    render();
  };
  weldCancel.onclick = () => {
    lock(false);
    render();
  };
  weldRemove.onclick = () => {
    welds = welds.filter((w) => w.id !== entry.value);
    render();
  };
  entry.onchange = setWeld;
  reset.onclick = () => {
    input.value = "";
    allowances = [];
    welds = [];
    obsolete = false;
    render(true);
  };
  loadPlan();
  tabs.forEach(
    (btn, i) =>
      (btn.onclick = () => {
        tab = i;
        page = 0;
        tabs.forEach((el, j) => {
          el.classList.toggle("active", i === j);
          el.setAttribute("aria-pressed", String(i === j));
        });
        render();
      }),
  );
  const namedPrevious = () => Number(lastLine) > 0 && !!scopes[Number(lastLine)].number;
  lines.onchange = () => {
    page = 0;
    if (
      ((draft && !obsolete) || editing) &&
      namedPrevious() &&
      !window.confirm("Discard unapplied changes to this line plan?")
    ) {
      lines.value = lastLine;
      return;
    }
    loadPlan();
    render(true);
  };
  input.oninput = () => {
    page = 0;
    render(true);
  };
  spools.onchange = () => {
    page = 0;
    render();
  };
  detail.onclick = () => {
    detailed = !detailed;
    page = 0;
    render();
  };
  get("[data-flip]").onclick = () => {
    flip = !flip;
    render();
  };
  prev.onclick = () => {
    page--;
    render();
  };
  next.onclick = () => {
    page++;
    render();
  };
  const canClose = () =>
    !(editing || (draft && named() && !obsolete)) || window.confirm("Discard unapplied changes to this line plan?");
  get(".icon-close").onclick = () => {
    if (canClose()) d.close();
  };
  d.oncancel = (e) => {
    if (!canClose()) e.preventDefault();
  };
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  render();
}
