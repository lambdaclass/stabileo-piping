import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const probe = fileURLToPath(new URL("./evaluation-wire-scale.mjs",import.meta.url));

test("evaluation probe distinguishes ordering, damaged results and blocked calls", t => {
  const scratch=mkdtempSync(join(tmpdir(),"eval-check-"));
  t.after(()=>rmSync(scratch,{recursive:true,force:true}));
  writeFileSync(join(scratch,"package.json"),'{"type":"module"}');
  writeFileSync(join(scratch,"piping_wasm_bg.wasm"),"");
  // A small deterministic module with the same shape and no calculation cost.
  writeFileSync(join(scratch,"piping_wasm.js"),`
    import {basename} from "node:path";
    export function initSync() { return {memory:{buffer:new ArrayBuffer(1)}} }
    export function evaluate_network_json(input) {
      const network=JSON.parse(input);
      const edges=network.edges.map(e=>({edgeId:e.id}));
      const hydraulics={edges};
      const stress={edges,converged:true,conditionRanges:[{}]};
      const evaluation={hydraulics,stress};
      const data={evaluation,network,report:"check"};
      let raw=JSON.stringify({status:"ok",data});
      if(basename(process.argv[process.argv.indexOf("--child")+1])==="0")return raw;
      switch(process.env.PROBE_MODE) {
        case "reorder": data.evaluation={stress,hydraulics};return JSON.stringify({status:"ok",data});
        case "duplicate":return raw.replace('"converged":true','"converged":true,"converged":true');
        case "changed":return raw.replace('"edgeId":1}', '"edgeId":2}');
        case "report":return raw.replace('"report":"check"','"report":"other"');
        case "stall":Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000);return raw;
      }
    }
  `);
  const run=(mode,code)=>{
    const result=spawnSync(process.execPath,[probe,scratch,scratch,"--runs","24","--repeats","1","--timeout-ms","2000"],
      {encoding:"utf8",env:{...process.env,PROBE_MODE:mode},timeout:9000});
    assert.ifError(result.error);
    assert.equal(result.status,code,result.stderr.slice(0,300));
    return result;
  };
  assert.match(run("reorder",0).stdout,/"sameBytes":false/);
  assert.match(run("duplicate",1).stderr,/unexpected token count/);
  assert.match(run("changed",1).stderr,/different full response/);
  assert.match(run("report",1).stderr,/network or Markdown changed/);
  assert.deepEqual(JSON.parse(run("stall",124).stderr),{status:"timeout",module:"candidate",runs:24,repeats:1,timeoutMs:2000});
});
