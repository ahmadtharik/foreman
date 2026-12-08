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
import { analyzeRun, type PullInput, type TicketInput } from "../src/report/analyze.ts";

const cl = () => formatClaim({ by: "r1", stage: "build", at: new Date(0) });
const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m));
const tl = (bodies: string[]) => bodies.map((body, i) => ({ body, createdAt: at(i) }));
const tm = (rows: [number, string][]) => rows.map(([m, body]) => ({ body, createdAt: at(m) }));
const moves = (t: { timeline: { event: { kind: string }; byRunner?: boolean }[] }) =>
  t.timeline.filter((e) => e.event.kind === "move").map((e) => e.byRunner);
const pr = (n: number, state: PullInput["state"], additions: number, deletions: number): PullInput => ({
  number: n,
  url: `https://github.com/acme/w/pull/${n}`,
  state,
  additions,
  deletions,
});

test("analyzeRun counts two failed runs and a Needs human", () => {
  const comments = tl([
    mv("Backlog", "Ready", "all dependencies Done"),
    cl(),
    mv("Ready", "In progress", "build started"),
    rf("crashed: exit 1"),
    rel("build run finished"),
    cl(),
    rf("timeout: agent ran past 45 min"),
    rel("build run finished"),
    cl(),
    mv("In progress", "Needs human", "blocked: needs a secret"),
    rel("build run finished"),
  ]);
  const t = analyzeRun("900", [{ number: 1, title: "A", status: "Needs human", createdAt: at(0), comments }]).tickets[0]!;
  assert.equal(t.failedRuns, 2);
  assert.equal(t.needsHuman, 1);
  assert.equal(t.rounds, 1);
  assert.equal(t.doneWithoutHuman, false);
  assert.deepEqual(moves(t), [true, true, true]);
  assert.ok(t.timeline.filter((e) => e.event.kind !== "move").every((e) => !("byRunner" in e)));
});

test("analyzeRun marks a move out of Needs human outside a claim as human", () => {
  const comments = tl([
    mv("Backlog", "Ready", "all dependencies Done"),
    cl(),
    mv("Ready", "In progress", "build started"),
    mv("In progress", "Needs human", "blocked: needs a secret"),
    rel("build run finished"),
    mv("Needs human", "Ready", "fixed the secret by hand"),
    cl(),
    mv("Ready", "In progress", "build started"),
    mv("In progress", "QA", "built"),
    rel("build run finished"),
    cl(),
    rd(2),
    mv("QA", "In progress", "fail: case 2"),
    rel("review run finished"),
    cl(),
    mv("In progress", "QA", "built"),
    rel("build run finished"),
    cl(),
    ps("abc123"),
    rel("review run finished"),
    mv("QA", "Done", "merged #9 at abc123"),
  ]);
  const t = analyzeRun("900", [{ number: 1, title: "A", status: "Done", createdAt: at(0), comments }]).tickets[0]!;
  assert.equal(t.rounds, 2);
  assert.equal(t.needsHuman, 1);
  assert.deepEqual(t.readyAt, at(0));
  assert.deepEqual(t.doneAt, at(20));
  assert.equal(t.readyToDoneMs, 1_200_000);
  assert.equal(t.doneWithoutHuman, false);
  const human = t.timeline.filter((e) => e.byRunner === false).map((e) => (e.event.kind === "move" ? e.event.reason : ""));
  assert.deepEqual(human, ["fixed the secret by hand"]);
});

test("analyzeRun ends a claim with no release at the next claim, or at the last comment", () => {
  const one = tl([
    cl(),
    mv("Ready", "In progress", "build started"),
    cl(),
    mv("In progress", "QA", "built"),
    rel("build run finished"),
    mv("QA", "In progress", "sent back by hand"),
  ]);
  const two = tl([
    mv("Backlog", "Ready", "all dependencies Done"),
    cl(),
    mv("Ready", "In progress", "build started"),
    mv("In progress", "Needs human", "moved while claimed"),
  ]);
  const r = analyzeRun("900", [
    { number: 1, title: "A", status: "In progress", createdAt: at(0), comments: one },
    { number: 2, title: "B", status: "Needs human", createdAt: at(0), comments: two },
  ]);
  assert.deepEqual(r.tickets.map(moves), [
    [true, true, false],
    [true, true, true],
  ]);
});

test("analyzeRun does not guess for a ticket with no machine-readable comments", () => {
  const bad = "<" + "!-- foreman " + JSON.stringify({ kind: "move" }) + " --" + ">";
  const r = analyzeRun("900", [
    { number: 5, title: "Plain", status: "Done", createdAt: at(0), comments: tl(["just a note", "Moved from Ready to QA: by hand", bad]) },
    { number: 6, title: "Empty", status: "Backlog", createdAt: at(0), comments: [] },
  ]);
  for (const t of r.tickets) {
    assert.equal(t.machineReadable, false);
    assert.deepEqual(t.timeline, []);
    assert.equal(t.doneWithoutHuman, false);
  }
  assert.equal(r.done, 1);
  assert.equal(r.doneWithoutHuman, 0);
  assert.equal(r.totalMs, undefined);
});

test("analyzeRun computes the summary numbers and leaves out total time while a ticket is not Done", () => {
  const a = tm([
    [2, mv("Backlog", "Ready", "all dependencies Done")],
    [3, cl()],
    [4, mv("Ready", "In progress", "build started")],
    [5, mv("In progress", "QA", "built")],
    [6, rel("build run finished")],
    [7, cl()],
    [8, ps("aaa111")],
    [9, rel("review run finished")],
    [10, mv("QA", "Done", "merged #10 at aaa111")],
  ]);
  const b = tm([
    [11, mv("Backlog", "Ready", "all dependencies Done")],
    [20, mv("Ready", "QA", "by hand")],
    [90, mv("QA", "Done", "pull request #11 merged")],
  ]);
  const t1: TicketInput = { number: 1, title: "A", status: "Done", createdAt: at(0), comments: a, pull: pr(10, "merged", 100, 5) };
  const t2: TicketInput = { number: 2, title: "B", status: "Done", createdAt: at(1), comments: b, pull: pr(11, "merged", 20, 3) };
  const t3: TicketInput = {
    number: 3,
    title: "C",
    status: "Ready",
    createdAt: at(1),
    comments: tm([
      [30, mv("Ready", "Paused", "usage limit reached")],
      [40, mv("Paused", "Ready", "resumed after usage limit")],
    ]),
    pull: pr(12, "open", 50, 0),
  };

  const done = analyzeRun("900", [t2, t1]);
  assert.equal(done.spec, "900");
  assert.equal(done.planned, 2);
  assert.equal(done.done, 2);
  assert.deepEqual(done.firstCreatedAt, at(0));
  assert.deepEqual(done.lastDoneAt, at(90));
  assert.equal(done.totalMs, 5_400_000);
  assert.equal(done.additions, 120);
  assert.equal(done.deletions, 8);
  assert.equal(done.doneWithoutHuman, 1);
  assert.equal(done.pauses, 0);
  assert.deepEqual(done.tickets.map((t) => t.number), [1, 2]);

  const open = analyzeRun("900", [t1, t2, t3]);
  assert.equal(open.planned, 3);
  assert.equal(open.done, 2);
  assert.equal(open.totalMs, undefined);
  assert.equal(open.lastDoneAt, undefined);
  assert.equal(open.additions, 120);
  assert.equal(open.deletions, 8);
  assert.equal(open.doneWithoutHuman, 1);
  assert.equal(open.pauses, 1);
  assert.deepEqual(open.tickets.map((t) => t.number), [1, 2, 3]);
});
