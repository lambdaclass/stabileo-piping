import type { auditImport } from "./import-audit.ts";
import type { PipingNetwork } from "./types.ts";

type Run = ReturnType<typeof auditImport>["rows"][number];

/** IDs refer to the current model. Never match N10 to N100 or DN100. */
export function runQuery(input: string): (r: Run) => boolean {
  const term = input.trim().toLowerCase();
  const id = /^([ne])(\d+)$/.exec(term);
  if (id) {
    const key = Number(id[2]);
    return id[1] === "e" ? (r) => r.edgeId === key : (r) => r.from === key || r.to === key;
  }
  const pair = /^n?(\d+)\s*(->|→|>|-)\s*n?(\d+)$/.exec(term);
  if (pair) {
    const a = Number(pair[1]),
      b = Number(pair[3]);
    return (r) => (r.from === a && r.to === b) || (pair[2] === "-" && r.from === b && r.to === a);
  }
  const text = term.replace(/^"(.*)"$/, "$1");
  return (r) =>
    !text ||
    ["E" + r.edgeId, "N" + r.from + " → N" + r.to, "DN" + r.dn + " · " + r.schedule, r.name, r.material]
      .join(" ")
      .toLowerCase()
      .includes(text);
}

/** The preview follows the visible order. Locating a row is always explicit. */
export function runNavigator(
  root: HTMLElement,
  grid: HTMLElement,
  search: HTMLInputElement,
  net: PipingNetwork,
  locateNode?: (id: number) => void,
) {
  const nodes = new Map(net.nodes.map((n) => [n.id, n]));
  const previous = root.querySelector<HTMLButtonElement>("[data-prev]")!;
  const next = root.querySelector<HTMLButtonElement>("[data-next]")!;
  const label = root.querySelector<HTMLElement>("[data-position]")!;
  const detail = root.querySelector<HTMLElement>("[data-detail]")!;
  const locate = root.querySelector<HTMLButtonElement>("[data-locate]")!;
  let matches: Run[] = [];
  let index = 0;
  const body = grid.querySelector("tbody")!;

  function select(i: number, reveal = true) {
    if (!matches[i]) return;
    body.rows[index]?.removeAttribute("aria-current");
    index = i;
    const row = body.rows[i],
      run = matches[i];
    row.setAttribute("aria-current", "true");
    previous.disabled = i === 0;
    next.disabled = i === matches.length - 1;
    label.textContent = i + 1 + " of " + matches.length;
    locate.textContent = "Locate E" + run.edgeId;
    const from = nodes.get(run.from)!,
      to = nodes.get(run.to)!;
    detail.replaceChildren();
    for (const node of [from, to]) {
      if (node === to && from !== to) detail.append("→");
      const end = document.createElement("button");
      end.type = "button";
      end.textContent = "N" + node.id + " · " + node.support.kind;
      end.disabled = !locateNode;
      end.title = "Locate node N" + node.id + " in the model";
      end.onclick = () => locateNode?.(node.id);
      detail.append(end);
    }
    const delta = document.createElement("span");
    delta.textContent =
      to.position
        .map((v, j) => {
          const mm = 1000 * (v - from.position[j]);
          return "Δ" + "XYZ"[j] + " " + (Number.isFinite(mm) ? +mm.toFixed(3) : "—");
        })
        .join("   ") + " mm";
    detail.append(delta);
    if (reveal) {
      const rect = row.getBoundingClientRect(),
        frame = grid.getBoundingClientRect();
      const top = grid.querySelector("thead")!.getBoundingClientRect().height + frame.top + 1;
      if (rect.top < top) grid.scrollTop += rect.top - top;
      else if (rect.bottom > frame.bottom - 1) grid.scrollTop += rect.bottom - frame.bottom + 1;
    }
  }
  function jump() {
    if (matches[index]) body.rows[index].querySelector("button")?.click();
  }
  previous.onclick = () => select(index - 1);
  next.onclick = () => select(index + 1);
  locate.onclick = jump;
  search.onkeydown = (e) => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !matches.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Enter") jump();
      else select(index + (e.key === "ArrowDown" ? 1 : -1));
    }
  };
  body.onclick = (e) => {
    if (!(e.target instanceof Element) || e.target.closest("button")) return;
    const tr = e.target.closest("tr");
    if (tr) select(tr.sectionRowIndex);
  };
  return (visible: Run[]) => {
    matches = visible;
    grid.scrollTop = 0;
    root.hidden = !visible.length;
    detail.replaceChildren();
    select(0, false);
  };
}
