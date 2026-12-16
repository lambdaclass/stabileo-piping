type Panel = "project" | "properties";
type Dock = "drawing" | "split" | "table";
type Widths = Partial<Record<Panel, number>>;
interface Layout {
  widths: Widths;
  project: boolean;
  properties: boolean;
  pinned?: boolean;
  ribbon: boolean;
  dock: Dock;
  dockHeight?: number;
}
const element = (id: string) => document.getElementById(id)!;
const panels: Panel[] = ["project", "properties"];
const widthsKey = "piping.panel-widths.v1";
const savedKey = "piping.workspace.v1";
const limit = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const read = (key: string) => {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
};
function validWidths(value: Widths): Widths {
  const result: Widths = {};
  for (const panel of panels) if (Number.isFinite(value?.[panel])) result[panel] = value[panel];
  return result;
}

export function bindWorkbenchLayout(controls: {
  pinned: () => boolean;
  panels: (project: boolean, properties: boolean, pinned: boolean) => void;
  ribbon: (visible: boolean) => void;
  dock: (mode: Dock) => void;
  height: (value?: number) => void;
}) {
  const workspace = element("workspace");
  const menu = element("workspace-menu");
  const note = element("layout-note");
  const restore = element("layout-restore") as HTMLButtonElement;
  let widths = validWidths(read(widthsKey));
  let saved: Layout | null = read(savedKey);
  if (!saved || !["drawing","split","table"].includes(saved.dock) ||
    ![saved.project,saved.properties,saved.ribbon].every(v => typeof v === "boolean")) saved = null;
  restore.disabled = !saved;

  function persist() {
    try { localStorage.setItem(widthsKey, JSON.stringify(widths)); } catch { /* Session only */ }
  }
  function bounds(panel: Panel) {
    const left = panel === "project";
    // The two expanded panels together leave at least 660px for the drawing.
    const spare = Math.max(0, workspace.clientWidth - 1140);
    return left ? [196, Math.min(430, 212 + Math.floor(spare*.45))]
      : [268, Math.min(520, 268 + Math.floor(spare*.55))];
  }
  function sync() {
    for (const panel of panels) {
      const [min,max] = bounds(panel);
      const requested = widths[panel];
      const node = element(panel);
      const prop = "--"+panel+"-width";
      if (requested === undefined) node.style.removeProperty(prop);
      else node.style.setProperty(prop, limit(requested,min,max)+"px");
      const grip = element(panel+"-grip");
      grip.setAttribute("aria-valuemin",String(min));
      grip.setAttribute("aria-valuemax",String(max));
      grip.setAttribute("aria-valuenow",String(limit(node.offsetWidth,min,max)));
    }
  }
  for (const panel of panels) {
    const node = element(panel);
    const grip = element(panel+"-grip");
    const sign = panel === "project" ? 1 : -1;
    let drag: {id:number; x:number; width:number} | undefined;
    const resize = (value: number) => {
      const [min,max] = bounds(panel);
      widths[panel] = limit(Math.round(value), min, max);
      sync();
    };
    grip.onpointerdown = e => {
      if (drag || e.button !== 0) return;
      e.preventDefault();
      drag = {id:e.pointerId, x:e.clientX, width:node.offsetWidth};
      grip.setPointerCapture(e.pointerId);
      workspace.classList.add("resizing-side");
    };
    grip.onpointermove = e => {
      if (drag?.id === e.pointerId) resize(drag.width + sign*(e.clientX-drag.x));
    };
    grip.onlostpointercapture = () => {
      drag = undefined;
      workspace.classList.remove("resizing-side");
      persist();
    };
    grip.ondblclick = () => { delete widths[panel]; sync(); persist(); };
    grip.onkeydown = e => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight")
        resize(node.offsetWidth + (e.key === "ArrowLeft" ? -1 : 1)*sign*(e.shiftKey ? 32 : 8));
      else if (e.key === "Home") resize(-Infinity);
      else if (e.key === "End") resize(Infinity);
      else return;
      e.preventDefault();
      e.stopPropagation();
      persist();
    };
    new ResizeObserver(sync).observe(node);
  }
  window.addEventListener("resize",sync);
  sync();

  const apply = (layout: Layout) => {
    widths = validWidths(layout.widths);
    controls.ribbon(layout.ribbon);
    controls.panels(layout.project && innerWidth >= 1000, layout.properties && innerWidth >= 1140, layout.pinned === true);
    controls.dock(layout.dock);
    controls.height(Number.isFinite(layout.dockHeight) ? layout.dockHeight : undefined);
    sync();
    persist();
    menu.hidePopover();
  };
  element("layout-default").onclick = () => apply({widths:{},project:true,properties:true,ribbon:true,dock:"drawing"});
  element("layout-review").onclick = () => apply({widths:{},project:false,properties:true,ribbon:false,dock:"split"});
  element("layout-wide").onclick = () => apply({widths:{},project:true,properties:false,ribbon:false,dock:"drawing"});
  element("layout-save").onclick = () => {
    saved = {
      pinned: controls.pinned(), widths:{...widths}, project:!element("project").hidden, properties:!element("properties").hidden,
      ribbon:!element("ribbon").hidden, dock:workspace.dataset.layout as Dock,
      dockHeight:workspace.classList.contains("custom-height") ? parseFloat(workspace.style.getPropertyValue("--dock-height")) : undefined,
    };
    restore.disabled = false;
    try {
      localStorage.setItem(savedKey, JSON.stringify(saved));
      note.textContent = "Layout saved in this browser.";
    } catch { note.textContent = "Layout saved for this session only."; }
  };
  restore.onclick = () => { if (saved) apply(saved); };
  menu.addEventListener("beforetoggle", () => {
    const rect = element("layout-menu-button").getBoundingClientRect();
    menu.style.top = rect.bottom + 5 + "px";
    menu.style.right = Math.max(8,innerWidth-rect.right)+"px";
    note.textContent = "Drag a panel edge to resize. Double-click to reset.";
  });
}
