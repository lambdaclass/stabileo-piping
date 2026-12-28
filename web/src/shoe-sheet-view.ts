import { parseCatalog, type VisualCatalog } from "./catalog.ts";
import { shoeSheet } from "./shoe-sheet.ts";
import type { PipingNetwork } from "./types.ts";

// Recheck the dimensions, pipe attachment site and axis against the live input.
// Never build a drawing from the schematic support mesh or a tag alone.
export function openShoeSheets(net:PipingNetwork, catalog:VisualCatalog, selected:number | undefined,
  current:()=>boolean, save:(node:number,tag:string,revision:string,svg:string)=>void) {
  const snapshot = JSON.stringify(net);
  const entries = parseCatalog(JSON.stringify(catalog),net).accessories
    .filter(row => row.family==="pipeShoe").sort((a,b)=>a.node-b.node);
  if(!entries.length) throw Error("Assign a sliding shoe in Catalog → Library first.");
  const dialog = document.createElement("dialog");
  dialog.id = "shoe-sheets";
  dialog.setAttribute("aria-label","Pipe shoe drawings");
  dialog.innerHTML = `<header><strong>Pipe shoe · A3</strong>
    <select aria-label="Shoe and revision" autofocus></select>
    <button data-zoom aria-pressed="false">Zoom in</button>
    <button data-export>Download SVG</button>
    <button aria-label="Close shoe drawings" data-close>Close</button></header>
    <div tabindex="0" aria-label="Drawing preview"><img alt=""></div>
    <footer role="status"></footer>`;
  const picker = dialog.querySelector("select")!;
  const preview = dialog.querySelector("img")!;
  const status = dialog.querySelector("footer")!;
  const zoom = dialog.querySelector<HTMLButtonElement>("[data-zoom]")!;
  const download = dialog.querySelector<HTMLButtonElement>("[data-export]")!;
  for(const row of entries) picker.add(new Option(
    row.tag+" · N"+row.node+" · Rev "+row.template!.revision,String(row.node),false,row.node===selected));
  function render(exporting=false) {
    try {
      if(!current() || JSON.stringify(net)!==snapshot) throw Error("Model or catalog changed. Reopen the drawings.");
      const row = entries[picker.selectedIndex];
      const node = net.nodes.find(n=>n.id===row.node)!;
      const {mm,name,maker,model,dn,revision,modified} = row.template!;
      const svg = shoeSheet({project:net.name,nodeName:node.name??"",nodeId:node.id,positionM:node.position,
        tag:row.tag,name,maker,model,dn:dn!,revision,modified:!!modified,rotationDeg:row.rotationDeg!,mm});
      if(exporting) return save(row.node,row.tag,revision,svg);
      preview.alt = row.tag+" · N"+node.id+" · Rev "+revision+" · section and elevation";
      preview.src = "data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg);
      preview.parentElement!.scrollTo(0,0);
      status.textContent = "For review only. Confirm materials, pipe attachment, capacity and steel before fabrication.";
      download.disabled = zoom.disabled = false;
    } catch(error) {
      preview.removeAttribute("src");
      preview.alt = "";
      download.disabled = zoom.disabled = true;
      status.textContent = error instanceof Error ? error.message : String(error);
    }
  }
  picker.onchange = ()=>render();
  zoom.onclick = ()=>{
    const on=preview.classList.toggle("enlarged");
    zoom.setAttribute("aria-pressed",String(on));
    zoom.textContent=on ? "Fit sheet" : "Zoom in";
  };
  download.onclick = ()=>render(true);
  dialog.querySelector<HTMLButtonElement>("[data-close]")!.onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  render();
  dialog.showModal();
}
