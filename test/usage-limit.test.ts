import { test } from "node:test";
import assert from "node:assert/strict";
import { toOutcome } from "../src/agent/claude-code.ts";

const json = (result: string, isError = false) => JSON.stringify({ result, is_error: isError });
const HIT = "You've hit your 5-hour limit · resets 1am (America/Toronto)";

test("the real 5-hour limit message is a usage limit", () => {
  assert.equal(toOutcome(1, json(HIT, true), "").kind, "usage-limit");
});

test("the limit message on stderr is a usage limit", () => {
  assert.equal(toOutcome(1, "", HIT).kind, "usage-limit");
});

test("a finished run whose message mentions a usage limit is not paused", () => {
  const text = "Checked the usage limit path: a rate limit still pauses.\nFOREMAN-RESULT: {}";
  assert.notEqual(toOutcome(0, json(text), "").kind, "usage-limit");
});

test("a crash with no limit text is still a crash", () => {
  assert.equal(toOutcome(1, json("Something broke", true), "").kind, "crashed");
});

test("a GitHub API rate limit message is a crash, not a usage limit", () => {
  for (const msg of [
    "git push failed: GitHub API rate limit exceeded",
    "API rate limit exceeded for user ID 1.",
    "secondary rate limit hit, retry later",
    "usage limit of the CI runner reached",
    "the build said: You've hit your 5-hour limit", // not at the start of a line
  ]) {
    assert.equal(toOutcome(1, json(msg, true), "").kind, "crashed", msg);
    assert.equal(toOutcome(1, "", msg).kind, "crashed", msg);
  }
});

test("Claude Code's own limit wordings are usage limits", () => {
  for (const msg of [
    "You've hit your 5-hour limit",
    "You’ve hit your weekly limit",
    "You have hit your usage limit",
    "Error: tool failed\nYou've hit your 5-hour limit · resets 1am",
    "Claude usage limit reached",
    "Claude AI usage limit reached|1797300000",
  ]) {
    assert.equal(toOutcome(1, json(msg, true), "").kind, "usage-limit", msg);
  }
});

const NOW = new Date("2026-12-13T12:00:00Z");
const resetOf = (msg: string) => {
  const o = toOutcome(1, json(msg, true), "", NOW);
  return o.kind === "usage-limit" ? o.resetAt?.toISOString() : `not a usage limit: ${o.kind}`;
};

test("a readable reset time is carried on the outcome; resets 3pm is not readable", () => {
  assert.equal(resetOf("You've hit your 5-hour limit · resets in 2h 10m"), "2026-12-13T14:10:00.000Z");
  assert.equal(resetOf("You've hit your 5-hour limit · resets in 45m"), "2026-12-13T12:45:00.000Z");
  assert.equal(resetOf("You've hit your 5-hour limit · resets 2026-12-13T15:00:00Z"), "2026-12-13T15:00:00.000Z");
  assert.equal(resetOf("Claude AI usage limit reached|1797300000"), new Date(1797300000 * 1000).toISOString());
  assert.equal(resetOf("You've hit your 5-hour limit · resets 3pm"), undefined);
  assert.equal(resetOf(HIT), undefined);
});
