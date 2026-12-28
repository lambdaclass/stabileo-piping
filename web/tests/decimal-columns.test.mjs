import test from "node:test";
import assert from "node:assert/strict";
import { parseSheetPaste, pipeRange } from "../src/pipe-sheet.ts";

const parse = (sheet, text, first = 0, decimal = ",") =>
  parseSheetPaste(pipeRange(0, first), text, {sheet, decimal}).data;

test("Only numeric columns are normalized, including signed and scientific forms", () => {
  assert.deepEqual(parse("node","A,1.2\t-1,25\t+2,6e-3\t,5\tLine stop\t0,25\t0,05\t\r\n"),
    [["A,1.2","-1.25","+2.6e-3",".5","Line stop","0.25","0.05",""]]);
  assert.deepEqual(parse("node","Spring\t\t\t1,25e2",4),[["Spring","","","1.25e2"]]);
  assert.deepEqual(parse("pipe","L,1.2\t100\t10S\tA.3,4\t0,045\t0,2\t12,5\t80,5"),
    [["L,1.2","100","10S","A.3,4","0.045","0.2","12.5","80.5"]]);
  assert.deepEqual(parse("pipe","1,234",0),[["1,234"]]);
  assert.deepEqual(parse("pipe","1,234",4),[["1.234"]]);
  assert.deepEqual(parse("node","1.234",1,"."),[["1.234"]]);
});

test("Bad numeric cells report the clipboard position, regardless of the starting column", () => {
  for (const token of ["0.123","1,234,5","1.000,02","1 000,02","1,2 mm","Infinity","0x10","1e401","1e-499"]) {
    assert.throws(() => parse("pipe","0,12\t0\n5\t"+token,4), /row 2, column 2.*Nothing pasted/);
  }
  assert.throws(() => parse("node","N1\t0,7",0,"."), /column 2.*Choose Comma/);
  assert.throws(() => parse("pipe","100",1,"?"), /decimal separator/);
  assert.throws(() => parse("node","1\t2\n3",1), /rectangular/);
  assert.throws(() => parse("pipe",'"12,3"',4), /quotes/);
  assert.deepEqual(parseSheetPaste(pipeRange(0,1),"1,2").data,[["1,2"]]);
});
