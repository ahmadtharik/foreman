import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withTranscripts } from "../src/agent/transcript.ts";
import type { AgentRunOutcome } from "../src/agent/types.ts";
import { FakeAgent, fakeTicket } from "./fakes.ts";

const tempDir = () => mkdtempSync(path.join(tmpdir(), "foreman-transcript-"));
const input = (number: number) => ({
  stage: "build" as const,
  skill: "foreman-build",
  ticket: fakeTicket({ number, status: "In progress" }),
  workdir: ".",
  round: 1,
});

test("writes the transcript with secrets replaced, logs its path and returns the outcome", async () => {
  const dir = path.join(tempDir(), "transcripts");
  const logs: string[] = [];
  const outcome: AgentRunOutcome = { kind: "crashed", error: "exit 1", transcript: "out tok_SECRET and tok_SECRET end" };
  const agent = withTranscripts(new FakeAgent(outcome), {
    dir,
    secrets: ["tok_SECRET", ""],
    log: (n, action, reason) => logs.push(`${n} ${action}: ${reason}`),
    now: () => new Date("2026-12-10T01:14:05.875Z"),
  });
  const result = await agent.run(input(7));
  assert.equal(result, outcome);
  const name = "ticket-7-build-2026-12-10T01-14-05-875Z.txt";
  assert.deepEqual(readdirSync(dir), [name]);
  assert.equal(readFileSync(path.join(dir, name), "utf8"), "out *** and *** end");
  assert.deepEqual(logs, [`7 transcript: ${path.join(dir, name)}`]);
});

test("a failed write logs transcript failed and still returns the outcome", async () => {
  const file = path.join(tempDir(), "not-a-dir");
  writeFileSync(file, "x");
  const logs: string[] = [];
  const outcome: AgentRunOutcome = { kind: "usage-limit", transcript: "x" };
  const agent = withTranscripts(new FakeAgent(outcome), {
    dir: path.join(file, "transcripts"),
    secrets: [],
    log: (n, action, reason) => logs.push(`${n} ${action}: ${reason.length > 0}`),
  });
  const result = await agent.run(input(8));
  assert.equal(result, outcome);
  assert.deepEqual(logs, ["8 transcript failed: true"]);
});

test("an agent that throws writes nothing", async () => {
  const dir = path.join(tempDir(), "transcripts");
  const logs: string[] = [];
  const agent = withTranscripts(
    { run: async () => Promise.reject(new Error("boom")) },
    { dir, secrets: [], log: (n, action) => logs.push(`${n} ${action}`) },
  );
  await assert.rejects(agent.run(input(9)), /boom/);
  assert.throws(() => readdirSync(dir));
  assert.deepEqual(logs, []);
});
