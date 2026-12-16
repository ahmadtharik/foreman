import type { TestCase } from "../types.ts";

const PASS_LINE = /^\s*Result:\s*PASS\s*$/m;
const NO_EVIDENCE = new Set(["", "-", "none", "n/a"]);
/** A non-empty span in single backticks, e.g. `npm test`. */
const BACKTICKED = /`[^`\r\n]+`/g;

/** Cells of each markdown table row in `text`, trimmed, without the outer pipes. */
function tableRows(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith("|"))
    .map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
}

/**
 * Checks the reviewer's report (format in `.claude/skills/foreman-review/SKILL.md`).
 * Reads the latest comment with a line `Result: PASS`; every test case needs a row
 * whose result is `pass` and whose evidence is not empty, `-`, `none` or `n/a`.
 * A `check` case's evidence must also hold two backticked spans: the command, then a
 * quoted output line. Returns the problems; empty means OK.
 */
export function checkEvidence(testCases: TestCase[], comments: string[]): string[] {
  const report = comments.findLast((c) => PASS_LINE.test(c));
  if (report === undefined) return ["no PASS report"];

  const evidence = new Map<string, string>();
  for (const [id, result, ...rest] of tableRows(report)) {
    const cell = rest.join("|").trim();
    if (id && result?.toLowerCase() === "pass" && !NO_EVIDENCE.has(cell.toLowerCase())) {
      evidence.set(id, cell);
    }
  }
  const problems: string[] = [];
  for (const c of testCases) {
    const cell = evidence.get(c.id);
    if (cell === undefined) problems.push(`no evidence for test case ${c.id}`);
    else if (c.type === "check" && (cell.match(BACKTICKED) ?? []).length < 2) {
      problems.push(`evidence for test case ${c.id} must quote the command and an output line`);
    }
  }
  return problems;
}
