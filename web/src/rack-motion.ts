import type { StabileoExport, Vec3 } from "./types.ts";

// Revision check for accidental mix-ups. It does not authenticate the source of the results.
export function motionTemplate(model: {name:string; text:string}, out: StabileoExport, caseKey:string) {
  const nodes = new Set(out.supports.flatMap(s => s.target.kind === "node" ? [s.target.modelNodeId] : []));
  const context = JSON.stringify([model.text, out.placement, out.toleranceM, out.fragment, out.supports, caseKey]);
  let a = 2166136261, b = 5381;
  for (let i=0; i<context.length; i++) {
    const x = context.charCodeAt(i);
    a = Math.imul(a ^ x,16777619);
    b = Math.imul(b,33) ^ x;
  }
  return {format:"piping-rack-motion-1", model:model.name, caseKey, axes:"rack XYZ", unit:"mm",
    revision:(a>>>0).toString(36)+"-"+(b>>>0).toString(36),
    rows:Array.from(nodes, node => ({node,xyz:[null,null,null]}))};
}

export function parseMotion(text:string, expected:ReturnType<typeof motionTemplate>) {
  const data = JSON.parse(text);
  for (const key of ["format","model","caseKey","axes","unit","revision"] as const)
    if (data?.[key] !== expected[key]) throw Error("Mismatched "+key+". Check the active template.");
  if (!Array.isArray(data.rows) || !data.rows.length) throw Error("No displacement rows.");
  const allowed = new Set(expected.rows.map(row => row.node));
  const rows = new Map<number,Vec3>();
  for (const row of data.rows) {
    if (!allowed.delete(row?.node)) throw Error("Duplicate or unmatched rack node.");
    if (!Array.isArray(row.xyz) || row.xyz.length!==3 || !row.xyz.every(Number.isFinite))
      throw Error("Expected three numbers in mm for N"+row.node+". Omit unavailable rows.");
    rows.set(row.node,row.xyz);
  }
  return rows;
}

type Motion = {file:string; rows:Map<number,Vec3>};
const loaded = new WeakMap<StabileoExport,Map<string,Motion>>();

export function bindMotion(panel:HTMLElement, model:{name:string;text:string}, out:StabileoExport, caseKey:string,
  node:number, download:(s:string)=>void, compare:(mm:number[])=>string) {
  let cases = loaded.get(out);
  if (!cases) { cases = new Map(); loaded.set(out,cases); }
  const inputs = Array.from(panel.querySelectorAll<HTMLInputElement>('input[type=number]'));
  const file = panel.querySelector<HTMLInputElement>('input[type=file]')!;
  const info = panel.querySelector("small")!;
  const error = panel.querySelector<HTMLElement>('[role=alert]')!;
  const clear = panel.querySelector<HTMLButtonElement>('[data-clear]')!;
  const result = panel.querySelector("output")!;
  const update = () => {
    const mm=inputs.map(i=>i.valueAsNumber);
    result.textContent=mm.every(Number.isFinite) ? compare(mm) : "";
  };
  const refresh = () => {
    const source = cases.get(caseKey);
    const row = source?.rows.get(node);
    clear.hidden = !source;
    info.textContent = source ? source.file+" · "+source.rows.size+" nodes"+(row ? "" : " · N"+node+" absent · manual") : "Manual input";
    inputs.forEach((input,i) => {
      input.readOnly = !!row;
      input.value = row ? String(row[i]) : "";
    });
    update();
  };
  inputs.forEach(i=>i.oninput=update);
  panel.querySelector<HTMLButtonElement>('[data-template]')!.onclick=()=>download(JSON.stringify(motionTemplate(model,out,caseKey),null,2));
  panel.querySelector<HTMLButtonElement>('[data-load]')!.onclick=()=>file.click();
  let revision = 0;
  clear.onclick=()=>{ revision++; cases.delete(caseKey); error.textContent=""; refresh(); };
  file.onchange=async()=>{
    const input = file.files?.[0];
    file.value="";
    if (!input) return;
    const read = ++revision;
    try {
      const text = await input.text();
      if (!panel.isConnected || read!==revision) return;
      const rows = parseMotion(text,motionTemplate(model,out,caseKey));
      cases.set(caseKey,{file:input.name,rows});
      error.textContent="";
      refresh();
    } catch(e) {
      if (read===revision) error.textContent="Rejected · "+(e instanceof Error ? e.message : String(e));
    }
  };
  refresh();
}
