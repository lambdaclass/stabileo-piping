import { lineGroups, type LineSchedule, type ScheduleRow } from "./line-schedule.ts";
import type { LineSpec } from "./line-spec.ts";

// A selection spans pages, but never survives a change of filter or line.
export function lineAssignments(
  host: HTMLElement,
  refresh: () => void,
  apply: (ids: Set<number>, spec: LineSpec | null) => void,
  exportList: () => void,
  isolate: (line: LineSchedule) => void,
  exportOne: (line: LineSchedule) => void,
) {
  host.innerHTML = `<div class="ls-tools">
    <label>Line <select aria-label="Show line"></select></label>
    <span class="ls-detail"></span>
    <button type="button" class="btn btn-xs" data-isolate hidden>Isolate line in 3D</button>
    <button type="button" class="btn btn-xs" data-one hidden>Export line CSV</button>
    <button type="button" class="btn btn-xs" data-assign>Select runs</button>
    <button type="button" class="btn btn-xs" data-list>Export line list</button>
    </div>
    <div class="ls-assignment" hidden>
      <label><input type="checkbox" data-all> <span>All matching</span></label>
      <label>Line number <input name="line-number" list="ls-known" placeholder="CW-101" maxlength="64"></label>
      <datalist id="ls-known"></datalist>
      <label>Service <input name="service" placeholder="Cooling water" maxlength="100"></label>
      <label>Piping class <input name="piping-class" placeholder="A1" maxlength="64"></label>
      <button type="button" class="btn btn-xs btn-primary" data-set>Assign</button>
      <button type="button" class="btn btn-xs" data-remove>Unassign</button>
      <small>Drawing labels only. Piping class does not change materials or calculation settings.</small>
    </div>`;
  const field = (q: string) => host.querySelector<HTMLInputElement>(q)!;
  const button = (q: string) => host.querySelector<HTMLButtonElement>(q)!;
  const select = host.querySelector("select")!,
    panel = host.querySelector<HTMLElement>(".ls-assignment")!;
  const number = field("[name=line-number]"),
    service = field("[name=service]"),
    pipingClass = field("[name=piping-class]");
  const all = field("[data-all]"),
    known = host.querySelector("datalist")!;
  const mode = button("[data-assign]"),
    set = button("[data-set]"),
    remove = button("[data-remove]"),
    list = button("[data-list]");
  let groups: ReturnType<typeof lineGroups> = [],
    matches: ScheduleRow[] = [];
  const selected = new Set<number>();
  const focus = button("[data-isolate]"),
    one = button("[data-one]");
  const activeGroup = () => groups.find((g) => ":" + g.number === select.value);
  focus.onclick = () => {
    const g = activeGroup();
    if (g?.spec) isolate(g.schedule);
  };
  one.onclick = () => {
    const g = activeGroup();
    if (g?.spec) exportOne(g.schedule);
  };
  function fields(spec?: LineSpec) {
    number.value = spec?.number ?? "";
    service.value = spec?.service ?? "";
    pipingClass.value = spec?.pipingClass ?? "";
  }
  function update() {
    all.disabled = !matches.length;
    all.checked = !!matches.length && selected.size === matches.length;
    all.indeterminate = !!selected.size && !all.checked;
    set.disabled = !selected.size;
    set.textContent = selected.size ? "Assign " + selected.size : "Assign";
    remove.disabled = !matches.some((r) => selected.has(r.id) && r.lineSpec);
    host.querySelector(".ls-assignment span")!.textContent = "All " + matches.length + " matching";
  }
  function clear() {
    selected.clear();
    update();
  }
  function toggle(open: boolean) {
    clear();
    panel.hidden = !open;
    mode.textContent = open ? "Done selecting" : "Select runs";
    mode.setAttribute("aria-pressed", String(open));
    fields(groups.find((g) => g.number === select.value.slice(1))?.spec);
  }
  mode.onclick = () => {
    toggle(panel.hidden);
    refresh();
  };
  select.onchange = () => {
    toggle(false);
    refresh();
  };
  number.oninput = () => {
    const known = groups.find((g) => g.number === number.value.trim())?.spec;
    if (known) fields(known);
  };
  all.onchange = () => {
    selected.clear();
    if (all.checked) for (const row of matches) selected.add(row.id);
    refresh();
  };
  set.onclick = () =>
    apply(selected, { number: number.value, service: service.value, pipingClass: pipingClass.value });
  remove.onclick = () => apply(selected, null);
  list.onclick = exportList;
  return {
    clear,
    selectGroup(ids: Set<number>) {
      toggle(true);
      for (const r of matches) if (ids.has(r.id)) selected.add(r.id);
      const numbers = new Set(matches.filter((r) => selected.has(r.id)).map((r) => r.lineSpec?.number));
      if (numbers.size === 1) fields(groups.find((g) => numbers.has(g.number))?.spec);
      refresh();
    },
    reset() {
      toggle(false);
      select.value = "";
    },
    lock(disabled: boolean) {
      focus.disabled = one.disabled = disabled;
      list.disabled = disabled || !groups.some((g) => g.number);
    },
    scope(schedule: LineSchedule) {
      const current = select.value;
      groups = lineGroups(schedule);
      select.replaceChildren(new Option("All runs · " + schedule.rows.length, ""));
      known.replaceChildren();
      for (const group of groups) {
        if (group.number) known.append(new Option(group.number, group.number));
        select.add(
          new Option((group.number || "Unassigned") + " · " + group.schedule.rows.length, ":" + group.number),
        );
      }
      select.value = current;
      if (select.selectedIndex < 0) select.selectedIndex = 0;
      const active = activeGroup();
      focus.hidden = one.hidden = !active?.spec;
      const unassigned = groups.find((g) => !g.number)?.schedule.rows.length ?? 0;
      const count = known.options.length;
      const detail = host.querySelector<HTMLElement>(".ls-detail")!;
      detail.textContent = active?.spec
        ? [
            active.spec.service || "Service unspecified",
            active.spec.pipingClass ? "Class " + active.spec.pipingClass : "Class unspecified",
          ].join(" · ")
        : (count ? count + (count === 1 ? " line" : " lines") + " · " : "") +
          unassigned +
          (unassigned === 1 ? " unassigned run" : " unassigned runs");
      detail.title = detail.textContent;
      return active?.schedule ?? schedule;
    },
    mark(body: HTMLElement, rows: ScheduleRow[]) {
      matches = rows;
      update();
      if (panel.hidden) return;
      for (const tr of body.querySelectorAll<HTMLTableRowElement>("tr[data-run]")) {
        const id = Number(tr.dataset.run);
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = selected.has(id);
        box.setAttribute("aria-label", "Select E" + id);
        box.onchange = () => {
          if (box.checked) selected.add(id);
          else selected.delete(id);
          tr.dataset.picked = String(box.checked);
          update();
        };
        tr.dataset.picked = String(box.checked);
        tr.cells[0].prepend(box);
      }
    },
  };
}
