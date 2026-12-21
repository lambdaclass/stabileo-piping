import { components,type RackAction } from "./structure-exchange-actions.ts";

export function bindRackActions(root:HTMLElement, invalidate:()=>void) {
  const list=root.querySelector<HTMLElement>("[data-action-rows]")!;
  const count=root.querySelector<HTMLElement>("[data-action-count]")!;
  const changed=()=>{
    const n=list.childElementCount;
    count.textContent=n ? " · "+n+" "+(n===1?"row":"rows")+" · Coupled solves only" : "";
    invalidate();
  };
  list.oninput=changed;
  root.querySelector<HTMLButtonElement>("[data-add-action]")!.onclick=()=>{
    const row=document.createElement("div");
    row.className="sx-action";
    for (const key of ["nodeId",...components]) {
      const node=key==="nodeId";
      const label=document.createElement("label");
      const input=document.createElement("input");
      label.textContent=node ? "Rack node" : key[0].toUpperCase()+key[1]+(key[0]==="f"?" kN":" kN·m");
      input.type="number";
      input.name=key;
      input.required=true;
      if (node) { input.min="1"; input.max="4294967295"; }
      else { input.step="any"; input.value="0"; }
      label.append(input);
      row.append(label);
    }
    const remove=document.createElement("button");
    remove.className="btn btn-xs";
    remove.type="button";
    remove.textContent="Remove";
    remove.onclick=()=>{ row.remove(); changed(); };
    row.append(remove);
    list.append(row);
    changed();
    row.querySelector("input")!.focus();
  };
  return ()=>{
    const actions:RackAction[]=[];
    for (const row of list.children) {
      const values=row.querySelectorAll("input");
      for (const field of values) if (!field.checkValidity()) {
        field.focus();
        throw Error("Complete all rack actions. Use integer node IDs and finite loads.");
      }
      actions.push(Object.fromEntries(Array.from(values,f=>[f.name,f.valueAsNumber])) as RackAction);
    }
    return actions;
  };
}
