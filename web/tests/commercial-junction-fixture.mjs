import { readFileSync } from "node:fs";
const file = (name) =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + name, import.meta.url), "utf8");

// Rewire the invented demo into a run 10–20–30–50–60. Anchor branch 30–40
// to load the undeclared tee. The type 3 tee at 50 branches to 70–80.
const rewire = (xml) =>
  xml
    .replaceAll('FROM_NODE="40" TO_NODE="50"', 'FROM_NODE="30" TO_NODE="50"')
    .replaceAll('FROM_NODE="60" TO_NODE="70"', 'FROM_NODE="50" TO_NODE="70"');
const blank = '<SIF SIF_NUM="1" NODE="30" TYPE="-1.010100" SIF_IN="-1.010100" SIF_OUT="-1.010100"/>';
const typed = '<SIF SIF_NUM="1" NODE="50" TYPE="3" BRANCHNODE="70"/>';
const input = rewire(file("REDUCER_INPUT.XML"))
  .replace('NUMELT=', 'NUMISECT="2" NUMELT=')
  .replace('TO_NODE="50" DELTA_X="0" DELTA_Y="0" DELTA_Z="2000"', 'TO_NODE="50" DELTA_X="2000" DELTA_Y="0" DELTA_Z="0"')
  .replace(/(TO_NODE="30" [^>]*>)/, "$1" + blank)
  .replace(/(TO_NODE="40" [^>]*>)/, '$1<RESTRAINT NUM="1" NODE="40" TYPE="0"/>')
  .replace(/(TO_NODE="50" [^>]*>)/, "$1" + typed);
const output = rewire(file("OUTPUT.XML"));
export { input, output, blank, typed };
