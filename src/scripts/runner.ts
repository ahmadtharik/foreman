// The runner: repeats runCycle every pollIntervalSec against the real board.
// Usage: npm run runner            (loops until stopped)
//        npm run runner -- --dry-run  (one cycle, prints what it would do, changes nothing)
import { hostname } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ClaudeCodeAgent, exec, loginUsable } from "../agent/claude-code.ts";
import { withTranscripts } from "../agent/transcript.ts";
import { LOGIN_FIX } from "../agent/types.ts";
import { GitHubBoard } from "../board/github.ts";
import { loadSettings, type Settings } from "../config.ts";
import { GitHubPulls } from "../github/pulls.ts";
import { runCycle, UsageBackoff, type CycleDeps, type CycleLog } from "../runner/cycle.ts";
import { acquireLock, type Lock } from "../runner/lock.ts";
import { checkPush, PUSH_FIX } from "../runner/push-check.ts";
import { createLog } from "../runner/log.ts";
import { makeScrub } from "../runner/scrub.ts";
import { GitWorktrees } from "../runner/worktree.ts";

const token = process.env.FOREMAN_GITHUB_TOKEN;
if (!token) {
  console.error("FOREMAN_GITHUB_TOKEN is not set");
  process.exit(1);
}
// Agents get their own token (agentEnv passes it as FOREMAN_GITHUB_TOKEN), never the runner's.
const agentToken = process.env.FOREMAN_AGENT_TOKEN ?? "";
const secrets = [token, agentToken];
const dryRun = process.argv.includes("--dry-run");
const redact = makeScrub(secrets);

let settings: Settings;
try {
  settings = loadSettings();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
const writeLog = createLog({ dir: path.resolve("logs"), secrets });
let logged = 0;
const log: CycleLog = (ticket, action, reason) => {
  logged++;
  writeLog(ticket, action, reason);
};

// agentEnv passes only allow-listed variables and the agent token. Each run's output is saved, tokens redacted.
const agent = (tools: string[]) =>
  withTranscripts(
    new ClaudeCodeAgent({
      allowedTools: tools,
      timeoutMs: settings.agentTimeoutMin * 60_000,
      onLeftovers: (ticket) => log(ticket, "stop leftovers", "the agent had left programs running"),
    }),
    { dir: path.resolve("runs/transcripts"), secrets, log },
  );

const worktreeRoot = path.resolve("runs/worktrees");
const worktrees = new GitWorktrees({ repoPath: path.resolve(settings.targetPath), root: worktreeRoot });

const deps: CycleDeps = {
  board: new GitHubBoard({
    repo: settings.targetRepo,
    token,
    claimTimeoutMin: settings.claimTimeoutMin,
    onWarn: (message) => log(null, "lost ticket", message),
  }),
  agents: { build: agent(settings.allowedTools.build), review: agent(settings.allowedTools.review) },
  worktrees,
  pulls: new GitHubPulls({ repo: settings.targetRepo, token }),
  settings,
  runnerId: `${hostname()}-${process.pid}`,
  now: () => new Date(),
  log,
  dryRun,
  secrets,
  backoff: new UsageBackoff(),
  prepareFailures: new Map(),
};

if (dryRun) {
  log(null, "login check", "skipped in dry run");
  log(null, "push check", "skipped in dry run");
  const before = logged;
  try {
    await runCycle(deps);
  } catch (e) {
    console.error(redact(`dry run failed: ${(e as Error).message}`));
    process.exit(1);
  }
  if (logged === before) log(null, "dry run", "nothing to do");
  process.exit(0);
}

// An expired login would fail every run; refuse to start instead.
let loginOk = false;
try {
  const status = await exec("claude", ["auth", "status"], process.cwd(), 30_000);
  loginOk = loginUsable(status.code, status.stdout, new Date());
} catch {
  /* claude could not start, e.g. not on PATH */
}
if (!loginOk) {
  console.error(`agent login: ${LOGIN_FIX}`);
  process.exit(1);
}

// A push that needs a sign-in prompt would hang every build; refuse to start instead.
const push = await checkPush(path.resolve(settings.targetPath));
if (!push.ok) {
  console.error(`git push: ${PUSH_FIX}`);
  console.error(redact(push.error));
  process.exit(1);
}

let lock: Lock;
try {
  lock = acquireLock("foreman.lock", log);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
process.on("exit", () => lock.release());
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log(null, "stop", `received ${signal}`);
    process.exit(0);
  });
}

// Holding the lock, no other runner uses these worktrees: whatever is left there is from a stopped run.
try {
  const count = await worktrees.cleanAll();
  log(null, "clean worktrees", `removed ${count} under ${worktreeRoot}`);
} catch (e) {
  log(null, "clean worktrees failed", (e as Error).message);
}

log(
  null,
  "start",
  `runner ${deps.runnerId} on ${settings.targetRepo}, every ${settings.pollIntervalSec}s, target ${path.resolve(settings.targetPath)}; ` +
    `build tools: ${settings.allowedTools.build.join(", ")}; review tools: ${settings.allowedTools.review.join(", ")}`,
);
if (!agentToken) log(null, "no agent token", "FOREMAN_AGENT_TOKEN is not set, so agents get no GitHub token");
for (;;) {
  try {
    await runCycle(deps);
  } catch (e) {
    log(null, "cycle failed", (e as Error).message);
  }
  await sleep(settings.pollIntervalSec * 1000);
}
