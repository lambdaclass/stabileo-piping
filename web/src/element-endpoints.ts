import type { PipingEdge, PipingNetwork } from "./types.ts";

type End = "from" | "to";
export interface ElementEntry {
  edge: PipingEdge;
  end: End;
}

const ends = ["from", "to"] as const;
const label = (end: End) => end === "from" ? "From" : "To";

/** The normal Tab sequence goes directly from the run identifier to ΔX.
 * Left and Right on the identifier reach the same actions as clicking the IDs. */
export function endpointCell(edge: PipingEdge, end: End) {
  const name = "E" + edge.id + " · " + label(end) + " N" + edge[end] + " · Edit node and support";
  return `<td><button type="button" class="run-end" data-end="${end}" data-node="${edge[end]}" tabindex="-1" title="${name}" aria-label="${name}" aria-haspopup="dialog">N${edge[end]}</button></td>`;
}

export function bindEndpoints(table: HTMLTableElement, open: (id: number, end: End, node: number) => void) {
  table.addEventListener("click", event => {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || !target.matches(".run-end")) return;
    event.stopPropagation();
    const end = target.dataset.end;
    if (end === "from" || end === "to") open(Number(target.closest("tr")?.dataset.selectEdge), end, Number(target.dataset.node));
  });
  table.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.closest(".row-select, .run-end")) return;
    const end = event.key === "ArrowLeft" ? "from" : event.key === "ArrowRight" ? "to" : undefined;
    if (!end) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) target.closest("tr")?.querySelector<HTMLButtonElement>('[data-end="' + end + '"]')?.click();
  });
}

/** Both ends refer to model nodes. List their other incident runs before any edit. */
export function entryBar(net: PipingNetwork, { edge }: ElementEntry, go: (id: number) => void) {
  const bar = document.createElement("div");
  bar.className = "element-nodes";
  const title = document.createElement("strong");
  title.textContent = "E" + edge.id;
  bar.append(title);
  for (const side of ends) {
    const node = edge[side];
    const other = net.edges.filter(e => e.id !== edge.id && (e.from === node || e.to === node));
    const group = document.createElement("div");
    const jump = document.createElement("button");
    jump.type = "button";
    jump.className = "btn btn-xs";
    jump.dataset.endpoint = String(node);
    jump.textContent = label(side) + " N" + node;
    jump.onclick = () => go(node);
    group.append(jump);
    if (other.length) {
      const list = other.slice(0, 5).map(e => "E" + e.id).join(", ");
      group.append("Shared with " + list + (other.length > 5 ? " and " + (other.length - 5) + " more" : ""));
    }
    bar.append(group);
  }
  return bar;
}
