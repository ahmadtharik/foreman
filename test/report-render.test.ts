import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatClaim,
  formatMove as mv,
  formatPassed as ps,
  formatRelease as rel,
  formatRound as rd,
  formatRunFailed as rf,
} from "../src/board/comments.ts";
import { analyzeRun, type TicketInput } from "../src/report/analyze.ts";
import { formatDuration, renderReport } from "../src/report/render.ts";

const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m));
const tm = (rows: [number, string][]) => rows.map(([m, body]) => ({ body, createdAt: at(m) }));
const cl = () => formatClaim({ by: "r1", stage: "build", at: new Date(0) });

test("formatDuration rounds to the minute and uses days, hours and minutes", () => {
  assert.deepEqual([0, 29_999, 30_000, 89_999, 90_000].map(formatDuration), ["0m", "0m", "1m", "1m", "2m"]);
  assert.equal(formatDuration(59 * 60_000), "59m");
  assert.equal(formatDuration(3_600_000), "1h 0m");
  assert.equal(formatDuration(23 * 3_600_000 + 59 * 60_000 + 40_000), "1d 0h 0m");
  assert.equal(formatDuration(259_219_000), "3d 0h 0m");
  assert.equal(formatDuration((2 * 1440 + 23 * 60 + 47) * 60_000), "2d 23h 47m");
});

test("renderReport writes a finished run: summary, ticket rows, timeline", () => {
  const done: TicketInput = {
    number: 5,
    title: "Add a thing",
    status: "Done",
    createdAt: at(0),
    comments: tm([
      [1, mv("Backlog", "Ready", "all dependencies Done")],
      [2, cl()],
      [3, mv("Ready", "In progress", "build started")],
      [4, rf("crashed: exit 1")],
      [5, rel("build run finished")],
      [6, rd(2)],
      [7, ps("abcdef1234567890")],
      [62, mv("QA", "Done", "merged #9 at abcdef1")],
    ]),
    pull: {
      number: 9,
      url: "https://github.com/acme/w/pull/9",
      state: "merged",
      mergeCommitSha: "1234567890abcdef",
      mergedAt: at(61),
      additions: 12,
      deletions: 3,
    },
  };
  const lines = renderReport(analyzeRun("004", [done])).split("\n");
  const expect = [
    "# Run report: spec 004",
    "All times are UTC.",
    "## Summary",
    "| Measure | Value |",
    "|---|---|",
    "| Tickets planned | 1 |",
    "| Tickets done | 1 of 1 |",
    "| Total time | 1h 2m, from 2026-01-01 00:00:00 to 2026-01-01 01:02:00 |",
    "| Code merged | +12 / -3 lines |",
    "| Done without a human | 1 of 1 |",
    "| Usage-limit pauses | 0 |",
    "## Tickets",
    "| Ticket | Title | Status | Review rounds | Failed runs | Needs human | Pull request | Merge commit | Ready to Done |",
    "|---|---|---|---|---|---|---|---|---|",
    "| #5 | Add a thing | Done | 2 | 1 | 0 | [#9](https://github.com/acme/w/pull/9) | 1234567 at 2026-01-01 01:01:00 | 1h 1m |",
    "## Timeline",
    "### #5 Add a thing",
    "| Time | Event | Detail |",
    "| 2026-01-01 00:01:00 | move | Backlog to Ready: all dependencies Done |",
    "| 2026-01-01 00:02:00 | claim | build by r1 |",
    "| 2026-01-01 00:04:00 | failed run | crashed: exit 1 |",
    "| 2026-01-01 00:05:00 | release | build run finished |",
    "| 2026-01-01 00:06:00 | round | round 2 |",
    "| 2026-01-01 00:07:00 | passed | abcdef1234567890 |",
    "## What needed the human",
    "No moves to Needs human and no human moves.",
  ];
  for (const line of expect) assert.ok(lines.includes(line), `missing line: ${line}`);
  // Sections in order.
  const idx = ["## Summary", "## Tickets", "## Timeline", "## What needed the human"].map((h) => lines.indexOf(h));
  assert.deepEqual([...idx].sort((a, b) => a - b), idx);
});

test("renderReport escapes cells and says when a ticket has no machine-readable comments", () => {
  const page = renderReport(
    analyzeRun("900", [
      { number: 7, title: "Fix a | b", status: null, createdAt: at(0), comments: tm([[0, "no marker here"]]) },
      {
        number: 8,
        title: "Two",
        status: "Needs human",
        createdAt: at(0),
        comments: tm([[1, mv(null, "Needs human", "line one\nline two | x")]]),
      },
    ]),
  );
  const lines = page.split("\n");
  for (const line of [
    "| Total time | not finished: not every ticket is Done |",
    "| #7 | Fix a \\| b | no status | - | - | - | none | not merged | - |",
    "No machine-readable comments on this ticket.",
    "| 2026-01-01 00:01:00 | move | none to Needs human: line one line two \\| x |",
    "| 2026-01-01 00:01:00 | #8 | Sent to Needs human | line one line two \\| x |",
    "| 2026-01-01 00:01:00 | #8 | Moved by a human from none to Needs human | line one line two \\| x |",
    "#7 has no machine-readable comments, so this report cannot say what it needed.",
  ]) {
    assert.ok(lines.includes(line), `missing line: ${line}`);
  }
  assert.ok(lines.indexOf("| 2026-01-01 00:01:00 | #8 | Sent to Needs human | line one line two \\| x |") <
    lines.indexOf("#7 has no machine-readable comments, so this report cannot say what it needed."));
});
