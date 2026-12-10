import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULTS } from "../src/config.ts";

test("the runner exits 1 without FOREMAN_GITHUB_TOKEN", () => {
  const env = { ...process.env };
  delete env.FOREMAN_GITHUB_TOKEN;
  const r = spawnSync(process.execPath, ["src/scripts/runner.ts", "--dry-run"], { env, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /FOREMAN_GITHUB_TOKEN is not set/);
});

// Starts the runner in a fresh temp folder so it never reads the real config.
function runIn(setup: (configPath: string) => void, args: string[], token: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "foreman-003-"));
  setup(path.join(dir, "foreman.config.json"));
  const r = spawnSync(process.execPath, [path.resolve("src/scripts/runner.ts"), ...args], {
    cwd: dir,
    encoding: "utf8",
    timeout: 20000,
    env: { ...process.env, FOREMAN_GITHUB_TOKEN: token },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr.replace(/\r/g, "") };
}

const notFound = "foreman.config.json not found. Copy foreman.config.example.json and edit it.\n";

test("a missing config prints one line and exits 1, with and without --dry-run", () => {
  for (const args of [["--dry-run"], []]) {
    assert.deepEqual(runIn(() => {}, args, "bogus-token-003"), { status: 1, stdout: "", stderr: notFound });
  }
});

test("a config that is not JSON prints the parser message and exits 1", () => {
  let parserMessage = "";
  try {
    JSON.parse("{not json");
  } catch (e) {
    parserMessage = (e as Error).message;
  }
  assert.deepEqual(runIn((c) => writeFileSync(c, "{not json"), ["--dry-run"], "bogus-token-003"), {
    status: 1,
    stdout: "",
    stderr: `foreman.config.json is not valid JSON: ${parserMessage}\n`,
  });
});

test("a config rejected by validate prints the Invalid settings list and exits 1", () => {
  assert.deepEqual(runIn((c) => writeFileSync(c, JSON.stringify({ targetRepo: "bad" })), ["--dry-run"], "bogus-token-003"), {
    status: 1,
    stdout: "",
    stderr: "Invalid settings:\n- targetRepo must be owner/name\n- targetPath is required\n- testStartCommand is required\n",
  });
});

test("a config that cannot be read prints cannot read and exits 1", () => {
  assert.deepEqual(runIn((c) => mkdirSync(c), ["--dry-run"], "bogus-token-003"), {
    status: 1,
    stdout: "",
    stderr: "cannot read foreman.config.json: EISDIR: illegal operation on a directory, read\n",
  });
});

test("the token message comes before the config check", () => {
  assert.deepEqual(runIn(() => {}, ["--dry-run"], ""), { status: 1, stdout: "", stderr: "FOREMAN_GITHUB_TOKEN is not set\n" });
});

test("both stages may call the GitHub REST API with curl, listed last", () => {
  assert.equal(DEFAULTS.allowedTools.build.at(-1), "Bash(curl https://api.github.com/*)");
  assert.equal(DEFAULTS.allowedTools.review.at(-1), "Bash(curl https://api.github.com/*)");
});

const defaultBuild = ["Read", "Edit", "Write", "Glob", "Grep", "Bash(git *)", "Bash(npm *)", "Bash(npx *)", "Bash(node *)", "Bash(curl https://api.github.com/*)"];
const defaultReview = ["Read", "Glob", "Grep", "Write", "Bash(git *)", "Bash(npm *)", "Bash(npx playwright *)", "Bash(node *)", "Bash(curl https://api.github.com/*)"];

test("default tool lists let both stages run node and review write files", () => {
  assert.deepEqual(DEFAULTS.allowedTools, { build: defaultBuild, review: defaultReview });
});

/** process.env with PATH set to `dirs` plus node's own folder, and a bogus token. */
function envWithPath(dirs: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
  env.PATH = [...dirs, path.dirname(process.execPath)].join(path.delimiter);
  env.FOREMAN_GITHUB_TOKEN = "bogus-token-004";
  return env;
}

/**
 * A signed-in `claude` for the start check, so these tests never use the real login:
 * node linked as bin/claude, which runs `auth` from the runner's folder for `claude auth status`.
 */
function fakeSignedInClaude(dir: string): string {
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const target = path.join(bin, process.platform === "win32" ? "claude.exe" : "claude");
  try {
    linkSync(process.execPath, target);
  } catch {
    copyFileSync(process.execPath, target);
  }
  writeFileSync(path.join(dir, "auth"), 'console.log(JSON.stringify({ loggedIn: true, loginExpiresAt: null }));\n');
  return bin;
}

function newRunnerDir(extra: object = {}, targetPath?: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "foreman-004-"));
  const config = { targetRepo: "foreman-test/none", targetPath: targetPath ?? dir, testStartCommand: "none", pollIntervalSec: 600, ...extra };
  writeFileSync(path.join(dir, "foreman.config.json"), JSON.stringify(config));
  return dir;
}

/**
 * The folder that holds git, so tests with a narrowed PATH can still run it. On Windows,
 * Git's cmd wrapper, which sets up the PATH that push needs for its helper programs.
 */
function gitDir(): string {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8" });
  const found = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const pick = found.find((p) => path.basename(path.dirname(p)).toLowerCase() === "cmd") ?? found[0]!;
  return path.dirname(pick);
}

/** A clone whose local bare origin accepts a dry-run push, for the start push check. */
function pushableTarget(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "foreman-006-"));
  const git = (...args: string[]) => assert.equal(spawnSync("git", args, { cwd: dir }).status, 0, `git ${args.join(" ")}`);
  git("init", "-q", "--bare", "o.git");
  git("clone", "-q", "o.git", "w");
  git("-C", "w", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
  return path.join(dir, "w");
}

test("with no claude on PATH the runner prints the login message, exits 1 and takes no lock", () => {
  const dir = newRunnerDir();
  const r = spawnSync(process.execPath, [path.resolve("src/scripts/runner.ts")], {
    cwd: dir,
    encoding: "utf8",
    timeout: 10000,
    env: envWithPath([]),
  });
  assert.deepEqual(
    { status: r.status, stdout: r.stdout, stderr: r.stderr.replace(/\r/g, "") },
    { status: 1, stdout: "", stderr: "agent login: sign in again with claude auth login\n" },
  );
  assert.equal(existsSync(path.join(dir, "foreman.lock")), false);
});

// Starts the real runner loop for a few seconds and returns its log text.
// The bogus token means no ticket is read and no agent starts.
function startLog(extra: object) {
  const target = pushableTarget();
  const dir = newRunnerDir(extra, target);
  spawnSync(process.execPath, [path.resolve("src/scripts/runner.ts")], {
    cwd: dir,
    encoding: "utf8",
    timeout: 10000,
    env: envWithPath([fakeSignedInClaude(dir), gitDir()]),
  });
  const logs = path.join(dir, "logs");
  const text = readdirSync(logs).map((f) => readFileSync(path.join(logs, f), "utf8")).join("");
  return { dir: target, text, starts: text.split("\n").filter((l) => / - start: /.test(l)) };
}

test("when git cannot push the runner prints the push message, exits 1 and takes no lock", () => {
  const target = pushableTarget();
  assert.equal(spawnSync("git", ["-C", target, "remote", "set-url", "origin", path.join(target, "..", "missing.git")]).status, 0);
  const dir = newRunnerDir({}, target);
  const r = spawnSync(process.execPath, [path.resolve("src/scripts/runner.ts")], {
    cwd: dir,
    encoding: "utf8",
    timeout: 10000,
    env: envWithPath([fakeSignedInClaude(dir), gitDir()]),
  });
  const lines = r.stderr.replace(/\r/g, "").split("\n");
  assert.equal(r.status, 1);
  assert.equal(lines[0], "git push: sign in so git can push without a prompt, for example with git credential-manager github login");
  assert.match(lines.slice(1).join("\n"), /does not appear to be a git repository/);
  assert.equal(existsSync(path.join(dir, "foreman.lock")), false);
});

const toolsPart = (line: string) => line.slice(line.indexOf("; build tools: "));

test("the start line names the target path and the default tool lists, without the token", () => {
  const { dir, text, starts } = startLog({});
  assert.equal(starts.length, 1);
  const line = starts[0]!;
  assert.ok(line.includes(`, target ${path.resolve(dir)}; `));
  assert.equal(toolsPart(line),`; build tools: ${defaultBuild.join(", ")}; review tools: ${defaultReview.join(", ")}`);
  assert.ok(!text.includes("bogus-token-004"));
});

test("a config's own tool lists replace the defaults whole and show in the start line", () => {
  const { starts } = startLog({ allowedTools: { build: ["Read", "Bash(git *)"], review: ["Grep"] } });
  assert.equal(starts.length, 1);
  assert.equal(toolsPart(starts[0]!), "; build tools: Read, Bash(git *); review tools: Grep");
});
