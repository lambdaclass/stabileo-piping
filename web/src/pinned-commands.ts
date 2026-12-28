export type WorkbenchAction = [label: string, target: HTMLButtonElement, hint: string];
const key = "piping.pinned-commands.v1";
const results = new Set(["btn-pump-loads","btn-reactions","btn-motion","btn-envelope"]);
const button = (id: string) => document.getElementById(id) as HTMLButtonElement;

// Storage selects only known workbench actions. It never supplies a label,
// selector, shortcut or command body.
export function commandId(target: HTMLButtonElement): string {
  if (target.id) return target.id;
  for (const name of ["mode","finish","renderStyle","preset"]) {
    const value = target.dataset[name];
    if (value) return name + ":" + value;
  }
  return "";
}

export function available(target: HTMLButtonElement) {
  if (!target.isConnected || target.matches(":disabled") || target.getAttribute("aria-disabled")==="true") return false;
  const mode=target.dataset.mode;
  if (results.has(target.id) || (mode && mode!=="model" && mode!=="property"))
    return !document.getElementById("result-data")!.hidden;
  return true;
}

export function bindPins(actions: WorkbenchAction[], refresh: (target?: HTMLButtonElement) => void) {
  const known = new Map(actions.map(action => [commandId(action[1]),action]));
  known.delete("");
  const bar = document.getElementById("pinned-tools")!;
  const strip = document.getElementById("pin-strip")!;
  const status = document.getElementById("pin-status")!;
  const pin = button("pin-command"), earlier = button("pin-earlier"), later = button("pin-later");
  const query = document.getElementById("command-query") as HTMLInputElement;
  const list = document.getElementById("command-list")!;
  let order: string[] = [];
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(data)) order = Array.from(new Set(data.filter(id => known.has(id))));
  } catch { /* Start with the standard workspace. */ }

  const index = (target: HTMLButtonElement) => order.indexOf(commandId(target));
  let current: HTMLButtonElement | undefined;
  function select(target?: HTMLButtonElement) {
    current = target;
    const i = target ? index(target) : -1;
    pin.disabled = !target || !known.has(commandId(target));
    pin.textContent = i < 0 ? "Pin command" : "Unpin command";
    earlier.disabled = i <= 0;
    later.disabled = i < 0 || i === order.length-1;
    earlier.hidden = later.hidden = i < 0;
  }

  function sync() {
    for (const item of strip.querySelectorAll<HTMLButtonElement>("button")) {
      const target = known.get(item.dataset.pin!)![1];
      item.disabled = !available(target);
      const pressed=target.getAttribute("aria-pressed");
      if (pressed === null) item.removeAttribute("aria-pressed");
      else item.setAttribute("aria-pressed",pressed);
    }
    for (const row of list.querySelectorAll<HTMLButtonElement>("[data-command]")) {
      const action=known.get(row.dataset.command!);
      if (!action) continue;
      const [,target,hint]=action;
      row.disabled=!available(target);
      row.querySelector("small")!.textContent = (index(target)>=0 ? "Pinned · " : "") + (row.disabled ? "Unavailable" : hint);
    }
  }

  function draw() {
    strip.replaceChildren();
    bar.hidden = !order.length;
    for (const id of order) {
      const [label,target] = known.get(id)!;
      const item = document.createElement("button");
      item.type = "button";
      item.textContent = label;
      item.dataset.pin = id;
      item.title = label;
      item.onclick = () => {
        if (available(target) && !document.querySelector("dialog[open],.modal-backdrop:not([hidden])")) target.click();
      };
      strip.append(item);
    }
    sync();
  }

  function change(step: -1 | 0 | 1) {
    if (!current) return;
    const id=commandId(current);
    if (!known.has(id)) return;
    const i=index(current);
    if (!step) {
      if (i < 0) order.push(id); else order.splice(i,1);
    } else {
      if (i<0 || i+step<0 || i+step>=order.length) return;
      order.splice(i,1);
      order.splice(i+step,0,id);
    }
    draw();
    const rank = order.indexOf(id);
    status.textContent = known.get(id)![0] + (rank < 0 ? " removed" : " · " + (rank+1) + " of " + order.length);
    try { localStorage.setItem(key,JSON.stringify(order)); }
    catch { status.textContent += " · This tab only"; }
    refresh(current);
    query.focus();
    strip.querySelectorAll("button")[rank]?.scrollIntoView({block:"nearest",inline:"nearest"});
  }

  pin.onclick=()=>change(0);
  earlier.onclick=()=>change(-1);
  later.onclick=()=>change(1);
  button("edit-pins").onclick=()=>button("open-commands").click();
  const observer = new MutationObserver(sync);
  for (const [,target] of actions)
    observer.observe(target, {attributes:true,attributeFilter:["disabled","aria-disabled","aria-pressed"]});
  observer.observe(document.getElementById("result-data")!, {attributes:true,attributeFilter:["hidden"]});
  draw();
  return {
    select, sync, change,
    ordered: () => [...order.map(id=>known.get(id)!),...actions.filter(([,target])=>index(target)<0)],
  };
}
