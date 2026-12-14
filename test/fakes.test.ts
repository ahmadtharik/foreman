import { test } from "node:test";
import assert from "node:assert/strict";
import { formatClaim, formatPassed, formatRound } from "../src/board/comments.ts";
import { FakeBoard, RUNNER_LOGIN, fakeTicket } from "./fakes.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const board = (...tickets: Parameters<typeof fakeTicket>[0][]) => new FakeBoard(tickets.map(fakeTicket), { now: () => NOW });

test("FakeBoard ignores a passed marker from an outsider", async () => {
  const b = board({ number: 1, status: "QA" });
  b.addComment(1, formatPassed("deadbeef"), "outsider");
  assert.equal((await b.get(1)).passedSha, undefined);
});

test("FakeBoard ignores claim and round markers from an outsider", async () => {
  const b = board({ number: 1, status: "Ready" });
  b.addComment(1, formatClaim({ by: "x", stage: "build", at: NOW }));
  b.addComment(1, formatRound(3), "outsider");
  const t = await b.get(1);
  assert.equal(t.claim, undefined);
  assert.equal(t.round, 1);
  await b.claim(1, "build", "r1"); // not blocked by the outsider's claim
});

test("FakeBoard: a runner comment sets state", async () => {
  const b = board({ number: 1, status: "QA" });
  await b.claim(1, "build", "r1");
  await b.recordPassed(1, "abc");
  const t = await b.get(1);
  assert.equal(t.passedSha, "abc");
  assert.deepEqual(t.claim, { by: "r1", stage: "build", at: NOW });
});

test("FakeBoard: a marker added with the runner's login counts like a write", async () => {
  const b = board({ number: 1, status: "QA" });
  b.addComment(1, formatPassed("abc"), RUNNER_LOGIN);
  assert.equal((await b.get(1)).passedSha, "abc");
});

test("FakeBoard: every write is a runner comment, and state follows boardState", async () => {
  const b = board({ number: 1, status: "In progress" });
  await b.setRound(1, 2);
  await b.recordRunFailed(1, "crash");
  await b.recordRunFailed(1, "crash");
  assert.equal((await b.get(1)).failedRuns, 2);
  await b.move(1, "Paused", "usage limit");
  let t = await b.get(1);
  assert.equal(t.round, 2);
  assert.equal(t.failedRuns, 0);
  assert.equal(t.pausedFrom, "In progress");
  await b.move(1, "In progress", "resumed");
  t = await b.get(1);
  assert.equal(t.pausedFrom, undefined);
  assert.equal(t.status, "In progress");
  assert.equal((await b.comments(1)).length, 5);
});

test("FakeBoard: state fields given to fakeTicket become runner comments", async () => {
  const claim = { by: "r0", stage: "review" as const, at: NOW };
  const b = board({ number: 1, status: "Paused", pausedFrom: "QA", round: 3, claim, failedRuns: 2, passedSha: "abc" });
  const t = await b.get(1);
  assert.equal(t.pausedFrom, "QA");
  assert.equal(t.round, 3);
  assert.deepEqual(t.claim, claim);
  assert.equal(t.failedRuns, 2);
  assert.equal(t.passedSha, "abc");
  await b.release(1, "done");
  assert.equal((await b.get(1)).claim, undefined);
});

test("FakeBoard failAfter: a named method throws once after N writes", async () => {
  const b = board({ number: 1, status: "Ready" });
  b.failAfter("move", 1);
  await b.comment(1, "first write");
  await assert.rejects(b.move(1, "In progress", "go"), /^Error: fake failure$/);
  assert.equal((await b.get(1)).status, "Ready");
  await b.move(1, "In progress", "go");
  assert.equal((await b.get(1)).status, "In progress");
});

test("FakeBoard failAfter: the named method succeeds while steps remain", async () => {
  const b = board({ number: 1, status: "Ready" });
  b.failAfter("comment", 2);
  await b.comment(1, "one");
  await b.comment(1, "two");
  await assert.rejects(b.comment(1, "three"), /fake failure/);
  await b.comment(1, "four");
  assert.deepEqual(await b.comments(1), ["one", "two", "four"]);
});
