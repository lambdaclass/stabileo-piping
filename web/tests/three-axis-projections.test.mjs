import {execFileSync} from "node:child_process";
import {test} from "node:test";
import assert from "node:assert/strict";
import {projections} from "../../experimental/transient-review/three-axis-report.mjs";

test("step-control projections retain the signed residual after XYZ cancellation", () => {
  const p=[1,2,2], zero=[0,0,0], a=[1,2**-56,-0.5];
  // step_control.at_original(p,zero,a,zero,1): the three products are
  // 1, 2^-55, -1 and the original gap has length 3.
  const points=100*2**-55/3;
  const at={
    timeS:0.5, piping:p, midpoint:zero, fineMean:a, largerMean:zero, original:p,
    sampling:{vector:a, projectedPoints:points},
    ccxStep:{vector:a.map(x=>-x), projectedPoints:-points},
    remaining:{vector:p, projectedPoints:300},
  };
  const read=()=>projections(at,0.5,p,zero,a,zero,1);
  assert.deepEqual(read(),[points,-points,300]);
  at.sampling.projectedPoints=0;
  assert.throws(read,/Sampling metric mismatch/);
});

test("all axis orders preserve opposing projected shifts at different scales",()=>{
  const zero=[0,0,0], p=[1,1,1];
  for(const sign of [-1,1]) for(const power of [-25,0,24]) {
    const big=sign*2**power, tiny=big*2**-70;
    for(const a of [[big,tiny,-big],[big,-big,tiny],[tiny,big,-big]]) {
      const points=100*tiny/Math.hypot(...p);
      const at={
        timeS:0.5, piping:p, midpoint:zero, fineMean:a, largerMean:zero, original:p,
        sampling:{vector:a, projectedPoints:points},
        ccxStep:{vector:a.map(x=>-x), projectedPoints:-points},
        remaining:{vector:p, projectedPoints:300/Math.hypot(...p)},
      };
      const [sampling, step]=projections(at,0.5,p,zero,a,zero,1);
      assert.equal(sampling,points);
      assert.equal(step,-points);
    }
  }
});

if (process.env.PULSE_PYTHON) test("the public Python projection reader agrees across 4096 cancellation cases", () => {
  const program = `
import json, random
from step_control import at_original
rng = random.Random(215)
for _ in range(4096):
    d = rng.uniform(.5, 1) * 2**rng.randrange(-25, 25)
    small = rng.choice([-1, 1]) * d * 2**rng.randrange(-105, -48)
    terms = [-d, small, d]
    rng.shuffle(terms)
    print(json.dumps(at_original([1,1,1], [0,0,0], terms, [0,0,0], 1)))
`;
  const output = execFileSync(process.env.PULSE_PYTHON, ["-B","-c",program], {
    cwd:new URL("../../crates/piping-stress/tests/data/calculix/pulse/", import.meta.url),
    encoding:"utf8", maxBuffer:4*1024*1024,
  });
  const rows = output.trim().split("\n");
  assert.equal(rows.length,4096);
  for (const line of rows) {
    const r = JSON.parse(line);
    projections(r,undefined,r.piping,r.midpoint,r.fineMean,r.largerMean,1);
  }
});
