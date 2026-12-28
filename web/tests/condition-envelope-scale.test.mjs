import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./condition-envelope-scale.mjs", import.meta.url));

test("watchdog distinguishes a blocked synchronous call from a rejected result", t => {
  const dir = mkdtempSync(join(tmpdir(),"piping-range-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,"package.json"),'{"type":"module"}');
  writeFileSync(join(dir,"piping_wasm_bg.wasm"),"");
  function simulate(body, code) {
    writeFileSync(join(dir,"piping_wasm.js"),`
      export function initSync(){ return {memory:null}; }
      export function evaluate_network_json(){ ${body} }
    `);
    const result = spawnSync(process.execPath,[script,dir,dir,"--timeout-ms","2000"],
      {encoding:"utf8",timeout:10000});
    assert.ifError(result.error);
    assert.equal(result.status,code,result.stderr);
    assert.doesNotMatch(result.stdout,/"median"/);
    return JSON.parse(result.stderr.trim().split("\n").at(-1));
  }
  const stall = simulate("Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000)",124);
  assert.equal(stall.status,"timeout");
  assert.deepEqual(stall.pending,{n:24,c:3,engine:"control",iteration:0,stage:"solve"});
  const bad = simulate('return JSON.stringify({status:"error",message:"invalid input"});',1);
  assert.equal(bad.status,"failed");
  assert.equal(bad.pending.stage,"compare");
});
