import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import {
  GIT_TIMEOUT_MS,
  GitWorktrees,
  MergeConflictError,
  spawnGit,
  type GitResult,
  type Spawn,
} from "../src/runner/worktree.ts";

const REPO = "/repo";
const ROOT = "/runs";

interface Call {
  args: string[];
  cwd: string;
}

/** Fake git: `respond` picks the result for each call; default is success. */
function fakeGit(respond: (args: string[]) => Partial<GitResult> = () => ({})) {
  const calls: Call[] = [];
  const git = async (args: string[], cwd: string): Promise<GitResult> => {
    calls.push({ args, cwd });
    return { code: 0, stdout: "", stderr: "", ...respond(args) };
  };
  return { git, calls };
}

const isVerify = (args: string[]) => args[0] === "rev-parse" && args[1] === "--verify";
const isHead = (args: string[]) => args.join(" ") === "rev-parse HEAD";

test("build with no remote branch starts a new branch at origin/main", async () => {
  const { git, calls } = fakeGit((args) => {
    if (isVerify(args)) return { code: 1 };
    if (isHead(args)) return { stdout: "abc123\n" };
    return {};
  });
  const r = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(3, "build");

  assert.equal(r.branch, "foreman/ticket-3");
  assert.equal(r.headSha, "abc123");
  assert.equal(path.dirname(r.path), path.join(ROOT));
  assert.match(path.basename(r.path), /^ticket-3-build-\d+$/);
  assert.deepEqual(
    calls.map((c) => c.args),
    [
      ["fetch", "origin"],
      ["worktree", "prune"],
      ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/foreman/ticket-3"],
      ["worktree", "list", "--porcelain"],
      ["worktree", "add", "-B", "foreman/ticket-3", r.path, "origin/main"],
      // The fake answers every --verify with 1 here, so main has no .claude/ to check out.
      ["rev-parse", "--verify", "--quiet", "origin/main:.claude"],
      ["diff", "--name-only", "--diff-filter=D", "HEAD", "origin/main", "--", ".claude"],
      ["rev-parse", "HEAD"],
    ],
  );
  assert.deepEqual(
    calls.map((c) => c.cwd),
    [REPO, REPO, REPO, REPO, REPO, r.path, r.path, r.path],
  );
});

test("build with a remote branch continues it at its remote tip and merges origin/main", async () => {
  const { git, calls } = fakeGit((args) => (isHead(args) ? { stdout: "def456\n" } : {}));
  const r = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(4, "build");

  assert.equal(r.headSha, "def456");
  assert.deepEqual(calls[4]!.args, ["worktree", "add", "-B", "foreman/ticket-4", r.path, "origin/foreman/ticket-4"]);
  assert.deepEqual(calls[5], { args: ["merge", "--no-edit", "origin/main"], cwd: r.path });
  assert.deepEqual(calls.at(-1), { args: ["rev-parse", "HEAD"], cwd: r.path });
});

// Ticket #92: builds and reviews run with origin/main's skills, not the branch's.

/** Fake git where main has `.claude/` and the branch adds `.claude/skills/x/SKILL.md`. */
function skillsGit() {
  return fakeGit((args) => {
    if (args[0] === "diff") return { stdout: ".claude/skills/x/SKILL.md\n" };
    if (isHead(args)) return { stdout: "abc\n" };
    return {};
  });
}

for (const stage of ["review", "build"] as const) {
  test(`skills from main: a ${stage} worktree gets origin/main's .claude/ and loses branch-only files`, async () => {
    const { git, calls } = skillsGit();
    const r = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(7, stage);

    const inWt = calls.filter((c) => c.cwd === r.path).map((c) => c.args);
    const checkout = inWt.findIndex((a) => a.join(" ") === "checkout origin/main -- .claude");
    assert.ok(checkout >= 0, JSON.stringify(inWt));
    assert.deepEqual(inWt.slice(checkout + 1), [
      ["diff", "--name-only", "--diff-filter=D", "HEAD", "origin/main", "--", ".claude"],
      ["rm", "-q", "-f", "--", ".claude/skills/x/SKILL.md"],
      ["rev-parse", "HEAD"],
    ]);
    // After a build's merge, so the merge cannot undo it.
    if (stage === "build") assert.ok(inWt.findIndex((a) => a[0] === "merge") < checkout);
  });
}

test("skills from main: a failed checkout removes the new worktree and rejects", async () => {
  const { git, calls } = fakeGit((args) => (args[0] === "checkout" ? { code: 1, stderr: "error: boom\n" } : {}));
  const err = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(7, "review").catch((e) => e);

  assert.match(err.message, /git checkout origin\/main -- .claude failed \(exit 1\): error: boom/);
  assert.deepEqual(calls.at(-1)!.args.slice(0, 3), ["worktree", "remove", "--force"]);
});

const isMerge = (args: string[]) => args[0] === "merge" && args[1] === "--no-edit";

test("a merge conflict aborts, removes the worktree and rejects with MergeConflictError", async () => {
  const { git, calls } = fakeGit((args) =>
    isMerge(args) ? { code: 1, stdout: "CONFLICT (content): Merge conflict in a.txt\n" } : {},
  );
  const err = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(6, "build").catch((e) => e);

  assert.ok(err instanceof MergeConflictError);
  assert.equal(err.message, "merge conflict with main on foreman/ticket-6");
  const wtPath = calls[4]!.args[4]!;
  assert.deepEqual(calls.slice(5), [
    { args: ["merge", "--no-edit", "origin/main"], cwd: wtPath },
    { args: ["merge", "--abort"], cwd: wtPath },
    { args: ["worktree", "remove", "--force", wtPath], cwd: REPO },
  ]);
});

test("a merge failure without a conflict rejects with a plain Error after cleanup", async () => {
  const { git, calls } = fakeGit((args) => {
    if (isMerge(args)) return { code: 128, stderr: "fatal: unable to auto-detect email address\n" };
    if (args.join(" ") === "merge --abort") return { code: 128, stderr: "fatal: There is no merge to abort\n" };
    return {};
  });
  const err = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(6, "build").catch((e) => e);

  assert.ok(err instanceof Error);
  assert.ok(!(err instanceof MergeConflictError));
  assert.match(err.message, /git merge --no-edit origin\/main failed \(exit 128\): fatal: unable to auto-detect email/);
  assert.deepEqual(calls.at(-1)!.args.slice(0, 3), ["worktree", "remove", "--force"]);
});

test("review gets a detached worktree at the remote branch", async () => {
  const { git, calls } = fakeGit((args) => (isHead(args) ? { stdout: "fff000\n" } : {}));
  const r = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(5, "review");

  assert.equal(r.branch, "foreman/ticket-5");
  assert.equal(r.headSha, "fff000");
  assert.match(path.basename(r.path), /^ticket-5-review-\d+$/);
  assert.deepEqual(calls[3]!.args, ["worktree", "add", "--detach", r.path, "origin/foreman/ticket-5"]);
});

test("review with no remote branch rejects and adds no worktree", async () => {
  const { git, calls } = fakeGit((args) => (isVerify(args) ? { code: 1 } : {}));
  await assert.rejects(new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(2, "review"), {
    message: "no branch origin/foreman/ticket-2 to review",
  });
  assert.ok(!calls.some((c) => c.args[0] === "worktree" && c.args[1] === "add"));
});

test("remove runs worktree remove --force in the repo", async () => {
  const { git, calls } = fakeGit();
  await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).remove("/runs/ticket-1-build-1");
  assert.deepEqual(calls, [{ args: ["worktree", "remove", "--force", "/runs/ticket-1-build-1"], cwd: REPO }]);
});

test("a failing git command rejects with the command and its stderr", async () => {
  const { git } = fakeGit(() => ({ code: 128, stderr: "fatal: '/nope' is not a working tree\n" }));
  await assert.rejects(new GitWorktrees({ repoPath: REPO, root: ROOT, git }).remove("/nope"), (e: Error) => {
    assert.match(e.message, /git worktree remove --force \/nope/);
    assert.match(e.message, /fatal: '\/nope' is not a working tree/);
    return true;
  });
});

test("a failing fetch stops prepare before any worktree is added", async () => {
  const { git, calls } = fakeGit((args) => (args[0] === "fetch" ? { code: 1, stderr: "could not read from remote" } : {}));
  await assert.rejects(new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(1, "build"), /git fetch origin.*could not read from remote/);
  assert.equal(calls.length, 1);
});

const isList = (args: string[]) => args.join(" ") === "worktree list --porcelain";

test("build removes a leftover worktree of a stopped run that holds the ticket branch", async () => {
  const leftover = path.join(ROOT, "ticket-7-build-1");
  const list = [
    `worktree ${REPO}`, "HEAD aaa", "branch refs/heads/main", "",
    `worktree ${leftover}`, "HEAD bbb", "branch refs/heads/foreman/ticket-7", "",
    `worktree ${path.join(ROOT, "ticket-8-build-1")}`, "HEAD ccc", "branch refs/heads/foreman/ticket-8", "",
  ].join("\n");
  const { git, calls } = fakeGit((args) => {
    if (isVerify(args)) return { code: 1 };
    if (isList(args)) return { stdout: list };
    return {};
  });
  const r = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(7, "build");

  assert.deepEqual(r.removed, [leftover]);
  assert.deepEqual(calls[4], { args: ["worktree", "remove", "--force", leftover], cwd: REPO });
  assert.deepEqual(calls[5]!.args.slice(0, 3), ["worktree", "add", "-B"]);
  assert.equal(calls.filter((c) => c.args[1] === "remove").length, 1);
});

test("build leaves a worktree outside the runs root alone, even on the ticket branch", async () => {
  const list = ["worktree /elsewhere/wt", "HEAD bbb", "branch refs/heads/foreman/ticket-7", ""].join("\n");
  const { git, calls } = fakeGit((args) => (isList(args) ? { stdout: list } : {}));
  const r = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(7, "build");

  assert.deepEqual(r.removed, []);
  assert.ok(!calls.some((c) => c.args[1] === "remove"));
});

test("review does not look for leftover worktrees", async () => {
  const { git, calls } = fakeGit();
  const r = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(5, "review");

  assert.deepEqual(r.removed, []);
  assert.ok(!calls.some((c) => isList(c.args)));
});

test("one git at a time: two prepare calls started together never have two git calls in flight", async () => {
  let inFlight = 0;
  let most = 0;
  let count = 0;
  const git = async (args: string[]): Promise<GitResult> => {
    count++;
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 1));
    inFlight--;
    return { code: 0, stdout: isHead(args) ? "abc\n" : "", stderr: "" };
  };
  const wts = new GitWorktrees({ repoPath: REPO, root: ROOT, git });
  await Promise.all([wts.prepare(1, "build"), wts.prepare(2, "review")]);
  assert.equal(most, 1);
  assert.ok(count >= 10, `only ${count} git calls`);
});

test("one git at a time: a failed git call does not stop the next one", async () => {
  const { git, calls } = fakeGit((args) => (args[0] === "fetch" ? { code: 1, stderr: "offline" } : {}));
  const wts = new GitWorktrees({ repoPath: REPO, root: ROOT, git });
  const [a, b] = await Promise.allSettled([wts.prepare(1, "build"), wts.remove("/runs/x")]);
  assert.equal(a.status, "rejected");
  assert.equal(b.status, "fulfilled");
  assert.deepEqual(calls.at(-1)!.args, ["worktree", "remove", "--force", "/runs/x"]);
});

/** A fake child process that never exits unless killed. */
function hangingSpawn() {
  const seen: { command: string; args: string[]; options: SpawnOptions }[] = [];
  let killed = false;
  const spawn: Spawn = (command, args, options) => {
    seen.push({ command, args, options });
    const child = new EventEmitter() as ChildProcess;
    Object.assign(child, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: () => {
        killed = true;
        return true;
      },
    });
    return child;
  };
  return { spawn, seen, killed: () => killed };
}

test("git timeout: a git that never answers is killed and rejects; no prompt is allowed", async () => {
  const fake = hangingSpawn();
  await assert.rejects(spawnGit(["fetch", "origin"], REPO, { timeoutMs: 20, spawn: fake.spawn }), {
    message: "git fetch origin timed out after 0.02s",
  });
  assert.ok(fake.killed());
  assert.equal(fake.seen[0]!.command, "git");
  assert.equal(fake.seen[0]!.options.cwd, REPO);
  const env = fake.seen[0]!.options.env!;
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(env.GCM_INTERACTIVE, "never");
});

test("git spawn error: a git that cannot start rejects instead of counting as success", async () => {
  const fake = hangingSpawn();
  const spawn: Spawn = (command, args, options) => {
    const child = fake.spawn(command, args, options);
    setImmediate(() => child.emit("error", new Error("spawn git ENOENT")));
    return child;
  };
  await assert.rejects(spawnGit(["status"], REPO, { timeoutMs: 1000, spawn }), { message: "spawn git ENOENT" });
});

test("git timeout: the default limit is 120 s", () => {
  assert.equal(GIT_TIMEOUT_MS, 120_000);
});

test("cleanAll removes every worktree under root, whatever it holds, and returns the count", async () => {
  const inside = ["ticket-1-build-1", "ticket-2-review-1", "ticket-3-build-1"].map((d) => path.join(ROOT, d));
  const list = [
    `worktree ${REPO}`, "HEAD aaa", "branch refs/heads/main", "",
    `worktree ${inside[0]}`, "HEAD bbb", "branch refs/heads/foreman/ticket-1", "",
    `worktree ${inside[1]}`, "HEAD ccc", "detached", "",
    `worktree ${inside[2]}`, "HEAD ddd", "branch refs/heads/foreman/ticket-3", "",
    "worktree /elsewhere/wt", "HEAD eee", "branch refs/heads/foreman/ticket-4", "",
  ].join("\n");
  const { git, calls } = fakeGit((args) => (isList(args) ? { stdout: list } : {}));
  const count = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).cleanAll();

  assert.equal(count, 3);
  const removes = calls.filter((c) => c.args[1] === "remove");
  assert.deepEqual(removes, inside.map((p) => ({ args: ["worktree", "remove", "--force", p], cwd: REPO })));
});

test("prepare cleans up: a rev-parse failure after worktree add removes the new worktree before rejecting", async () => {
  const { git, calls } = fakeGit((args) => {
    if (isVerify(args)) return { code: 1 };
    if (isHead(args)) return { code: 128, stderr: "fatal: not a git repository" };
    return {};
  });
  const err = await new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(9, "build").catch((e) => e);

  assert.match(err.message, /git rev-parse HEAD failed \(exit 128\)/);
  const added = calls.find((c) => c.args[1] === "add")!.args[4]!;
  assert.deepEqual(calls.at(-1), { args: ["worktree", "remove", "--force", added], cwd: REPO });
});

test("prepare cleans up: a review worktree is removed too when rev-parse fails", async () => {
  const { git, calls } = fakeGit((args) => (isHead(args) ? { code: 128, stderr: "fatal" } : {}));
  await assert.rejects(new GitWorktrees({ repoPath: REPO, root: ROOT, git }).prepare(9, "review"));
  const added = calls.find((c) => c.args[1] === "add")!.args[3]!;
  assert.deepEqual(calls.at(-1), { args: ["worktree", "remove", "--force", added], cwd: REPO });
});
