import type { PressureCycle } from "./pressure-cycle.ts";

const header = "snapshot,step,cycle,leg,node,gap,target_pa,observed_pa,normal_kn,opening_mm";
type Reading = { normal?:number; opening?:number };
export type Readings = Map<string, Reading>;
export type Signal = keyof Reading;

function address(data:PressureCycle, i:number, j:number) {
  const {nodeId, gapId} = data.steps[i].contacts[j];
  const n = data.stepsPerLeg;
  const cycle = Math.ceil(i/(2*n));
  const leg = !i ? "initial" : (i-1)%(2*n)<n ? "outbound" : "return";
  return [i, cycle, leg, nodeId, gapId].join(",");
}

export function template(data:PressureCycle, digest:string) {
  const lines = [header];
  data.steps.forEach((step,i) => step.contacts.forEach((_,j) => {
    lines.push([digest,address(data,i,j),step.pressurePa,"","",""].join(","));
  }));
  return lines.join("\r\n")+"\r\n";
}

// Template fields contain only numeric or identifier tokens. Accept quoted
// tokens too, but never reinterpret a decimal comma as another separator.
export function readings(data:PressureCycle, digest:string, csv:string):Readings {
  const lines=csv.replace(/^\uFEFF/,"").split(/\r?\n/);
  const cells = (line:string) => line.split(",").map(v=>v.replace(/^"([^"]*)"$/, "$1"));
  if (cells(lines[0]).join(",")!==header) throw new Error("Use the readings template with the original columns and units.");
  const expected = new Map<string,number>();
  data.steps.forEach((step,i)=>step.contacts.forEach((_,j)=>{
    const key=address(data,i,j);
    if (expected.has(key)) throw new Error("Ambiguous contact in this run.");
    expected.set(key,step.pressurePa);
  }));
  const result:Readings = new Map();
  lines.forEach((line,k)=>{
    if (!k || !line) return;
    const fail = (why:string):never => {throw new Error(`Line ${k+1} · ${why}`);};
    const value = (s:string) => {
      const n=Number(s);
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s) || !Number.isFinite(n) || n<0)
        fail("Expected a finite nonnegative reading.");
      return n;
    };
    const row=cells(line);
    if (row.length!==10) fail("Expected 10 columns.");
    if (row[0]!==digest) fail("This file belongs to another pressure export.");
    const key=row.slice(1,6).join(",");
    const pa=expected.get(key);
    if (!expected.delete(key) || value(row[6])!==pa) fail("Duplicate or unmatched step, cycle, leg, contact or pressure.");
    if (!row[7] && !row[8] && !row[9]) return;
    if (value(row[7])!==pa || (!row[8] && !row[9])) fail("Match the target pressure and supply a force or opening.");
    result.set(key,{normal:row[8] ? value(row[8]) : undefined, opening:row[9] ? value(row[9]) : undefined});
  });
  if (!result.size) throw new Error("No readings in this file.");
  return result;
}

export function differences(data:PressureCycle, ref:Readings, trial:Readings|undefined, face:number, signal:Signal) {
  const samples = data.steps.map((step,i)=>{
    const key=address(data,i,face);
    const observed=ref.get(key)?.[signal];
    const read = (c:typeof step.contacts[number])=>signal==="normal"?c.normalKn:c.openingM*1000;
    const values = [read(step.contacts[face])];
    if (data.bendOpeningStudy) values.push(read(data.bendOpeningStudy.steps[i].contacts[face]));
    const extra=trial?.get(key)?.[signal];
    if (trial && extra!==undefined) values.push(extra);
    // Restrict all series to exactly the same samples, even for sparse trials.
    if (observed===undefined || (trial && extra===undefined)) return undefined;
    return {i,observed,values,delta:values.map(v=>v-observed)};
  });
  const matched = samples.filter(s=>s!==undefined);
  const peaks = matched[0]?.delta.map((_,j)=>matched.reduce((a,b)=>Math.abs(b.delta[j])>Math.abs(a.delta[j])?b:a)) ?? [];
  return {samples,matched,peaks};
}

// The benchmark is a stored response for one unmodified input. Compare the
// wire model recursively, tolerating only key order and omitted null options.
function canonical(model:unknown) {
  return JSON.stringify(model, (_,item) => {
    if (item == null) return undefined;
    if (typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]]));
  });
}

export function riserPair(data:PressureCycle, wire:unknown, fixture:{network:unknown; steps:number[][]}) {
  if (data.stepsPerLeg!==16 || data.cycles!==2 || data.fromCondition!=="LOW" || data.toCondition!=="HIGH" ||
      data.steps.length!==fixture.steps.length || canonical(wire)!==canonical(fixture.network)) return;
  const reference:Readings=new Map(), trial:Readings=new Map();
  for (const [i,step] of data.steps.entries()) {
    const row=fixture.steps[i];
    if (row.length!==9 || row.some(x=>!Number.isFinite(x) || x<0) ||
        row[0]!==step.pressurePa || step.contacts.length!==2) return;
    for (const [j,c] of step.contacts.entries()) {
      if (c.nodeId!==[2,5][j] || c.gapId!==j+1 || c.normal.join(",")!=="0,0,1") return;
      const key=address(data,i,j);
      reference.set(key,{normal:row[1+2*j], opening:row[2+2*j]});
      trial.set(key,{normal:row[5+2*j], opening:row[6+2*j]});
    }
  }
  return {reference,trial};
}
