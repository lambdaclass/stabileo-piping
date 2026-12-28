import assert from "node:assert/strict";

// All times share the document performance clock. Frame callbacks measure
// opportunities to respond to input. They do not time the GPU or presentation.
export function reopenIntervals({change, published, firstFrame, secondFrame, frames, longTaskSupport, tasks}) {
  assert(change <= published && published <= firstFrame && firstFrame <= secondFrame);
  const round = ms => +ms.toFixed(2);
  const placements = [change,...frames.filter(t => t < secondFrame),secondFrame];
  const gaps = placements.slice(1).map((t,i) => t - placements[i]);
  assert(gaps.every(ms => ms >= 0));
  const largest = gaps.indexOf(Math.max(...gaps));
  // The task delivering the file can begin long before change. Retain its
  // full timing for diagnosis and separately count only time inside this window.
  const blocking = tasks.filter(t => t.startTime < secondFrame && t.startTime + t.duration > change);
  const overlaps = blocking.map(t =>
    Math.min(secondFrame,t.startTime + t.duration) - Math.max(change,t.startTime));
  return {
    publishToFirstFrame: round(firstFrame - published),
    firstToSecondFrame: round(secondFrame - firstFrame),
    maxFrameGap: round(gaps[largest]),
    maxGapStartOffset: round(placements[largest] - change),
    maxGapEndOffset: round(placements[largest + 1] - change),
    mainLongTasks: longTaskSupport ? blocking.map(t => t.duration) : null,
    longTaskStartOffsets: longTaskSupport ? blocking.map(t => round(t.startTime - change)) : null,
    longTaskOverlaps: longTaskSupport ? overlaps.map(round) : null,
    maxTaskOverlap: longTaskSupport ? round(Math.max(0,...overlaps)) : null,
  };
}
