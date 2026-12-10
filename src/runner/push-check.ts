import { spawn } from "node:child_process";
import type { GitResult, GitRunner } from "./worktree.ts";

export const PUSH_FIX = "sign in so git can push without a prompt, for example with git credential-manager github login";

export interface CheckPushOptions {
  /** Runs git; defaults to spawning git with prompts disabled. */
  run?: GitRunner;
  /** How long to wait for git. Defaults to 60000. */
  timeoutMs?: number;
}

/**
 * Checks that git can push from `cwd` to its origin without a prompt (FAILURES.md, #47:
 * a push hung on a sign-in prompt agents cannot show). Uses `push --dry-run`, so no
 * branch is created on the origin.
 */
export async function checkPush(
  cwd: string,
  opts: CheckPushOptions = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const abort = new AbortController();
  const run = opts.run ?? ((args: string[], dir: string) => spawnGitNoPrompt(args, dir, abort.signal));
  const args = ["push", "--dry-run", "origin", "HEAD:refs/heads/foreman-push-check"];

  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const result = await Promise.race([run(args, cwd), timedOut]);
    if (result === "timeout") {
      abort.abort();
      return { ok: false, error: `timed out after ${timeoutMs / 1000}s` };
    }
    if (result.code === 0) return { ok: true };
    return { ok: false, error: result.stderr.trim() || `git push exited with code ${result.code}` };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

function spawnGitNoPrompt(args: string[], cwd: string, signal: AbortSignal): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
      signal,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => {
      if (e.name !== "AbortError") reject(e);
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
