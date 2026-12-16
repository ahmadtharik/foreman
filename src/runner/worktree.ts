import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import path from "node:path";
import type { StageName } from "../types.ts";

export interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs git with `args` in `cwd`. Resolves even when git exits non-zero. */
export type GitRunner = (args: string[], cwd: string) => Promise<GitResult>;

/** Merging origin/main into a reused ticket branch hit a conflict. */
export class MergeConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MergeConflictError";
  }
}

export interface PreparedWorktree {
  path: string;
  branch: string;
  headSha: string;
  /** Leftover worktrees of an earlier, stopped run that were removed to free the branch. */
  removed: string[];
}

/** One git worktree of the target repo per agent run. */
export interface Worktrees {
  prepare(ticket: number, stage: StageName): Promise<PreparedWorktree>;
  remove(path: string): Promise<void>;
}

/** How long one git call may take before it is killed. */
export const GIT_TIMEOUT_MS = 120_000;

export interface GitWorktreesOptions {
  /** A clone of the target repo with an `origin` remote. */
  repoPath: string;
  /** Directory that holds the per-run worktrees. */
  root: string;
  git?: GitRunner;
}

export class GitWorktrees implements Worktrees {
  private readonly repoPath: string;
  private readonly root: string;
  private readonly runGit: GitRunner;
  /** The last queued git call; the next one starts after it settles. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: GitWorktreesOptions) {
    this.repoPath = opts.repoPath;
    this.root = opts.root;
    this.runGit = opts.git ?? spawnGit;
  }

  /** Runs one git call after every earlier one has finished, so a build and a review never run git at once. */
  private git(args: string[], cwd: string): Promise<GitResult> {
    const r = this.queue.then(() => this.runGit(args, cwd));
    this.queue = r.catch(() => {});
    return r;
  }

  async prepare(ticket: number, stage: StageName): Promise<PreparedWorktree> {
    const branch = `foreman/ticket-${ticket}`;
    const wtPath = path.join(this.root, `ticket-${ticket}-${stage}-${Date.now()}`);

    await this.run(["fetch", "origin"], this.repoPath);
    await this.run(["worktree", "prune"], this.repoPath);
    const remoteExists = await this.refExists(`refs/remotes/origin/${branch}`);

    const removed: string[] = [];
    if (stage === "build") {
      removed.push(...(await this.freeBranch(branch)));
      const start = remoteExists ? `origin/${branch}` : "origin/main";
      await this.run(["worktree", "add", "-B", branch, wtPath, start], this.repoPath);
    } else {
      if (!remoteExists) throw new Error(`no branch origin/${branch} to review`);
      await this.run(["worktree", "add", "--detach", wtPath, `origin/${branch}`], this.repoPath);
    }

    // From here on a failure must not leave the new worktree behind.
    try {
      if (stage === "build" && remoteExists) await this.mergeMain(branch, wtPath);
      await this.skillsFromMain(wtPath);
      const headSha = (await this.run(["rev-parse", "HEAD"], wtPath)).stdout.trim();
      return { path: wtPath, branch, headSha, removed };
    } catch (e) {
      await this.git(["worktree", "remove", "--force", wtPath], this.repoPath);
      throw e;
    }
  }

  /** Removes every worktree under `root`, e.g. the ones a killed runner left. Returns how many. */
  async cleanAll(): Promise<number> {
    await this.run(["worktree", "prune"], this.repoPath);
    const own = await this.ownWorktrees();
    for (const wt of own) await this.remove(wt.path);
    return own.length;
  }

  /**
   * A run that was stopped (runner killed) leaves its worktree behind, and that worktree
   * still holds the ticket branch, so `worktree add -B` fails. Removes such worktrees,
   * but only the runner's own ones under `root`. Returns the removed paths.
   */
  private async freeBranch(branch: string): Promise<string[]> {
    const held = (await this.ownWorktrees()).filter((wt) => wt.branch === `refs/heads/${branch}`).map((wt) => wt.path);
    for (const wt of held) await this.remove(wt);
    return held;
  }

  /** The worktrees under `root`, with the branch ref each one holds (none when detached). */
  private async ownWorktrees(): Promise<{ path: string; branch?: string }[]> {
    const list = (await this.run(["worktree", "list", "--porcelain"], this.repoPath)).stdout;
    const all: { path: string; branch?: string }[] = [];
    // Porcelain output: one block per worktree, a `worktree <path>` line, then e.g. `branch <ref>`.
    for (const line of list.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) all.push({ path: line.slice("worktree ".length) });
      else if (line.startsWith("branch ") && all.length) all.at(-1)!.branch = line.slice("branch ".length);
    }
    return all.filter((wt) => {
      const rel = path.relative(path.resolve(this.root), path.resolve(wt.path));
      return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    });
  }

  async remove(wtPath: string): Promise<void> {
    await this.run(["worktree", "remove", "--force", wtPath], this.repoPath);
  }

  /**
   * Merges origin/main into a reused branch so the agent reads current code.
   * On failure: aborts the merge and throws MergeConflictError for a conflict
   * or a plain Error otherwise. `prepare` then removes the worktree.
   */
  private async mergeMain(branch: string, wtPath: string): Promise<void> {
    const args = ["merge", "--no-edit", "origin/main"];
    const r = await this.git(args, wtPath);
    if (r.code === 0) return;
    // The abort fails when no merge started.
    await this.git(["merge", "--abort"], wtPath);
    if (r.stdout.includes("CONFLICT")) {
      throw new MergeConflictError(`merge conflict with main on ${branch}`);
    }
    throw new Error(`git ${args.join(" ")} failed (exit ${r.code}): ${r.stderr.trim()}`);
  }

  /**
   * Makes the worktree's `.claude/` equal to origin/main's, so a branch cannot change the
   * skills that build or review it. Files under `.claude/` that only the branch has are
   * removed. The change is left uncommitted.
   */
  private async skillsFromMain(wtPath: string): Promise<void> {
    // A repo whose main has no `.claude/` has nothing to check out; checkout would fail.
    const onMain = await this.git(["rev-parse", "--verify", "--quiet", "origin/main:.claude"], wtPath);
    if (onMain.code === 0) await this.run(["checkout", "origin/main", "--", ".claude"], wtPath);
    // Files on HEAD but not on origin/main: deleted when going from HEAD to main.
    const extra = (await this.run(["diff", "--name-only", "--diff-filter=D", "HEAD", "origin/main", "--", ".claude"], wtPath)).stdout
      .split(/\r?\n/)
      .filter((f) => f !== "");
    if (extra.length) await this.run(["rm", "-q", "-f", "--", ...extra], wtPath);
  }

  private async refExists(ref: string): Promise<boolean> {
    const r = await this.git(["rev-parse", "--verify", "--quiet", ref], this.repoPath);
    return r.code === 0;
  }

  private async run(args: string[], cwd: string): Promise<GitResult> {
    const r = await this.git(args, cwd);
    if (r.code !== 0) {
      throw new Error(`git ${args.join(" ")} failed (exit ${r.code}): ${r.stderr.trim()}`);
    }
    return r;
  }
}

/** Starts a child process: `spawn` from node:child_process, or a fake in tests. */
export type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/**
 * Runs git with no terminal or credential prompt, so a missing sign-in fails instead of waiting.
 * Kills git and rejects when it has not finished after `timeoutMs`.
 */
export function spawnGit(
  args: string[],
  cwd: string,
  opts: { timeoutMs?: number; spawn?: Spawn } = {},
): Promise<GitResult> {
  const timeoutMs = opts.timeoutMs ?? GIT_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const child = (opts.spawn ?? spawn)("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`git ${args.join(" ")} timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
