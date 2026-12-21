import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentRunOutcome } from "../src/agent/types.ts";
import { formatRunFailed } from "../src/board/comments.ts";
import { DEFAULTS, type Settings } from "../src/config.ts";
import { runCycle, UsageBackoff } from "../src/runner/cycle.ts";
import { MergeConflictError } from "../src/runner/worktree.ts";
import type { ResultKind, StageName, Ticket } from "../src/types.ts";
import { FakeAgent, FakeBoard, FakePulls, FakeWorktrees, RUNNER_LOGIN, fakeTicket } from "./fakes.ts";

const NOW = new Date("2026-11-24T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const minutesLater = (m: number) => new Date(NOW.getTime() + m * 60_000);

const settings: Settings = {
  ...DEFAULTS,
  targetRepo: "owner/target",
  targetPath: "/target",
  board: { kind: "github", projectNumber: 1 },
  testStartCommand: "npm start",
};

function result(stage: StageName, ticket: number, kind: ResultKind, reason?: string): AgentRunOutcome {
  const r: AgentRunOutcome = { kind: "result", result: { stage, ticket, result: kind, round: 1 }, transcript: "" };
  if (reason) r.result.reason = reason;
  return r;
}

/** Evidence in the form a `check` row needs: the command, then a quoted output line. */
const OK_EVIDENCE = "`npm test` printed `# fail 0`";

/** A reviewer report: `Result: PASS`, then one row per [id, result, evidence]. */
function report(rows: [id: string, result: string, evidence: string][]): string {
  return [
    "Result: PASS",
    "Round: 1",
    "",
    "| # | Result | Evidence |",
    "|---|--------|----------|",
    ...rows.map(([id, r, e]) => `| ${id} | ${r} | ${e} |`),
    "",
    "Outside test cases: nothing",
  ].join("\n");
}

/** A review run that posts `body` on the ticket, then returns `pass`. */
function passWith(board: FakeBoard, n: number, body: string) {
  return () => {
    board.addComment(n, body, RUNNER_LOGIN);
    return result("review", n, "pass");
  };
}

function setup(tickets: Ticket[], opts: { build?: FakeAgent; review?: FakeAgent; secrets?: string[]; settings?: Settings } = {}) {
  const cfg = opts.settings ?? settings;
  const board = new FakeBoard(tickets, { claimTimeoutMin: settings.claimTimeoutMin, now: () => NOW });
  const build = opts.build ?? new FakeAgent();
  const review = opts.review ?? new FakeAgent();
  const worktrees = new FakeWorktrees();
  const pulls = new FakePulls();
  const logs: string[] = [];
  const backoff = new UsageBackoff();
  const prepareFailures = new Map<number, number>();
  const cycle =(extra: { dryRun?: boolean; runnerId?: string; at?: Date } = {}) =>
    runCycle({
      board,
      agents: { build, review },
      worktrees,
      pulls,
      settings: cfg,
      runnerId: extra.runnerId ?? "runner-1",
      now: () => extra.at ?? NOW,
      log: (n, action, reason) => logs.push(`${n === null ? "-" : `#${n}`} ${action}: ${reason}`),
      dryRun: extra.dryRun,
      secrets: opts.secrets,
      backoff,
      prepareFailures,
      retryDelayMs: 0,
    });
  return { board, build, review, worktrees, pulls, logs, backoff, cycle };
}

const reviewOnly: Settings = { ...settings, stages: settings.stages.filter((s) => s.name === "review") };

const status = (board: FakeBoard, n: number) => board.tickets.get(n)!.status;
const lastMoveReason = (board: FakeBoard, n: number) => board.callsFor(n, "move").at(-1)?.args[1];

test("1: promotes a Backlog ticket only when every dependency is Done", async () => {
  const { board, cycle } = setup([
    fakeTicket({ number: 1, status: "Done" }),
    fakeTicket({ number: 2, status: "Backlog", deps: [1] }),
    fakeTicket({ number: 3, status: "Backlog", deps: [1, 2] }),
  ], { settings: reviewOnly }); // no build stage, so #2 is not also picked in this cycle
  await cycle();
  assert.equal(status(board, 2), "Ready");
  assert.deepEqual(board.callsFor(2, "move")[0]!.args, ["Ready", "all dependencies Done"]);
  assert.equal(status(board, 3), "Backlog");
  assert.equal(board.callsFor(3, "move").length, 0);
});

test("1b: a dependency outside the open list is read with get; a failed read counts as not Done", async () => {
  const { board, cycle } = setup([
    fakeTicket({ number: 4, status: "Backlog", deps: [1] }),
    fakeTicket({ number: 5, status: "Backlog", deps: [99] }),
  ]);
  board.closed.set(1, fakeTicket({ number: 1, status: "Done" }));
  await cycle({ dryRun: true });
  assert.equal(board.callsFor(1, "get").length, 1);
  assert.equal(board.callsFor(99, "get").length, 1);
});

test("89.1: blocked dependency: one that get cannot read logs blocked once per cycle and stays in Backlog", async () => {
  const { board, logs, cycle } = setup([fakeTicket({ number: 5, status: "Backlog", deps: [9999] })]);
  const blocked = () => logs.filter((l) => l === "#5 blocked: #5 depends on #9999, which cannot be read");
  await cycle();
  assert.equal(blocked().length, 1);
  assert.equal(status(board, 5), "Backlog");
  await cycle();
  assert.equal(blocked().length, 2);
  assert.equal(status(board, 5), "Backlog");
});

test("2: releases a stale claim and reviews that ticket; a younger claim is left alone", async () => {
  const review = new FakeAgent(result("review", 4, "pass"));
  const { board, cycle } = setup(
    [
      fakeTicket({ number: 4, status: "QA", claim: { by: "r0", stage: "review", at: minutesAgo(61) } }),
      fakeTicket({ number: 5, status: "QA", claim: { by: "r0", stage: "review", at: minutesAgo(10) } }),
    ],
    { review },
  );
  await cycle();
  const releases = board.callsFor(4, "release");
  assert.match(releases[0]!.args[0] as string, /^stale claim by r0 for review since .+, older than 60 min$/);
  assert.deepEqual(review.runs.map((r) => r.ticket.number), [4]);
  assert.equal(board.callsFor(5, "release").length, 0);
  assert.equal(board.callsFor(5).length, 0);
});

test("3: picks only eligible tickets, one per stage, lowest number first", async () => {
  const build = new FakeAgent(result("build", 7, "built"));
  const review = new FakeAgent(result("review", 11, "pass"));
  const { cycle } = setup(
    [
      fakeTicket({ number: 9, status: "Ready" }),
      fakeTicket({ number: 7, status: "Ready" }),
      fakeTicket({ number: 6, status: "Ready", deps: [1] }),
      fakeTicket({ number: 1, status: "In progress", claim: { by: "x", stage: "build", at: minutesAgo(5) } }),
      fakeTicket({ number: 8, status: "Ready", rawBody: "not a ticket" }),
      fakeTicket({ number: 10, status: "QA", passedSha: "abc" }),
      fakeTicket({ number: 11, status: "QA" }),
    ],
    { build, review },
  );
  await cycle();
  assert.deepEqual(build.runs.map((r) => r.ticket.number), [7]);
  assert.deepEqual(review.runs.map((r) => r.ticket.number), [11]);
  assert.equal(build.runs[0]!.skill, "foreman-build");
  assert.equal(review.runs[0]!.skill, "foreman-review");
});

for (const [stage, from, kind, to] of [
  ["build", "Ready", "built", "QA"],
  ["build", "Ready", "blocked", "Needs human"],
  ["review", "QA", "pass", "QA"], // a pass records the sha; the merge step moves it to Done later
  ["review", "QA", "test-case-wrong", "Needs human"],
  ["review", "QA", "environment", "QA"],
] as const) {
  test(`4: ${stage} ${kind} ends in ${to} with no round added`, async () => {
    const agent = new FakeAgent();
    const { board, worktrees, pulls, cycle } = setup([fakeTicket({ number: 20, status: from })], { [stage]: agent });
    if (kind === "pass") agent.queue.push(passWith(board, 20, report([["1", "pass", OK_EVIDENCE]])));
    else agent.queue.push(result(stage, 20, kind, kind === "built" ? undefined : "why"));
    pulls.open(20, 50, { paths: ["src/x.ts"], changedLines: 10 });
    await cycle();
    assert.equal(status(board, 20), to);
    assert.equal(board.callsFor(20, "setRound").length, 0);
    assert.equal(board.tickets.get(20)!.claim, undefined);
    assert.deepEqual(worktrees.calls.map((c) => c.method), ["prepare", "remove"]);
    assert.equal(agent.runs[0]!.round, 1);
  });
}

test("5: review fail adds a round; in round maxRounds it goes to Needs human", async () => {
  const review = new FakeAgent(result("review", 30, "fail", "broken"), result("review", 31, "fail", "broken"));
  const { board, cycle } = setup(
    [fakeTicket({ number: 30, status: "QA", round: 1 }), fakeTicket({ number: 31, status: "QA", round: 3 })],
    { review },
  );
  await cycle();
  assert.deepEqual(board.callsFor(30, "setRound")[0]!.args, [2]);
  assert.equal(status(board, 30), "In progress");
  assert.equal(lastMoveReason(board, 30), "fail: broken");

  await cycle(); // #30 is now In progress, so review picks #31
  assert.equal(board.callsFor(31, "setRound").length, 0);
  assert.equal(status(board, 31), "Needs human");
  assert.equal(lastMoveReason(board, 31), "round cap 3 reached");
});

// Rewritten on purpose for ticket #88: a Paused ticket used to resume on the very next cycle,
// so a real 5-hour limit looped every few minutes. Now nothing resumes or starts until the resume time.
test("6: a usage limit pauses the ticket; nothing resumes or starts until the resume time, then it resumes to where it came from", async () => {
  const limit: AgentRunOutcome = { kind: "usage-limit", transcript: "" };
  const review = new FakeAgent(limit);
  const build = new FakeAgent(result("build", 14, "blocked", "why"));
  const { board, logs, cycle } = setup(
    [fakeTicket({ number: 12, status: "QA" }), fakeTicket({ number: 13, status: "QA" }), fakeTicket({ number: 14, status: "Ready" })],
    { review, build },
  );
  await cycle();
  assert.equal(status(board, 12), "Paused");
  assert.equal(board.callsFor(12, "setRound").length, 0);
  assert.ok(logs.includes(`- usage limit backoff: no agent starts until ${minutesLater(30).toISOString()}`), logs.join("\n"));
  board.tickets.set(15, fakeTicket({ number: 15, status: "Ready" }));

  await cycle({ at: minutesLater(1) });
  assert.equal(status(board, 12), "Paused");
  assert.equal(board.callsFor(12, "move").length, 1);
  assert.equal(review.runs.length, 1);
  assert.equal(build.runs.length, 1);

  await cycle({ at: minutesLater(30) });
  assert.equal(status(board, 12), "QA");
  assert.deepEqual(board.callsFor(12, "move")[1]!.args, ["QA", "resumed after usage limit"]);
  assert.equal(board.callsFor(12, "setRound").length, 0);
  assert.deepEqual(review.runs.map((r) => r.ticket.number), [12, 12]);
  assert.deepEqual(build.runs.map((r) => r.ticket.number), [14, 15]);
});

test("6b: backoff doubles per usage limit in a row from 30 minutes, stays at 300, and a non-limit run resets it", async () => {
  const review = new FakeAgent();
  const limit = (): AgentRunOutcome => ({ kind: "usage-limit", transcript: "" });
  review.fallback = limit;
  const { board, backoff, cycle } = setup([fakeTicket({ number: 12, status: "QA" })], { review, settings: reviewOnly });
  let at = NOW;
  const gaps: number[] = [];
  const step = async () => {
    await cycle({ at });
    const next = backoff.resumeAt!;
    gaps.push((next.getTime() - at.getTime()) / 60_000);
    at = next;
  };
  for (let i = 0; i < 7; i++) await step();
  assert.deepEqual(gaps, [30, 60, 120, 240, 300, 300, 300]);
  assert.equal(review.runs.length, 7);

  review.fallback = () => ({ kind: "no-result", error: "no FOREMAN-RESULT block", transcript: "" });
  await cycle({ at }); // resumes #12 and runs it with no usage limit
  assert.equal(status(board, 12), "QA");
  review.fallback = limit;
  gaps.length = 0;
  await step();
  assert.deepEqual(gaps, [30]);
});

test("6c: backoff uses the reset time read from the limit message", async () => {
  const review = new FakeAgent({ kind: "usage-limit", resetAt: minutesLater(95), transcript: "" });
  const { backoff, cycle } = setup([fakeTicket({ number: 12, status: "QA" })], { review, settings: reviewOnly });
  await cycle();
  assert.equal(backoff.resumeAt?.toISOString(), minutesLater(95).toISOString());
  await cycle({ at: minutesLater(94) });
  assert.equal(review.runs.length, 1);
  await cycle({ at: minutesLater(95) });
  assert.equal(review.runs.length, 2);
});

test("6d: backoff keeps merging, promoting, closing and releasing stale claims, and starts no agent", async () => {
  const review = new FakeAgent({ kind: "usage-limit", transcript: "" });
  const build = new FakeAgent();
  const { board, pulls, cycle } = setup([fakeTicket({ number: 12, status: "QA" })], { review, build, settings: reviewOnly });
  await cycle();
  assert.equal(status(board, 12), "Paused");

  const later = minutesLater(1);
  board.tickets.set(1, fakeTicket({ number: 1, status: "Done" }));
  board.tickets.set(3, fakeTicket({ number: 3, status: "Backlog", deps: [1] }));
  board.tickets.set(5, fakeTicket({ number: 5, status: "QA", claim: { by: "r0", stage: "review", at: minutesAgo(61) } }));
  board.tickets.set(22, fakeTicket({ number: 22, status: "QA", passedSha: "abc" }));
  pulls.open(22, 30).headSha = "abc";
  pulls.ci.set("abc", "green");
  await cycle({ at: later });
  assert.deepEqual(pulls.merges, [[30, "abc"]]);
  assert.equal(status(board, 22), "Done");
  assert.equal(status(board, 3), "Ready");
  assert.equal(board.callsFor(1, "close").length, 1);
  assert.match(board.callsFor(5, "release")[0]!.args[0] as string, /^stale claim by r0/);
  assert.equal(status(board, 12), "Paused");
  assert.equal(review.runs.length + build.runs.length, 1);
});

test("7: crashes record failed runs; the third moves to Needs human; a wrong-number result moves nothing", async () => {
  const crash: AgentRunOutcome = { kind: "crashed", error: "exit 1", transcript: "" };
  const build = new FakeAgent(crash, crash, crash, result("build", 99, "built"));
  const { board, cycle } = setup([fakeTicket({ number: 13, status: "Ready" })], { build });

  await cycle();
  assert.equal(status(board, 13), "In progress");
  assert.equal(board.tickets.get(13)!.failedRuns, 1);
  await cycle();
  assert.equal(status(board, 13), "In progress");
  assert.equal(board.tickets.get(13)!.failedRuns, 2);
  await cycle();
  assert.equal(status(board, 13), "Needs human");
  assert.equal(lastMoveReason(board, 13), "3 runs in a row without a valid result");

  board.tickets.set(14, fakeTicket({ number: 14, status: "In progress" }));
  await cycle();
  assert.equal(board.callsFor(14, "recordRunFailed").length, 1);
  assert.equal(board.callsFor(14, "move").length, 0);
  assert.equal(status(board, 14), "In progress");
});

test("7e: a login outcome records no failed run, moves nothing past In progress and releases the claim", async () => {
  const login: AgentRunOutcome = { kind: "login", error: "exit 1: Not logged in", transcript: "" };
  const build = new FakeAgent(login, login, login);
  const { board, logs, cycle } = setup([fakeTicket({ number: 18, status: "Ready" })], { build });
  await cycle();
  assert.equal(status(board, 18), "In progress");
  assert.deepEqual(board.callsFor(18, "move").map((c) => c.args[0]), ["In progress"]);
  assert.equal(board.callsFor(18, "recordRunFailed").length, 0);
  assert.equal(board.tickets.get(18)!.claim, undefined);
  assert.ok(logs.includes("#18 agent login: sign in again with claude auth login"));

  // Even with 2 failed runs already, login outcomes never reach Needs human.
  for (let i = 0; i < 2; i++) board.addComment(18, formatRunFailed("crash"), RUNNER_LOGIN);
  await cycle();
  await cycle();
  assert.equal(build.runs.length, 3);
  assert.equal(status(board, 18), "In progress");
  assert.equal(board.tickets.get(18)!.failedRuns, 2);
  assert.equal(board.callsFor(18, "recordRunFailed").length, 0);
});

test("7b: a thrown error from the agent or worktree counts as a failed run", async () => {
  const build = new FakeAgent(() => {
    throw new Error("spawn failed");
  });
  const { board, cycle } = setup([fakeTicket({ number: 15, status: "In progress" })], { build });
  await cycle();
  assert.equal(board.callsFor(15, "recordRunFailed").length, 1);
  assert.equal(board.tickets.get(15)!.claim, undefined);
});

test("7c: a merge conflict from prepare moves the ticket to Needs human with no failed run", async () => {
  const { board, build, worktrees, logs, cycle } = setup([fakeTicket({ number: 16, status: "In progress", round: 2, failedRuns: 1 })]);
  worktrees.prepare = async () => {
    throw new MergeConflictError("merge conflict with main on foreman/ticket-16");
  };
  await cycle();
  assert.equal(status(board, 16), "Needs human");
  assert.equal(lastMoveReason(board, 16), "merge conflict with main");
  assert.equal(board.callsFor(16, "recordRunFailed").length, 0);
  assert.equal(build.runs.length, 0);
  assert.equal(board.tickets.get(16)!.claim, undefined);
  assert.ok(logs.some((l) => l.startsWith("#16 move Needs human: merge conflict with main")));
});

// Rewritten on purpose for ticket #91: a single prepare error used to be a failed run. It is
// usually git or the network, so now it is retried next cycle; only 3 in a row count (see "prepare failed").
test("7d: any other prepare error is not a failed run and leaves the status alone", async () => {
  const { board, build, worktrees, logs, cycle } = setup([fakeTicket({ number: 17, status: "In progress", failedRuns: 1 })]);
  worktrees.prepare = async () => {
    throw new Error("git fetch origin failed (exit 128): could not read from remote");
  };
  await cycle();
  assert.equal(status(board, 17), "In progress");
  assert.equal(board.callsFor(17, "move").length, 0);
  assert.equal(board.callsFor(17, "recordRunFailed").length, 0);
  assert.equal(board.tickets.get(17)!.failedRuns, 1);
  assert.equal(build.runs.length, 0);
  assert.equal(board.tickets.get(17)!.claim, undefined);
  assert.ok(logs.includes("#17 prepare failed: git fetch origin failed (exit 128): could not read from remote (1 in a row)"), logs.join("\n"));
});

test("prepare failed: two in a row record no failed run; the third records one; a good prepare resets the count", async () => {
  const build = new FakeAgent();
  build.fallback = () => result("build", 17, "blocked", "why");
  const { board, worktrees, logs, cycle } = setup([fakeTicket({ number: 17, status: "In progress" })], { build });
  const realPrepare = worktrees.prepare.bind(worktrees);
  let failing = true;
  worktrees.prepare = async (n, stage) => {
    if (failing) throw new Error("git fetch origin timed out after 120s");
    return realPrepare(n, stage);
  };
  await cycle();
  await cycle();
  assert.equal(board.callsFor(17, "recordRunFailed").length, 0);
  assert.equal(logs.filter((l) => l.startsWith("#17 prepare failed: git fetch origin timed out")).length, 2);
  assert.equal(build.runs.length, 0);

  await cycle();
  assert.equal(board.callsFor(17, "recordRunFailed").length, 1);
  assert.match(board.callsFor(17, "recordRunFailed")[0]!.args[0] as string, /prepare failed 3 times in a row: git fetch origin timed out/);
  assert.equal(board.tickets.get(17)!.failedRuns, 1);
  assert.equal(status(board, 17), "In progress");

  // The count starts again: one more error records nothing, then a good prepare clears it.
  await cycle();
  assert.equal(board.callsFor(17, "recordRunFailed").length, 1);
  failing = false;
  await cycle();
  assert.equal(build.runs.length, 1);
});

test("result lost: a move that fails once is retried and the ticket ends moved", async () => {
  const build = new FakeAgent(result("build", 21, "blocked", "why"));
  const { board, logs, cycle } = setup([fakeTicket({ number: 21, status: "In progress" })], { build });
  board.failAfter("move", 0);
  await cycle();
  assert.equal(status(board, 21), "Needs human");
  assert.equal(board.callsFor(21, "move").length, 2);
  assert.ok(!logs.some((l) => l.includes("result lost")), logs.join("\n"));
});

test("result lost: a move that fails twice logs result lost, and the agent is not run again in that cycle", async () => {
  const build = new FakeAgent(result("build", 21, "blocked", "why"));
  const { board, logs, cycle } = setup([fakeTicket({ number: 21, status: "In progress" })], { build });
  board.failAfter("move", 0, 2);
  await cycle();
  assert.equal(status(board, 21), "In progress");
  assert.equal(board.callsFor(21, "move").length, 2);
  assert.equal(build.runs.length, 1);
  assert.ok(logs.includes("#21 result lost: blocked: why (fake failure)"), logs.join("\n"));
  assert.equal(board.tickets.get(21)!.claim, undefined);
});

test("round after move: a review fail whose move fails both tries never sets the round", async () => {
  const review = new FakeAgent(result("review", 30, "fail", "broken"));
  const { board, logs, cycle } = setup([fakeTicket({ number: 30, status: "QA" })], { review });
  board.failAfter("move", 0, 2);
  await cycle();
  assert.equal(board.callsFor(30, "setRound").length, 0);
  assert.equal(board.tickets.get(30)!.round, 1);
  assert.equal(status(board, 30), "QA");
  assert.ok(logs.includes("#30 result lost: fail: broken (fake failure)"), logs.join("\n"));
});

test("round after move: on a review fail the round is set after the move", async () => {
  const review = new FakeAgent(result("review", 30, "fail", "broken"));
  const { board, cycle } = setup([fakeTicket({ number: 30, status: "QA" })], { review });
  await cycle();
  const methods = board.callsFor(30).map((c) => c.method).filter((m) => m === "move" || m === "setRound");
  assert.deepEqual(methods, ["move", "setRound"]);
});

test("8: a claim left by a killed runner is released once stale and picked again in the same cycle", async () => {
  const review = new FakeAgent(result("review", 14, "pass"));
  const { board, cycle } = setup(
    [fakeTicket({ number: 14, status: "QA", claim: { by: "old-runner", stage: "review", at: minutesAgo(61) } })],
    { review },
  );
  await cycle({ runnerId: "new-runner" });
  const methods = board.callsFor(14).filter((c) => c.method !== "get").map((c) => c.method);
  // The pass has no report, so it is rejected as a failed run.
  assert.deepEqual(methods, ["release", "claim", "comments", "recordRunFailed", "release"]);
  assert.match(board.callsFor(14, "release")[0]!.args[0] as string, /^stale claim by old-runner/);
  assert.deepEqual(board.callsFor(14, "claim")[0]!.args, ["review", "new-runner"]);
  assert.equal(review.runs.length, 1);
});

test("9: dry run writes nothing and logs one would line per action", async () => {
  const build = new FakeAgent();
  const review = new FakeAgent();
  const { board, worktrees, logs, cycle } = setup(
    [
      fakeTicket({ number: 1, status: "Done" }),
      fakeTicket({ number: 2, status: "Paused", pausedFrom: "In progress", claim: undefined }),
      fakeTicket({ number: 3, status: "Backlog", deps: [1] }),
      fakeTicket({ number: 4, status: "Done", claim: { by: "x", stage: "build", at: minutesAgo(90) } }),
      fakeTicket({ number: 5, status: "Ready" }),
    ],
    { build, review },
  );
  await cycle({ dryRun: true });
  assert.equal(board.writes.length, 0);
  assert.equal(worktrees.calls.length, 0);
  assert.equal(build.runs.length + review.runs.length, 0);
  for (const w of ["would resume", "would promote", "would release", "would start build"]) {
    assert.equal(logs.filter((l) => l.includes(w)).length, 1, `${w} in ${logs.join("\n")}`);
  }
  assert.ok(logs.every((l) => l.includes("would ")));
});

test("10: secrets never reach the board or the log", async () => {
  const build = new FakeAgent(result("build", 40, "blocked", "saw tok-123"));
  const { board, logs, cycle } = setup([fakeTicket({ number: 40, status: "Ready" })], {
    build,
    secrets: ["tok-123"],
  });
  await cycle();
  assert.ok(board.texts.every((t) => !t.includes("tok-123")));
  assert.ok(logs.every((l) => !l.includes("tok-123")));
  assert.match(lastMoveReason(board, 40) as string, /\*\*\*/);
});

// Ticket #24: diff check after a build, evidence check on a pass, merge on green CI.

test("24.3: a pass without a report stays in QA as a failed run and is reviewed again", async () => {
  const review = new FakeAgent(result("review", 20, "pass"), result("review", 20, "pass"));
  const { board, cycle } = setup([fakeTicket({ number: 20, status: "QA" })], { review });
  // A report from before this run's claim does not count.
  board.addComment(20, report([["1", "pass", OK_EVIDENCE]]), RUNNER_LOGIN);
  await cycle();
  assert.equal(status(board, 20), "QA");
  const failed = board.callsFor(20, "recordRunFailed");
  assert.equal(failed.length, 1);
  assert.match(failed[0]!.args[0] as string, /^pass rejected: no PASS report$/);
  assert.equal(board.callsFor(20, "recordPassed").length, 0);

  await cycle();
  assert.equal(review.runs.length, 2);
});

test("24.4: a pass with full evidence records the tested sha and does not merge yet", async () => {
  const review = new FakeAgent();
  const { board, worktrees, pulls, cycle } = setup([fakeTicket({ number: 21, status: "QA", cases: ["1", "2"] })], { review });
  worktrees.headSha = "abc";
  pulls.open(21, 31);
  pulls.ci.set("abc", "green");
  review.queue.push(passWith(board, 21, report([["1", "pass", OK_EVIDENCE], ["2", "pass", OK_EVIDENCE]])));
  await cycle();
  assert.deepEqual(board.callsFor(21, "recordPassed").map((c) => c.args), [["abc"]]);
  assert.equal(status(board, 21), "QA");
  assert.equal(board.tickets.get(21)!.passedSha, "abc");
  assert.equal(pulls.merges.length, 0);
});

test("24.4b: a pass missing evidence for one case names it", async () => {
  const review = new FakeAgent();
  const { board, cycle } = setup([fakeTicket({ number: 21, status: "QA", cases: ["1", "2"] })], { review });
  review.queue.push(passWith(board, 21, report([["1", "pass", OK_EVIDENCE], ["2", "pass", "n/a"]])));
  await cycle();
  assert.deepEqual(board.callsFor(21, "recordRunFailed")[0]!.args, ["pass rejected: no evidence for test case 2"]);
  assert.equal(board.callsFor(21, "recordPassed").length, 0);
});

test("24.5: a passed ticket merges at the recorded sha only when CI is green", async () => {
  const { board, pulls, cycle } = setup([fakeTicket({ number: 22, status: "QA", passedSha: "abc" })]);
  pulls.open(22, 30).headSha = "abc";
  pulls.ci.set("abc", "pending");
  await cycle();
  assert.equal(pulls.merges.length, 0);
  assert.equal(status(board, 22), "QA");
  pulls.ci.set("abc", "green");
  await cycle();
  assert.deepEqual(pulls.merges, [[30, "abc"]]);
  assert.equal(status(board, 22), "Done");
  assert.equal(lastMoveReason(board, 22), "merged #30 at abc");
});

// Rewritten on purpose for ticket #87: a rejected merge used to leave the ticket waiting in QA forever.
test("24.5b: a rejected merge is logged and the ticket goes to Needs human with the reason", async () => {
  const { board, pulls, logs, cycle } = setup([fakeTicket({ number: 22, status: "QA", passedSha: "abc" })]);
  pulls.open(22, 30).headSha = "abc";
  pulls.ci.set("abc", "green");
  pulls.mergeError = new Error("405 head moved");
  await cycle();
  assert.equal(pulls.merges.length, 1);
  assert.equal(status(board, 22), "Needs human");
  assert.equal(lastMoveReason(board, 22), "merge rejected: 405 head moved");
  assert.ok(logs.includes("#22 merge failed: 405 head moved"), logs.join("\n"));
});

// Ticket #87: a passed ticket merges or goes to Needs human, never waits forever.

/** A QA ticket #40 passed on "abc" 10 minutes ago, with open pull request #50 at `headSha`. */
function passedSetup(opts: { headSha?: string; passedMinutesAgo?: number; settings?: Settings } = {}) {
  const ticket = fakeTicket({ number: 40, status: "QA", passedSha: "abc", passedAt: minutesAgo(opts.passedMinutesAgo ?? 10) });
  const s = setup([ticket], opts.settings ? { settings: opts.settings } : {});
  s.pulls.open(40, 50).headSha = opts.headSha ?? "abc";
  return s;
}

const neverMerged = (pulls: FakePulls) => assert.equal(pulls.merges.length, 0);

test("87.1: CI red moves the ticket to Needs human and never merges", async () => {
  const { board, pulls, cycle } = passedSetup();
  pulls.ci.set("abc", "red");
  await cycle();
  neverMerged(pulls);
  assert.equal(status(board, 40), "Needs human");
  assert.equal(lastMoveReason(board, 40), "CI red on abc");
});

test("87.2: a PR head moved after the review goes to Needs human without checking CI or merging", async () => {
  const { board, pulls, cycle } = passedSetup({ headSha: "def" });
  pulls.ci.set("abc", "green");
  await cycle();
  neverMerged(pulls);
  assert.equal(pulls.calls.filter((c) => c.method === "ciStatus").length, 0);
  assert.equal(status(board, 40), "Needs human");
  assert.equal(lastMoveReason(board, 40), "PR head moved after the review");
});

test("87.3: a pull request closed unmerged goes to Needs human", async () => {
  const { board, pulls, cycle } = passedSetup();
  pulls.byTicket.get(40)!.state = "closed";
  pulls.ci.set("abc", "green");
  await cycle();
  neverMerged(pulls);
  assert.equal(status(board, 40), "Needs human");
  assert.equal(lastMoveReason(board, 40), "pull request closed without merging");
});

test("87.4: CI pending too long goes to Needs human after ciTimeoutMin; before that it only waits", async () => {
  const cfg = { ...settings, ciTimeoutMin: 30 };
  const early = passedSetup({ passedMinutesAgo: 29, settings: cfg });
  await early.cycle();
  assert.equal(status(early.board, 40), "QA");
  assert.equal(early.board.callsFor(40, "move").length, 0);
  assert.ok(early.logs.includes("#40 waiting: CI pending on abc"), early.logs.join("\n"));

  const late = passedSetup({ passedMinutesAgo: 31, settings: cfg });
  await late.cycle();
  neverMerged(late.pulls);
  assert.equal(status(late.board, 40), "Needs human");
  assert.equal(lastMoveReason(late.board, 40), "CI pending for more than 30 min");
});

test("87.4c: CI pending for exactly ciTimeoutMin still waits; only longer goes to Needs human", async () => {
  const exact = passedSetup({ passedMinutesAgo: 30, settings: { ...settings, ciTimeoutMin: 30 } });
  await exact.cycle();
  assert.equal(status(exact.board, 40), "QA");
  assert.equal(exact.board.callsFor(40, "move").length, 0);
});

test("87.4b: CI pending too long counts from the time the runner recorded the pass", async () => {
  const review = new FakeAgent();
  const { board, pulls, cycle } = setup([fakeTicket({ number: 41, status: "QA" })], { review });
  pulls.open(41, 51).headSha = "abc123";
  review.queue.push(passWith(board, 41, report([["1", "pass", OK_EVIDENCE]])));
  await cycle();
  assert.equal(board.tickets.get(41)!.passedAt?.toISOString(), NOW.toISOString());
});

test("87.5: a pull request behind main waits, is not merged and not moved", async () => {
  const { board, pulls, logs, cycle } = passedSetup();
  pulls.ci.set("abc", "green");
  pulls.upToDateByPr.set(50, "behind");
  await cycle();
  neverMerged(pulls);
  assert.equal(status(board, 40), "QA");
  assert.equal(board.callsFor(40, "move").length, 0);
  assert.ok(logs.includes("#40 waiting: behind main, waiting for the branch update and CI"), logs.join("\n"));
});

test("87.6: a pull request that is neither clean nor behind waits and is not merged", async () => {
  const { board, pulls, logs, cycle } = passedSetup();
  pulls.ci.set("abc", "green");
  pulls.upToDateByPr.set(50, "other");
  await cycle();
  neverMerged(pulls);
  assert.equal(status(board, 40), "QA");
  assert.ok(logs.includes("#40 waiting: #50 is not mergeable yet"), logs.join("\n"));
});

test("87.7: supervised mode still only waits for a human on red CI or a moved head", async () => {
  const { board, pulls, logs, cycle } = passedSetup({ headSha: "def", settings: { ...settings, autonomy: "supervised" } });
  pulls.ci.set("abc", "red");
  await cycle();
  neverMerged(pulls);
  assert.equal(status(board, 40), "QA");
  assert.ok(logs.includes("#40 waiting: for a human to merge"), logs.join("\n"));
});

test("87.8: dry run logs would move Needs human and writes nothing", async () => {
  const { board, pulls, logs, cycle } = passedSetup();
  pulls.ci.set("abc", "red");
  await cycle({ dryRun: true });
  assert.equal(board.writes.length, 0);
  assert.ok(logs.includes("#40 would move Needs human: CI red on abc"), logs.join("\n"));
});

test("24.5c: dry run logs would merge or the waiting line and writes nothing", async () => {
  const { board, pulls, logs, cycle } = setup([
    fakeTicket({ number: 22, status: "QA", passedSha: "abc" }),
    fakeTicket({ number: 23, status: "QA", passedSha: "def" }),
  ]);
  pulls.open(22, 30).headSha = "abc";
  pulls.open(23, 31).headSha = "def";
  pulls.ci.set("abc", "green");
  await cycle({ dryRun: true });
  assert.equal(board.writes.length, 0);
  assert.equal(pulls.merges.length, 0);
  assert.ok(logs.includes("#22 would merge: #30 at abc, CI green"), logs.join("\n"));
  assert.ok(logs.includes("#23 waiting: CI pending on def"), logs.join("\n"));
});

test("24.6: supervised mode never merges and moves to Done once a human merged", async () => {
  const { board, pulls, cycle } = setup([fakeTicket({ number: 23, status: "QA", passedSha: "abc" })], {
    settings: { ...settings, autonomy: "supervised" },
  });
  const pr = pulls.open(23, 33);
  pulls.ci.set("abc", "green");
  await cycle();
  assert.equal(status(board, 23), "QA");
  pulls.byTicket.set(23, { ...pr, state: "merged" });
  await cycle();
  assert.equal(pulls.merges.length, 0);
  assert.equal(status(board, 23), "Done");
  assert.equal(lastMoveReason(board, 23), "pull request #33 merged");
});

test("24.7: after a build, outside files get one comment; a diff over maxDiffLines goes to Needs human", async () => {
  for (const [lines, to] of [[120, "QA"], [601, "Needs human"]] as const) {
    const build = new FakeAgent(result("build", 24, "built"));
    const { board, pulls, cycle } = setup([fakeTicket({ number: 24, status: "Ready", files: ["src/a.ts"] })], { build });
    pulls.open(24, 40, { paths: ["src/a.ts", "src/b.ts"], changedLines: lines });
    await cycle();
    const comments = board.callsFor(24, "comment").map((c) => c.args[0] as string);
    assert.equal(comments.length, 1);
    assert.ok(comments[0]!.startsWith('Files outside "Files likely touched":'));
    assert.ok(comments[0]!.includes("src/b.ts") && !comments[0]!.includes("src/a.ts"));
    assert.equal(status(board, 24), to);
    if (to === "Needs human") assert.equal(lastMoveReason(board, 24), "diff of 601 lines exceeds maxDiffLines 600");
  }
});

test("24.7b: no comment when every file is listed", async () => {
  const build = new FakeAgent(result("build", 24, "built"));
  const { board, pulls, cycle } = setup([fakeTicket({ number: 24, status: "Ready", files: ["src/a.ts"] })], { build });
  pulls.open(24, 40, { paths: ["src/a.ts"], changedLines: 5 });
  await cycle();
  assert.equal(board.callsFor(24, "comment").length, 0);
  assert.equal(status(board, 24), "QA");
});

test("24.8: built with no open pull request is a failed run", async () => {
  const build = new FakeAgent(result("build", 25, "built"));
  const { board, cycle } = setup([fakeTicket({ number: 25, status: "Ready" })], { build });
  await cycle();
  assert.deepEqual(board.callsFor(25, "recordRunFailed")[0]!.args, ["built but no open pull request on foreman/ticket-25"]);
  assert.equal(status(board, 25), "In progress");
});

test("24.9: a new runner carries a recorded pass on to the merge from the board alone", async () => {
  const build = new FakeAgent();
  const review = new FakeAgent();
  const { board, pulls, cycle } = setup([fakeTicket({ number: 26, status: "QA", passedSha: "def" })], { build, review });
  pulls.open(26, 36).headSha = "def";
  pulls.ci.set("def", "green");
  await cycle({ runnerId: "fresh-runner" });
  assert.deepEqual(pulls.merges, [[36, "def"]]);
  assert.equal(status(board, 26), "Done");
  assert.equal(build.runs.length + review.runs.length, 0);
});

// Ticket #48: Done closes the issue, and a failed close is retried.

test("48.1: a runner squash merge ends Done with the issue closed", async () => {
  const { board, pulls, cycle } = setup([fakeTicket({ number: 27, status: "QA", passedSha: "abc" })]);
  pulls.open(27, 37).headSha = "abc";
  pulls.ci.set("abc", "green");
  await cycle();
  assert.deepEqual(pulls.merges, [[37, "abc"]]);
  assert.equal(status(board, 27), "Done");
  assert.equal(board.callsFor(27, "close").length, 1);
  assert.ok(board.closedNumbers.has(27));
});

test("48.2: a human merge in supervised mode ends Done with the issue closed", async () => {
  const { board, pulls, cycle } = setup([fakeTicket({ number: 28, status: "QA", passedSha: "abc" })], {
    settings: { ...settings, autonomy: "supervised" },
  });
  pulls.open(28, 38).state = "merged";
  await cycle();
  assert.equal(pulls.merges.length, 0);
  assert.equal(status(board, 28), "Done");
  assert.equal(board.callsFor(28, "close").length, 1);
  assert.ok(board.closedNumbers.has(28));
});

test("48.3: a failed close is logged and the next cycle closes the issue without merging again", async () => {
  const { board, pulls, logs, cycle } = setup([fakeTicket({ number: 29, status: "QA", passedSha: "abc" })]);
  pulls.open(29, 39).headSha = "abc";
  pulls.ci.set("abc", "green");
  board.closeError = new Error("502 Bad Gateway");
  await cycle();
  assert.equal(status(board, 29), "Done");
  assert.ok(!board.closedNumbers.has(29));
  assert.ok(logs.includes("#29 move Done failed: 502 Bad Gateway"), logs.join("\n"));
  delete board.closeError;
  await cycle();
  assert.ok(board.closedNumbers.has(29));
  assert.equal(board.callsFor(29, "close").length, 2);
  assert.equal(pulls.merges.length, 1);
  assert.ok(logs.some((l) => l.startsWith("#29 close: ")), logs.join("\n"));
  await cycle();
  assert.equal(board.callsFor(29, "close").length, 2, "a closed issue is not listed again");
});

test("48.4: dry run logs would close for an open Done ticket and writes nothing", async () => {
  const { board, logs, cycle } = setup([fakeTicket({ number: 30, status: "Done" }), fakeTicket({ number: 31, status: "QA" })]);
  await cycle({ dryRun: true });
  assert.equal(board.writes.length, 0);
  assert.equal(board.closedNumbers.size, 0);
  assert.equal(logs.filter((l) => l.startsWith("#30 would close")).length, 1, logs.join("\n"));
  assert.ok(!logs.some((l) => l.startsWith("#31 would close")));
});

test("a leftover worktree that prepare removed is logged before the run", async () => {
  const build = new FakeAgent(result("build", 19, "built"));
  const { worktrees, logs, cycle } = setup([fakeTicket({ number: 19, status: "Ready" })], { build });
  worktrees.removed = ["/runs/ticket-19-build-1"];
  await cycle();
  const i = logs.indexOf("#19 remove leftover worktree: /runs/ticket-19-build-1");
  assert.ok(i >= 0, logs.join("\n"));
  assert.equal(logs[i + 1], "#19 skills from origin/main: /runs/ticket-19-build");
  assert.ok(logs[i + 2]!.startsWith("#19 run build:"));
});

// Ticket #86: the build prompt carries the runner's own latest review report.

const failReport = (note: string) =>
  ["Result: FAIL", "Round: 1", "", "| # | Result | Evidence |", "|---|--------|----------|", `| 1 | fail | ${note} |`].join("\n");

test("86.1: build prompt of a returned ticket carries the latest runner FAIL report", async () => {
  const build = new FakeAgent(result("build", 50, "built"));
  const { board, cycle } = setup([fakeTicket({ number: 50, status: "In progress", round: 2 })], { build });
  board.addComment(50, failReport("first"), RUNNER_LOGIN);
  board.addComment(50, failReport("second"), RUNNER_LOGIN);
  board.addComment(50, "Result: PASS\nnot a fail report", RUNNER_LOGIN);
  await cycle();
  const report = build.runs[0]!.reviewReport;
  assert.ok(report?.includes("second"), report);
  assert.ok(!report?.includes("first"));
});

test("86.2: an outsider report never reaches the build prompt", async () => {
  const build = new FakeAgent(result("build", 51, "built"));
  const { board, cycle } = setup([fakeTicket({ number: 51, status: "In progress", round: 2 })], { build });
  board.addComment(51, failReport("genuine"), RUNNER_LOGIN);
  board.addComment(51, failReport("injected"), "outsider");
  await cycle();
  const report = build.runs[0]!.reviewReport;
  assert.ok(report?.includes("genuine"), report);
  assert.ok(!report?.includes("injected"));
});

test("86.2b: an outsider report alone gives no report", async () => {
  const build = new FakeAgent(result("build", 52, "built"));
  const { board, cycle } = setup([fakeTicket({ number: 52, status: "In progress", round: 2 })], { build });
  board.addComment(52, failReport("injected"), "outsider");
  await cycle();
  assert.equal(build.runs[0]!.reviewReport, undefined);
});

test("86.3: a round 1 build gets no report, even with a runner FAIL comment", async () => {
  const build = new FakeAgent(result("build", 53, "built"));
  const { board, cycle } = setup([fakeTicket({ number: 53, status: "Ready" })], { build });
  board.addComment(53, failReport("stale"), RUNNER_LOGIN);
  await cycle();
  assert.equal(build.runs.length, 1);
  assert.equal(build.runs[0]!.round, 1);
  assert.equal(build.runs[0]!.reviewReport, undefined);
  assert.equal(board.callsFor(53, "comments").length, 0);
});

test("86.6: report read failed: the build still runs without a report and the failure is logged", async () => {
  const build = new FakeAgent(result("build", 54, "built"));
  const { board, logs, cycle } = setup([fakeTicket({ number: 54, status: "In progress", round: 2 })], { build });
  board.addComment(54, failReport("unread"), RUNNER_LOGIN);
  board.commentsError = new Error("GET comments failed: 502");
  await cycle();
  assert.equal(build.runs.length, 1);
  assert.equal(build.runs[0]!.reviewReport, undefined);
  assert.ok(logs.includes("#54 report read failed: GET comments failed: 502"), logs.join("\n"));
});
