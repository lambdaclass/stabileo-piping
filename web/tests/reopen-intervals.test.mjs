import assert from "node:assert/strict";
import test from "node:test";
import {reopenIntervals} from "./reopen-intervals.mjs";

const run = {
  change:200, published:380, firstFrame:445, secondFrame:460,
  frames:[210,240,300,444,460,475], longTaskSupport:true, tasks:[],
};

test("separate file handoff, full tasks, overlaps and the largest frame gap", () => {
  const tasks = [[0,200],[13,192],[310,71],[402,105],[460,73]]
    .map(([startTime,duration]) => ({startTime,duration}));
  assert.deepEqual(reopenIntervals({...run,tasks}), {
    publishToFirstFrame:65, firstToSecondFrame:15, maxFrameGap:144,
    maxGapStartOffset:100, maxGapEndOffset:244, mainLongTasks:[192,71,105],
    longTaskStartOffsets:[-187,110,202], longTaskOverlaps:[5,71,58], maxTaskOverlap:71,
  });
});

test("distinguish a missing observer from no long tasks and keep the earliest tie", () => {
  assert.equal(reopenIntervals({...run,longTaskSupport:false}).maxTaskOverlap,null);
  assert.equal(reopenIntervals(run).maxTaskOverlap,0);
  const tied = reopenIntervals({...run,frames:[330]});
  assert.equal(tied.maxGapStartOffset,0);
  assert.equal(tied.maxGapEndOffset,130);
  assert.equal(reopenIntervals({...run,frames:[]}).maxFrameGap,260);
  assert.throws(() => reopenIntervals({...run,firstFrame:370}));
  assert.throws(() => reopenIntervals({...run,frames:[240,220]}));
});
