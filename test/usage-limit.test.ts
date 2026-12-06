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
