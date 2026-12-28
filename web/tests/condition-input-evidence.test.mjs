import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { engine, PipingEngine } from "../src/engine.ts";
import { normalizeBundle } from "../src/types.ts";

const read = name => readFileSync(new URL(name,import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
assert.equal((await engine.init()).mode, "wasm");
const preview = new PipingEngine();
const legacy = () => normalizeBundle(JSON.parse(read("../../docs/examples/pressure-3d.json")));
const open = (e,b) => e.importText(JSON.stringify(b)).then(r=>r.bundle.network);
for (const e of [engine, preview]) {
  test(e.mode+" rejects a missing, invalid or conflicting process input in a legacy viewer project", async ()=>{
    for (const [key,other] of [["pressurePa","pressure_pa"],["temperatureC","temperature_c"]]) {
      for (const value of [undefined,null,"0",false,"",{},[]]) {
        const file=legacy();
        file.network.conditions[1][key]=value;
        await assert.rejects(open(e,file), new RegExp("Condition 2.*"+key));
      }
      const file=legacy();
      file.network.conditions[1][other]=0;
      await assert.rejects(open(e,file), /conflicting/);
    }
    const file=legacy();
    delete file.network.installTemperatureC;
    await assert.rejects(open(e,file), /installTemperatureC/);
    for (const value of [null,"7000",-1,1.2,2**54]) {
      const file=legacy();
      file.network.conditions[1].cycles=value;
      await assert.rejects(open(e,file), /cycles/);
    }
  });
  test(e.mode+" keeps zero, snake case, low temperature and the omitted cycle default",async()=>{
    const file=legacy();
    const c=file.network.conditions[1];
    c.pressure_pa=0;
    delete c.pressurePa;
    c.temperature_c=-5;
    delete c.temperatureC;
    delete c.cycles;
    const n=await open(e,file);
    assert.equal(n.conditions[1].pressurePa,0);
    assert.equal(n.conditions[1].temperatureC,-5);
    assert.equal(n.conditions[1].cycles,7000);
    const zero=legacy();
    zero.network.conditions[0].temperatureC=0;
    assert.equal((await open(e,zero)).conditions[0].temperatureC,0);
  });
}

test("legacy constants are required even when the old viewer could have substituted water",async()=>{
  for(const e of [engine,preview]) {
    for (const key of ["densityKgM3","dynamicViscosityPaS","vaporPressurePa"]) {
      const b=legacy();
      delete b.network.fluid[key];
      await assert.rejects(open(e,b),new RegExp(key));
    }
    const b=legacy();
    b.network.fluid.vaporPressurePa=0;
    b.network.conditions[0].pressurePa=-500;
    const n=await open(e,b);
    assert.equal(n.fluid.vaporPressurePa,0);
    assert.equal(n.conditions[0].pressurePa,-500);
    b.network.conditions=[];
    assert.deepEqual((await open(e,b)).conditions,[]);
  }
});
