import { contactDialog } from "./flange-contact.ts";
import { assembly } from "./flange-assembly.ts";
import {
  type FlangeBook,
  type Site,
  type Review,
  type Cut,
  classes,
  groups,
  key,
  peak,
  state,
} from "./flange-data.ts";
import type { ReviewMark } from "./review-overlay.ts";
import type { SelectionTarget } from "./types.ts";
import "./flange-panel.css";

import { flangeCsv, flangeReport, deltaLabel, scope } from "./flange-report.ts";
export type FlangeContext = {
  sites: Site[];
  network: unknown;
  selection: SelectionTarget;
  book: FlangeBook;
  project: string;
  download: (file: string, text: string, mime: string) => void;
  design: (cut: Cut) => void;
  focus: (site?: Site) => void;
  inspect: (site?: Site, cls?: string) => void;
};
const pc = (v: number) => (v * 100).toFixed(1) + "%";
export function flangePanel(
  root: HTMLElement,
  ctx: FlangeContext,
  locate: (id: number) => void,
  marks: (items: ReviewMark[]) => void,
) {
  const { sites, book, download } = ctx;
  const stale = book.bind(sites);
  const { specs } = book;
  const counts = new Map<number, number>();
  for (const s of sites) counts.set(s.nodeId, (counts.get(s.nodeId) ?? 0) + 1);
  let disposed = false;
  let dirty = false;
  const panel = document.createElement("div");
  panel.className = "flange-panel";
  panel.innerHTML = `
    <div class="fj-drawing"></div>
    <section>
      <div class="fj-head"><b></b><div><button class="btn btn-xs fj-all">Overview</button> <button class="btn btn-xs fj-focus">Locate</button></div></div>
      <select aria-label="Pipe end" class="fj-end"></select>
      <div class="fj-side-note"></div>
      <form>
        <div class="fj-params">
          <label>Class<select required aria-label="Flange class"><option value="">Select</option></select></label>
          <label>Group<select required aria-label="Material group"><option value="">Select</option></select></label>
          <label>G · mm<input aria-label="Gasket reaction diameter in mm" type="number" min="0.001" step="any" required placeholder="Enter"></label>
        </div>
        <div class="review-muted">G is the gasket reaction diameter. Confirm the joint specification before assigning.</div>
        <div class="fj-actions"><button class="btn btn-xs">Assign cut</button>
        <button type="button" class="btn btn-xs fj-clear">Remove</button>
        <button type="button" class="btn btn-xs fj-design">Bolt design ↗</button></div>
      </form>
    </section>
    <div class="fj-run"><div class="fj-count"></div><button class="btn btn-primary">Screen all</button></div>
    <div class="fj-message" role="status"></div>
    <div class="fj-result"></div>
    <button class="fc-open btn btn-xs" hidden>Contact map ↗</button>
    <div class="fj-exports">
      <button class="btn btn-xs fj-pin">Pin peaks</button>
      <button class="btn btn-xs fj-csv">CSV</button>
      <button class="btn btn-xs fj-html">Report HTML</button>
      <button class="btn btn-xs fj-json">JSON</button>
    </div>
    <div class="fj-list"></div>
    <footer>
      <div class="fj-actions"><button class="btn btn-xs fj-save">Save register</button>
      <button class="btn btn-xs fj-import">Load register…</button><input hidden type="file" accept=".json" class="fj-file"></div>
      <p>Assignments are session only. Save separately before reloading. Equipment connections are candidates only.</p>
      <details class="fj-notes"><summary>Solver notes</summary></details>
      <p class="fj-scope"></p>
    </footer>`;
  root.append(panel);
  const get = <T extends HTMLElement = HTMLElement>(s: string) => panel.querySelector<T>(s)!;
  const openContact = get<HTMLButtonElement>(".fc-open");
  let detail: ReturnType<typeof assembly> | undefined;
  try {
    detail = assembly(get(".fj-drawing"));
    get(".fj-forces button").after(openContact);
  } catch {
    get(".fj-drawing").hidden = true;
  }
  const end = get<HTMLSelectElement>(".fj-end");
  const [cls, group] = panel.querySelectorAll<HTMLSelectElement>("form select");
  const diameter = get<HTMLInputElement>("form input");
  get(".fj-scope").textContent = scope;
  const material = get(".fj-params label:nth-child(2)");
  material.title = "B16.5 material group. Check the actual flange material and grade.";
  group.title = material.title;
  const run = get<HTMLButtonElement>(".fj-run button");
  const msg = get(".fj-message");
  const result = get(".fj-result");
  const list = get(".fj-list");
  for (const site of sites)
    end.add(new Option("E" + site.edgeId + " / N" + site.nodeId + " · " + site.label, key(site)));
  for (const c of classes) cls.add(new Option(String(c), "class" + c));
  for (const g of groups) group.add(new Option(g, "group" + g.replace(".", "_")));
  let active = sites[0];
  let worker: Worker | undefined;
  let review: Review | undefined;
  const contact = contactDialog(download);
  openContact.onclick = () => {
    const row = review?.rows.find((r) => key(r.spec.location) === key(active));
    if (row && review && peak(row)) contact.open(active, row, review.networkFingerprint);
  };
  function clear() {
    contact.clear();
    worker?.terminate();
    worker = undefined;
    review = undefined;
    msg.textContent = "";
  }
  function paint() {
    const pending = sites.filter((s) => s.candidate && !specs.has(key(s))).length;
    const incomplete = review?.rows.filter((r) => r.issue).length ?? 0;
    get(".fj-count").textContent =
      specs.size +
      " assigned · " +
      pending +
      " pending" +
      (incomplete ? " · " + incomplete + " incomplete" : "");
    run.disabled = !specs.size || !!worker || dirty;
    get<HTMLButtonElement>(".fj-save").disabled = !specs.size || dirty;
    get<HTMLButtonElement>(".fj-design").disabled = dirty;
    get(".fj-exports").hidden = !review;
    get(".fj-pin").textContent = book.baseline ? "Clear pin" : "Pin peaks";
    const notes = get<HTMLDetailsElement>(".fj-notes");
    notes.hidden = !review?.warnings.length;
    notes.querySelector("summary")!.textContent = (review?.warnings.length ?? 0) + " solver notes";
    notes.querySelectorAll("p").forEach((p) => p.remove());
    for (const warning of review?.warnings ?? []) {
      const p = document.createElement("p");
      p.textContent = warning;
      notes.append(p);
    }
    run.textContent = worker ? "Solving…" : "Screen all";
    get<HTMLButtonElement>(".fj-clear").disabled = !specs.has(key(active));
    const rowMap = new Map(review?.rows.map((r) => [key(r.spec.location), r]));
    const row = rowMap.get(key(active));
    const top = peak(row);
    openContact.hidden = !top?.localBendingKnm;
    ctx.inspect(active, cls.value);
    detail?.update(active, cls.value, diameter.valueAsNumber, top);
    result.replaceChildren();
    if (row?.issue) result.textContent = row.issue;
    if (top && row) {
      result.innerHTML = `<div class="fj-head"><div><strong class="review-big"></strong><div></div></div><div>Kellogg / rating<br><b></b></div></div>
        <div class="fj-bar"><i></i></div><div class="fj-loads"></div><div class="fj-delta"></div>
        <details><summary></summary><div class="fj-cases"></div></details>`;
      result.dataset.high = String(top.ratio > 1);
      get(".fj-result strong").textContent = pc(top.ratio);
      get(".fj-result strong + div").textContent = state(top);
      get(".fj-result b").textContent =
        (top.totalKpa / 100).toFixed(2) + " / " + (top.ratingKpa / 100).toFixed(2) + " bar";
      get(".fj-result i").style.width = Math.min(100, 100 * top.ratio) + "%";
      get(".fj-loads").textContent =
        top.axialKn.toFixed(2) + " kN axial · " + top.bendingKnm.toFixed(2) + " kN·m bending";
      get(".fj-delta").textContent = deltaLabel(row, book.baseline);
      get(".fj-result summary").textContent =
        row.cases.length + " load cases · " + top.temperatureC + " °C at peak";
      for (const c of row.cases) {
        const line = document.createElement("div");
        const label = document.createElement("b");
        label.textContent = state(c) + " · " + pc(c.ratio);
        line.append(
          label,
          document.createElement("br"),
          (c.pressureKpa / 100).toFixed(2) +
            " bar g + " +
            (c.externalKpa / 100).toFixed(2) +
            " bar external · " +
            c.temperatureC +
            " °C",
          document.createElement("br"),
          c.axialKn.toFixed(2) + " kN · " + c.bendingKnm.toFixed(2) + " kN·m",
        );
        get(".fj-cases").append(line);
      }
    }
    list.replaceChildren();
    const badges = new Map<number, ReviewMark>();
    const visible = sites.filter((s) => s === active || s.candidate || specs.has(key(s)));
    const priority = (site: Site) => {
      const row = rowMap.get(key(site));
      return peak(row)?.ratio ?? (row?.issue ? -1 : -2);
    };
    visible.sort((a, b) => priority(b) - priority(a));
    for (const site of visible) {
      const item = rowMap.get(key(site)),
        reading = peak(item);
      const line = document.createElement("button");
      line.className = "review-row fj-row";
      line.setAttribute("aria-pressed", String(site === active));
      const badge = reading
        ? pc(reading.ratio)
        : item?.issue
          ? "Check data"
          : specs.has(key(site))
            ? "Ready"
            : "Pending";
      line.innerHTML = "<b></b><span></span><strong></strong>";
      line.children[0].textContent = "N" + site.nodeId + " / E" + site.edgeId;
      line.children[1].textContent = site.label;
      line.children[2].textContent = badge;
      line.dataset.level = reading
        ? reading.ratio > 1
          ? "over"
          : "under"
        : item?.issue
          ? "over"
          : "pending";
      line.onclick = () => choose(site, true);
      list.append(line);
      // Only one marker per node. The chosen cut wins, otherwise the largest recorded ratio.
      if (site === active || !badges.has(site.nodeId))
        badges.set(site.nodeId, {
          nodeId: site.nodeId,
          selected: site === active,
          flangeEquipment: site.equipment,
          label:
            "N" +
            site.nodeId +
            (counts.get(site.nodeId)! > 1 ? "/E" + site.edgeId : "") +
            (reading || item?.issue ? " " + badge : ""),
          tone:
            item?.issue || (reading && reading.ratio > 1)
              ? "open"
              : reading
                ? "screen"
                : site === active
                  ? "b"
                  : "pending",
        });
    }
    marks([...badges.values()].sort((a, b) => Number(b.selected) - Number(a.selected)));
  }
  function choose(site: Site, select = false) {
    if (dirty) msg.textContent = "";
    if (msg.textContent?.startsWith("Pick a pipe")) msg.textContent = "";
    dirty = false;
    active = site;
    get(".fj-side-note").textContent =
      counts.get(site.nodeId)! > 1
        ? "Multiple pipes at N" + site.nodeId + ". Confirm the side carrying the joint loads."
        : "";
    end.value = key(site);
    const spec = specs.get(key(site));
    get(".fj-head b").textContent = "DN " + site.dn + " · " + site.label;
    cls.value = spec?.flangeClass ?? "";
    group.value = spec?.materialGroup ?? "";
    diameter.value = spec ? String(spec.gasketDiameterMm) : "";
    paint();
    if (select) {
      locate(site.nodeId);
      ctx.focus(site);
    }
  }
  function follow(pick: SelectionTarget) {
    if (!pick || pick.kind === "obstacle") return;
    const match = sites.find((s) =>
      pick.kind === "node" ? s.nodeId === pick.id : s.edgeId === pick.id || s.equipment === pick.id,
    );
    if (match && (pick.kind !== "node" || active.nodeId !== pick.id)) choose(match);
    else if (!match) msg.textContent = "Pick a pipe, valve, pump or connected node.";
  }
  end.onchange = () => choose(sites[end.selectedIndex], true);
  get(".fj-focus").onclick = () => {
    locate(active.nodeId);
    ctx.focus(active);
  };
  get(".fj-all").onclick = () => ctx.focus();
  get(".fj-design").onclick = () => ctx.design(active);
  get<HTMLFormElement>("form").oninput = () => {
    if (!dirty) {
      clear();
      dirty = true;
      paint();
      msg.textContent = "Draft only · Assign cut to use these values.";
    } else {
      ctx.inspect(active, cls.value);
      detail?.update(active, cls.value, diameter.valueAsNumber);
    }
  };
  get<HTMLFormElement>("form").onsubmit = (e) => {
    e.preventDefault();
    clear();
    const { edgeId, nodeId } = active;
    specs.set(key(active), {
      location: { edgeId, nodeId },
      flangeClass: cls.value,
      materialGroup: group.value,
      gasketDiameterMm: diameter.valueAsNumber,
    });
    choose(active);
  };
  get(".fj-clear").onclick = () => {
    clear();
    specs.delete(key(active));
    choose(active);
  };
  get(".fj-pin").onclick = () => {
    book.baseline = book.baseline ? undefined : review;
    msg.textContent = book.baseline ? "Peaks pinned. Re-run after edits to compare the same cut IDs." : "";
    paint();
  };
  get(".fj-csv").onclick = () => {
    if (review) download("flange-cases.csv", flangeCsv(sites, review), "text/csv");
  };
  get(".fj-html").onclick = () => {
    if (review)
      download("flange-review.html", flangeReport(sites, review, ctx.project, book.baseline), "text/html");
  };
  get(".fj-json").onclick = () => {
    if (review)
      download(
        "flange-review.json",
        JSON.stringify({ scope, review, baseline: book.baseline }, null, 2),
        "application/json",
      );
  };
  get(".fj-save").onclick = () => download("flange-register.json", book.save(), "application/json");
  const file = get<HTMLInputElement>(".fj-file");
  get(".fj-import").onclick = () => file.click();
  let fileRead = 0;
  file.onchange = async () => {
    const f = file.files?.[0];
    file.value = "";
    if (!f) return;
    const read = ++fileRead;
    try {
      const text = await f.text();
      if (
        read !== fileRead ||
        disposed ||
        (specs.size && !confirm("Replace current flange assignments with " + f.name + "?"))
      )
        return;
      book.load(text);
      clear();
      choose(sites.find((s) => specs.has(key(s)))!);
      msg.textContent = "Loaded assignments. Check the cuts and screen again.";
    } catch (e) {
      if (!disposed && read === fileRead) msg.textContent = String(e);
    }
  };
  run.onclick = () => {
    clear();
    const task = new Worker(new URL("./flange-review.worker.ts", import.meta.url), { type: "module" });
    worker = task;
    paint();
    task.onmessage = ({ data }) => {
      if (worker !== task) return;
      clear();
      review = data.review;
      msg.textContent =
        data.error || (review?.warnings.length ? review.warnings.length + " solver notes · See below" : "");
      paint();
    };
    task.onerror = (e) => {
      if (worker === task) {
        clear();
        msg.textContent = e.message || "Review unavailable";
        paint();
      }
    };
    task.postMessage({ command: "reviewFlanges", network: ctx.network, flanges: [...specs.values()] });
  };
  choose(active);
  follow(ctx.selection);
  if (stale) msg.textContent = "Connected pipes changed. Assignments and pinned results were cleared.";
  return {
    follow,
    close() {
      disposed = true;
      ctx.inspect();
      clear();
      contact.dispose();
      detail?.dispose();
    },
  };
}
