import { test } from "node:test";
import assert from "node:assert/strict";
import { checkEvidence } from "../src/runner/evidence.ts";
import type { TestCase } from "../src/types.ts";

const cases = (...ids: string[]): TestCase[] => ids.map((id) => ({ id, type: "check", steps: "s", expected: "e" }));
const browser = (id: string): TestCase => ({ id, type: "browser", steps: "s", expected: "e" });

/** Evidence in the required form for a `check` case: the command, then a quoted output line. */
const OK = "`npm test` printed `# fail 0`";

function report(rows: string[]): string {
  return ["Result: PASS", "Round: 1", "", "| # | Result | Evidence |", "|---|--------|----------|", ...rows].join("\n");
}

test("1: names each test case without an evidenced pass row", () => {
  const comments = [report([`| 1 | pass | ${OK} |`, "| 2 | pass |  |"])];
  assert.deepEqual(checkEvidence(cases("1", "2", "3"), comments), [
    "no evidence for test case 2",
    "no evidence for test case 3",
  ]);
});

test("2: no PASS report, then a full report", () => {
  assert.deepEqual(checkEvidence(cases("1"), ["Result: FAIL\n| 1 | fail | broke |", "just a note"]), ["no PASS report"]);
  assert.deepEqual(checkEvidence(cases("1"), []), ["no PASS report"]);
  const full = report([`| 1 | pass | ${OK} |`, "| 2 | pass | `npm test` printed `# pass 10` |", "| 3 | pass | shot.png |"]);
  assert.deepEqual(checkEvidence([...cases("1", "2"), browser("3")], [full]), []);
});

test("2b: placeholder evidence and non-pass rows do not count; the latest report wins", () => {
  const rows = report(["| 1 | pass | - |", "| 2 | pass | None |", "| 3 | pass | N/A |", "| 4 | fail | exit 1 |"]);
  assert.deepEqual(checkEvidence(cases("1", "2", "3", "4"), [rows]), [
    "no evidence for test case 1",
    "no evidence for test case 2",
    "no evidence for test case 3",
    "no evidence for test case 4",
  ]);
  const old = report([`| 1 | pass | ${OK} |`]);
  const latest = report(["| 1 | pass |  |"]);
  assert.deepEqual(checkEvidence(cases("1"), [old, latest, "a later note"]), ["no evidence for test case 1"]);
});

test("2c: a line that only mentions Result: PASS mid-sentence is not a report", () => {
  assert.deepEqual(checkEvidence(cases("1"), [`I expect Result: PASS soon\n| 1 | pass | ${OK} |`]), ["no PASS report"]);
});

test("3: a check row needs two backticked spans, the command and an output line", () => {
  const rows = report([
    "| 1 | pass | ok |",
    "| 2 | pass | `npm test` passed |",
    "| 3 | pass | `npm test` printed `` |",
    "| 4 | pass | `npm test` printed `# fail 0` |",
  ]);
  assert.deepEqual(checkEvidence(cases("1", "2", "3", "4"), [rows]), [
    "evidence for test case 1 must quote the command and an output line",
    "evidence for test case 2 must quote the command and an output line",
    "evidence for test case 3 must quote the command and an output line",
  ]);
});

test("3b: a browser row with a plain sentence as evidence is still accepted", () => {
  const rows = report(["| 1 | pass | Clicked Save; the list shows the new item (shot-1.png) |"]);
  assert.deepEqual(checkEvidence([browser("1")], [rows]), []);
});
