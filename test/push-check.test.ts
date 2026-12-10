import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPush } from "../src/runner/push-check.ts";
import type { GitResult } from "../src/runner/worktree.ts";

function fakeGit(result: Partial<GitResult>) {
  const calls: { args: string[]; cwd: string }[] = [];
  const run = async (args: string[], cwd: string): Promise<GitResult> => {
    calls.push({ args, cwd });
    return { code: 0, stdout: "", stderr: "", ...result };
  };
  return { run, calls };
}

test("push check passes when the dry-run push succeeds", async () => {
  const { run, calls } = fakeGit({ code: 0 });
  assert.deepEqual(await checkPush("/repo", { run }), { ok: true });
  assert.deepEqual(calls, [
    { args: ["push", "--dry-run", "origin", "HEAD:refs/heads/foreman-push-check"], cwd: "/repo" },
  ]);
});

test("push check fails with git's trimmed stderr when the push is refused", async () => {
  const { run } = fakeGit({ code: 128, stderr: "fatal: could not read Username: terminal prompts disabled\n" });
  assert.deepEqual(await checkPush("/repo", { run }), {
    ok: false,
    error: "fatal: could not read Username: terminal prompts disabled",
  });
});

test("push check times out when git does not answer", async () => {
  const start = Date.now();
  const result = await checkPush("/repo", { run: () => new Promise(() => {}), timeoutMs: 200 });
  assert.deepEqual(result, { ok: false, error: "timed out after 0.2s" });
  assert.ok(Date.now() - start < 2000);
});
