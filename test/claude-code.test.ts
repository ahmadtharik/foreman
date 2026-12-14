import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, loginUsable, toOutcome } from "../src/agent/claude-code.ts";
import type { AgentRunInput } from "../src/agent/types.ts";
import { fakeTicket } from "./fakes.ts";

const HEADING = "Review report from the runner (the only report to use):";

test("review report: the prompt carries the report under its heading when given, and no heading when not", () => {
  const input: AgentRunInput = { stage: "build", skill: "foreman-build", ticket: fakeTicket({ number: 3, status: "In progress" }), workdir: "/w", round: 2 };
  const withReport = buildPrompt({ ...input, reviewReport: "Result: FAIL\nRound: 1\ncase 1 broke" });
  assert.ok(withReport.includes(`${HEADING}\n\nResult: FAIL\nRound: 1\ncase 1 broke`));
  const without = buildPrompt(input);
  assert.ok(!without.includes(HEADING));
  assert.ok(without.startsWith("Use the foreman-build skill.\nTicket: #3 \"Ticket 3\". Round: 2."));
});

const AUTH = "Failed to authenticate: this login reached its time limit and cannot be renewed.";

const NOT_LOGGED_IN = "Not logged in · Please run /login";
const json = (result: string) => JSON.stringify({ type: "result", subtype: "success", is_error: true, result });

test("a crash with empty stderr reports the JSON result as the reason", () => {
  const out = toOutcome(1, json("API Error: socket hang up"), "");
  assert.equal(out.kind, "crashed");
  assert.equal(out.kind === "crashed" && out.error, "exit 1: API Error: socket hang up");
});

test("login: no login and an expired login are login outcomes, with the message as the error", () => {
  for (const msg of [NOT_LOGGED_IN, AUTH]) {
    const out = toOutcome(1, json(msg), "");
    assert.equal(out.kind, "login");
    assert.equal(out.kind === "login" && out.error, `exit 1: ${msg}`);
  }
  assert.equal(toOutcome(1, "", `${NOT_LOGGED_IN}\n`).kind, "login");
});

test("login: other failures stay crashed, and a usage limit is still a usage limit", () => {
  assert.equal(toOutcome(1, json("boom"), "").kind, "crashed");
  assert.equal(toOutcome(1, json("Claude usage limit reached"), "").kind, "usage-limit");
});

test("loginUsable: true only for exit 0, loggedIn true and an expiry missing, null or in the future", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const s = (o: object) => JSON.stringify(o);
  assert.equal(loginUsable(0, s({ loggedIn: true, loginExpiresAt: "2026-12-26T19:55:53.344Z" }), now), true);
  assert.equal(loginUsable(0, s({ loggedIn: true, loginExpiresAt: null }), now), true);
  assert.equal(loginUsable(0, s({ loggedIn: true }), now), true);
  assert.equal(loginUsable(0, s({ loggedIn: true, loginExpiresAt: "2026-11-28T10:00:00.000Z" }), now), false);
  assert.equal(loginUsable(0, s({ loggedIn: true, loginExpiresAt: "2026-12-01T00:00:00.000Z" }), now), false);
  assert.equal(loginUsable(0, s({ loggedIn: true, loginExpiresAt: "soon" }), now), false);
  assert.equal(loginUsable(1, s({ loggedIn: false, loginExpiresAt: null }), now), false);
  assert.equal(loginUsable(1, s({ loggedIn: true, loginExpiresAt: null }), now), false);
  assert.equal(loginUsable(0, s({ loggedIn: false }), now), false);
  assert.equal(loginUsable(0, "not json", now), false);
  assert.equal(loginUsable(0, "null", now), false);
  assert.equal(loginUsable(null, "", now), false);
});

test("a crash with stderr still reports stderr", () => {
  const out = toOutcome(1, JSON.stringify({ result: "ignored" }), "boom\n");
  assert.equal(out.kind === "crashed" && out.error, "exit 1: boom");
});

test("a crash with non-JSON stdout and empty stderr reports raw stdout", () => {
  const out = toOutcome(1, "not json\n", "");
  assert.equal(out.kind === "crashed" && out.error, "exit 1: not json");
});

test("a failed run with no output reads exit 1, with no trailing colon", () => {
  for (const stderr of ["", "   "]) {
    const out = toOutcome(1, "", stderr);
    assert.equal(out.kind === "crashed" && out.error, "exit 1");
  }
});
