import { sheetHistory } from "./sheet-history.ts";
import { pasteDecimalControl } from "./sheet-decimal.ts";
import { geometryNotice } from "./worksheet-geometry.ts";
import { entryBar, type ElementEntry } from "./element-endpoints.ts";
import { bindNodeRecovery, type draftStore } from "./node-recovery.ts";
import { NodeDraft, nodeCells, nodeColumns, nodeWorksheet, supportChoices, supportColumn } from "./node-sheet.ts";
import { parseSheetPaste, pipeRange, type PipeRange } from "./pipe-sheet.ts";
import type { PipingNetwork } from "./types.ts";
import "./node-sheet.css";

type Cell = [number, number];
const pageSize = 60, previewSize = 40;

export function nodeSheet(net: PipingNetwork, current: () => boolean, apply: (next: PipingNetwork) => Promise<boolean>,
    store?: ReturnType<typeof draftStore>, geometryOnly = false, entry?: ElementEntry) {
  const sheet = nodeWorksheet(net);
  const dialog = document.createElement("dialog");
  dialog.id = "node-sheet";
  dialog.className = "modal-card";
  dialog.setAttribute("aria-labelledby", "node-sheet-title");
  dialog.innerHTML = `<header class="modal-head">
      <h2 id="node-sheet-title">Node &amp; support worksheet</h2>
      <button class="icon-close" aria-label="Close worksheet">×</button>
    </header>
    <div class="node-recovery" hidden>
      <span></span>
      <div hidden><button class="btn btn-sm btn-primary" data-action="recover">Review draft</button>
        <button class="btn btn-sm" data-action="discard">Discard draft</button></div>
    </div>
    <section>
      <input type="search" aria-label="Filter nodes" placeholder="Filter by tag, N# or support">
      <button class="btn btn-xs" data-action="fill-range">Fill range</button>
      <button class="btn btn-xs" data-action="fill" title="Fill through the last matching node on all pages">Fill column down</button>
      <button class="btn btn-xs" data-action="undo">Undo edit</button>
      <button class="btn btn-xs" data-action="redo">Redo edit</button>
      ${pasteDecimalControl}
      <span></span><button class="btn btn-xs" data-action="prev">Previous</button><button class="btn btn-xs" data-action="next">Next</button>
    </section>
    <p>Paste tab-separated cells in the units shown, without headers, node IDs or thousands separators. Type and review with decimal points. Shift+click or Shift+arrows selects a range. Fill range copies the top row down.</p>
    <datalist id="node-sheet-types">${supportChoices.map(kind => '<option value="' + kind + '"></option>').join("")}</datalist>
    <div class="sheet-selection" aria-live="polite"></div>
    <div class="sheet-scroll"><table aria-label="Node coordinates and supports">
      <thead><tr><th>Node</th>${nodeColumns.map(name => "<th>" + name + "</th>").join("")}</tr></thead><tbody></tbody>
    </table></div>
    <details class="sheet-preview" hidden><summary></summary>
      <div class="node-changes"></div>
      <div class="node-pages"><button class="btn btn-xs" data-action="earlier">Earlier changes</button><span></span>
        <button class="btn btn-xs" data-action="more">More changes</button></div>
    </details>
    <p class="node-help">Support types · ${supportChoices.join(", ")}. A type change can add defaults or clear fields. Review all changes before applying.</p>
    <footer><strong role="status"></strong>
      <button class="btn btn-sm" data-action="cancel">Cancel</button>
      <button class="btn btn-sm btn-primary" data-action="apply" disabled>Apply &amp; solve</button>
    </footer>`;
  const get = (s: string) => dialog.querySelector<HTMLElement>(s)!;
  const decimal = dialog.querySelector<HTMLSelectElement>("[data-paste-decimal]")!;
  const button = (s: string) => dialog.querySelector<HTMLButtonElement>('[data-action="' + s + '"]')!;
  const filter = dialog.querySelector("input")!, body = dialog.querySelector("tbody")!;
  const preview = dialog.querySelector("details")!, scroll = get(".sheet-scroll"), status = get("strong");
  const undo = button("undo"), commit = button("apply");
  if (geometryOnly) geometryNotice(dialog, commit);
  let rows = net.nodes, page = 0, previewPage = 0;
  let anchor: Cell | undefined, active: Cell | undefined;
  let draft = new NodeDraft(), review = sheet.preview(draft);
  let editing: HTMLInputElement | undefined;
  const selected = () => anchor && active ? pipeRange(...anchor, ...active) : undefined;
  const inputs = (i: number) => body.rows[i % pageSize].querySelectorAll("input");

  function show(message?: string) {
    const first = review.failures.entries().next().value;
    const issue = message || (first && "N" + first[0] + " · " + first[1].values().next().value);
    status.textContent = issue || (review.changes.size ? "All changes apply together, including filtered and hidden rows." :
      "Filters match original values. Node IDs stay fixed.");
    status.dataset.error = String(!!issue);
    commit.disabled = !!issue || !review.changes.size;
  }

  function renderPreview(resetScroll = true) {
    const { changes, failures, moves } = review;
    const ids = [...failures.keys(), ...Array.from(changes.keys()).filter(id => !failures.has(id))];
    preview.hidden = !ids.length;
    if (preview.hidden) return;
    const n = ids.length, first = previewPage * previewSize;
    preview.dataset.invalid = String(!!failures.size);
    get("summary").textContent = "Draft preview  ·  " + n + (n === 1 ? " node" : " nodes") + " across all pages and filters  ·  " +
      (failures.size ? failures.size + " to correct" : "No cell errors") +
      (moves.length ? " · Pump centres moving: " + moves.length : "");
    get(".node-pages").hidden = n <= previewSize;
    get(".node-pages span").textContent = (first + 1) + "–" + Math.min(first + previewSize, n) + " / " + n;
    button("earlier").disabled = !first;
    button("more").disabled = first + previewSize >= n;
    const list = get(".node-changes");
    list.replaceChildren();
    for (const id of ids.slice(first, first + previewSize)) {
      const before = nodeCells(sheet.byId.get(id)!), errors = failures.get(id);
      const after = errors ? draft.get(id)! : nodeCells(changes.get(id)!);
      const row = document.createElement("button");
      row.type = "button";
      row.dataset.invalid = String(!!errors);
      row.textContent = "N" + id;
      const fields = document.createElement("span");
      let column = after.findIndex((value, j) => value !== before[j]);
      after.forEach((value, j) => {
        if (value === before[j] && !errors?.has(j)) return;
        const field = document.createElement("span"), changed = document.createElement("b");
        field.textContent = nodeColumns[j] + "  " + (before[j] || "—") + " → ";
        changed.textContent = value || "—";
        if (errors?.has(j)) changed.dataset.invalid = "true";
        field.append(changed);
        fields.append(field);
      });
      const from = sheet.byId.get(id)!.support, to = changes.get(id)?.support;
      if (!errors && (from.kind === "guide" || from.kind === "lineStop") &&
          (to?.kind === "lineStop" || to?.kind === "guide") && to.kind !== from.kind) {
        const gap = document.createElement("span");
        const direction = to.kind === "guide" ? "axial → lateral" : "lateral → axial";
        gap.textContent = "Gap direction " + direction + " · " + after[supportColumn + 1] + " mm";
        fields.append(gap);
      }
      if (!errors) for (const move of moves) if (id === move.from) {
        const centre = document.createElement("span");
        const point = (v: number[]) => "(" + v.map(x => +x.toPrecision(10)).join(", ") + ")";
        centre.textContent = "Pump E" + move.id + " centre · m  " + point(move.before) + " → " + point(move.after);
        fields.append(centre);
      }
      row.append(fields);
      if (errors) {
        column = errors.keys().next().value!;
        const reason = document.createElement("span");
        reason.textContent = Array.from(new Set(errors.values())).join(" ");
        row.append(reason);
      }
      row.onclick = () => {
        if (!rows.some(n => n.id === id)) { filter.value = ""; rows = net.nodes; }
        const i = rows.findIndex(n => n.id === id);
        navigate(Math.floor(i / pageSize));
        focus(i, column);
      };
      list.append(row);
    }
    if (resetScroll) list.scrollTop = 0;
  }

  function highlight() {
    const range = selected();
    button("fill-range").disabled = !range || range.top === range.bottom;
    button("fill").disabled = !range || range.left !== range.right || range.top !== range.bottom || range.bottom === rows.length - 1;
    const selection = get(".sheet-selection");
    selection.textContent = rows.length ? "Global coordinates · Z up" : "No matching nodes. Clear the filter to see all nodes.";
    if (range) {
      const { top, left, bottom, right } = range;
      const reason = sheet.locks.get(rows[active![0]].id);
      selection.textContent = "N" + rows[top].id + (top === bottom ? "" : " → N" + rows[bottom].id) + "  ·  " +
        nodeColumns[left] + (left === right ? "" : " → " + nodeColumns[right]) + "  ·  " + (bottom - top + 1) + " × " + (right - left + 1) +
        (reason ? "  ·  Type locked · " + reason : "");
    }
    for (const tr of body.rows) {
      const i = page * pageSize + tr.sectionRowIndex;
      inputs(i).forEach((input, j) => input.toggleAttribute("data-selected",
        !!range && i >= range.top && i <= range.bottom && j >= range.left && j <= range.right));
    }
  }

  function focus(i: number, j: number, extend = false) {
    if (!rows[i] || !nodeColumns[j]) return;
    const start = anchor;
    if (Math.floor(i / pageSize) !== page) navigate(Math.floor(i / pageSize));
    const input = inputs(i)[j];
    input.focus();
    input.scrollIntoView({ block: "nearest", inline: "nearest" });
    anchor = extend && start ? start : [i, j];
    active = [i, j];
    highlight();
  }

  function refresh() {
    for (const tr of body.rows) {
      const i = page * pageSize + tr.sectionRowIndex, node = rows[i], id = node.id;
      const base = nodeCells(node), values = draft.get(id) ?? base, errors = review.failures.get(id);
      tr.dataset.invalid = String(!!errors);
      inputs(i).forEach((input, j) => {
        if (input.value !== values[j]) input.value = values[j];
        input.dataset.change = String(values[j] !== base[j]);
        input.setAttribute("aria-invalid", String(!!errors?.has(j)));
        input.title = errors?.get(j) ?? (input.readOnly ? sheet.locks.get(id) + ". Support type is locked." : "");
      });
    }
    highlight();
    show();
  }

  function update(next: NodeDraft, remember: boolean, target?: PipeRange) {
    if (remember) rememberDraft();
    draft = next;
    review = sheet.preview(draft);
    recovery.changed(draft);
    previewPage = 0;
    if (preview.hidden || target) preview.open = true;
    // Resetting scrollTop can force style and layout. Finish updating the
    // destination page before scrolling either list, in this same event.
    renderPreview(false);
    // A paste or fill can end on another page. Focus builds that page,
    // so avoid repainting the grid that is about to be discarded.
    if (!target || Math.floor(target.bottom / pageSize) === page) refresh();
    if (target) focus(target.bottom, target.right, true);
    if (!preview.hidden) get(".node-changes").scrollTop = 0;
  }

  function block(target: PipeRange, text?: string) {
    try {
      const { range, data } = text === undefined ? { range: target, data: undefined } : parseSheetPaste(target, text, {sheet:"node",decimal:decimal.value});
      const next = sheet.write(rows, draft, range, data);
      anchor = [range.top, range.left];
      active = [range.bottom, range.right];
      update(next, true, range);
    } catch (e) { show(e instanceof Error ? e.message : String(e)); }
  }

  function navigate(p: number) {
    page = p;
    for (const button of dialog.querySelectorAll<HTMLButtonElement>("[data-endpoint]")) {
      button.setAttribute("aria-pressed", String(rows.length === 1 && String(rows[0].id) === button.dataset.endpoint));
    }
    anchor = active = undefined;
    body.replaceChildren();
    const first = page * pageSize;
    get("section span").textContent = (rows.length ? first + 1 : 0) + "–" + Math.min(rows.length, first + pageSize) + " / " + rows.length;
    button("prev").disabled = !page;
    button("next").disabled = first + pageSize >= rows.length;
    rows.slice(first, first + pageSize).forEach((node, index) => {
      const i = first + index, tr = body.insertRow();
      tr.insertCell().textContent = "N" + node.id;
      nodeColumns.forEach((name, j) => {
        const input = document.createElement("input");
        input.setAttribute("aria-label", "N" + node.id + " " + name);
        input.spellcheck = false;
        if (j === supportColumn) {
          input.readOnly = sheet.locks.has(node.id);
          if (!input.readOnly) input.setAttribute("list", "node-sheet-types");
        } else if (j > 0) input.inputMode = "decimal";
        if (j > supportColumn) input.placeholder = "—";
        input.onfocus = () => { anchor = active = [i, j]; highlight(); input.select(); };
        input.onblur = () => { editing = undefined; };
        input.onmousedown = e => {
          if (e.shiftKey && anchor) { e.preventDefault(); focus(i, j, true); }
          else if (input === document.activeElement) { anchor = active = [i, j]; highlight(); }
        };
        input.oninput = () => {
          anchor = active = [i, j];
          update(sheet.write(rows, draft, pipeRange(i, j), [[input.value]]), editing !== input);
          editing = input;
        };
        input.onpaste = e => {
          e.preventDefault();
          const text = e.clipboardData?.getData("text/plain");
          if (!text) return show("Paste plain text from a spreadsheet.");
          editing = undefined;
          const range = active?.[0] === i && active[1] === j ? selected() : undefined;
          block(range ?? pipeRange(i, j), text);
        };
        input.onkeydown = e => {
          if (e.isComposing) return;
          if (e.key === "Tab") {
            const cell = i * nodeColumns.length + j + (e.shiftKey ? -1 : 1);
            if (cell < 0 || cell >= rows.length * nodeColumns.length) return;
            e.preventDefault();
            focus(Math.floor(cell / nodeColumns.length), cell % nodeColumns.length);
          } else if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            focus(i + (e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey) ? -1 : 1), j, e.shiftKey && e.key !== "Enter");
          } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && (e.shiftKey || !editing)) {
            e.preventDefault();
            focus(i, j + (e.key === "ArrowLeft" ? -1 : 1), e.shiftKey);
          }
        };
        tr.insertCell().append(input);
      });
    });
    refresh();
    scroll.scrollTop = 0;
  }

  function filterNodes() {
    const q = filter.value.trim().toLowerCase();
    if (!q) rows = net.nodes;
    else if (/^n\d+$/.test(q)) {
      const node = sheet.byId.get(Number(q.slice(1)));
      rows = node && q === "n" + node.id ? [node] : [];
    } else rows = net.nodes.filter(node =>
      [node.name, node.support.kind, nodeCells(node)[supportColumn]].some(value => value?.toLowerCase().includes(q)));
    navigate(0);
  }
  filter.oninput = filterNodes;
  button("next").onclick = () => navigate(page + 1);
  button("prev").onclick = () => navigate(page - 1);
  button("earlier").onclick = () => { previewPage--; renderPreview(); };
  button("more").onclick = () => { previewPage++; renderPreview(); };
  button("fill-range").onclick = () => { const range = selected(); if (range) block(range); };
  button("fill").onclick = () => { if (active) block(pipeRange(...active, rows.length - 1, active[1])); };
  const rememberDraft = sheetHistory(dialog, undo, button("redo"), () => draft, next => {
    editing = undefined;
    // Keyboard history keeps focus in the existing cell. Start the next
    // Shift selection there, even when undo collapsed a pasted range.
    const cell = document.activeElement;
    if (active && inputs(active[0])[active[1]] !== cell) active = undefined;
    anchor = active;
    update(next, false);
    if (active && cell instanceof HTMLInputElement) cell.select();
  });
  get(".icon-close").onclick = button("cancel").onclick = () => recovery.close();
  dialog.onclose = () => dialog.remove();
  commit.onclick = async () => {
    try {
      if (!current()) throw Error("Model changed. Reopen the worksheet.");
      recovery.flush();
      if (await apply(sheet.apply(draft))) recovery.close();
      else show();
    } catch (e) {
      show(e instanceof Error ? e.message : String(e));
    }
  };
  if (entry) {
    filter.value = "N" + entry.edge[entry.end];
    get(".node-recovery").after(entryBar(net, entry, id => {
      filter.value = "N" + id;
      filterNodes();
      focus(0, supportColumn);
    }));
  }
  filterNodes();
  document.body.append(dialog);
  dialog.showModal();
  const recovery = bindNodeRecovery(dialog, sheet.byId, store, next => update(next, true));
  if (entry) {
    // An offered recovery can contain other nodes. Review the full draft
    // before starting a new edit or focusing either endpoint.
    const bar = get(".element-nodes");
    if (scroll.inert) {
      bar.remove();
      filter.value = "";
      filterNodes();
    } else focus(0, supportColumn);
  }
  return dialog;
}
