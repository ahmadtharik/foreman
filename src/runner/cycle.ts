import type { AgentAdapter, AgentRunOutcome } from "../agent/types.ts";
import type { BoardAdapter } from "../board/types.ts";
import type { Settings, StageConfig } from "../config.ts";
import type { Pulls } from "../github/pulls.ts";
import type { StageName, Status, Ticket } from "../types.ts";
import { attempt } from "./attempt.ts";
import { mergePassed } from "./merge.ts";
import { applyOutcome, retryOnce, type UsageBackoff } from "./outcome.ts";
import { makeScrub, scrubbedBoard } from "./scrub.ts";
import { MergeConflictError, type PreparedWorktree, type Worktrees } from "./worktree.ts";

export { attempt } from "./attempt.ts";
export { MAX_FAILED_RUNS, UsageBackoff } from "./outcome.ts";

/** `prepare` errors in a row for one ticket that count as one failed run. */
export const MAX_PREPARE_FAILURES = 3;
/** Wait before a failed board or GitHub call after the agent is tried again. */
export const RETRY_DELAY_MS = 2000;

/** One line per action: the ticket (or null), the action, and why. */
export type CycleLog = (ticket: number | null, action: string, reason: string) => void;

export interface CycleDeps {
  board: BoardAdapter;
  agents: Record<StageName, AgentAdapter>;
  worktrees: Worktrees;
  pulls: Pulls;
  settings: Settings;
  runnerId: string;
  now: () => Date;
  log: CycleLog;
  /** Log what would happen; no board write, worktree or agent call. */
  dryRun?: boolean;
  /** Strings replaced by `***` in every board text and log line. */
  secrets?: string[];
  /** The usage-limit resume time, kept across cycles by the caller. */
  backoff: UsageBackoff;
  /** `prepare` errors in a row per ticket, kept across cycles by the caller. A restart forgets them. */
  prepareFailures: Map<number, number>;
  /** Wait before a failed call after the agent is tried again; default RETRY_DELAY_MS. */
  retryDelayMs?: number;
}

/**
 * One pass of the runner: close Done tickets left open, resume Paused tickets, promote Backlog tickets,
 * release stale claims, merge passed tickets, then pick and run at most one
 * ticket per stage.
 */
export async function runCycle(deps: CycleDeps): Promise<void> {
  const { settings, dryRun = false } = deps;
  const scrub = makeScrub(deps.secrets ?? []);
  const log: CycleLog = (n, action, reason) => deps.log(n, scrub(action), scrub(reason));
  const board = dryRun ? deps.board : scrubbedBoard(deps.board, scrub);
  const timeoutMs = settings.claimTimeoutMin * 60_000;

  const tickets = await deps.board.list();
  tickets.sort((a, b) => a.number - b.number);
  const byNumber = new Map(tickets.map((t) => [t.number, t]));
  const outside = new Map<number, Status | null>();

  /** `null` when `get` failed: the dependency cannot be read. */
  const statusOf = async (n: number): Promise<Status | null> => {
    const open = byNumber.get(n);
    if (open) return open.status;
    if (!outside.has(n)) {
      try {
        outside.set(n, (await deps.board.get(n)).status);
      } catch {
        outside.set(n, null);
      }
    }
    return outside.get(n)!;
  };
  const unreadLogged = new Set<string>();
  const depsDone = async (t: Ticket): Promise<boolean> => {
    for (const d of t.body?.dependencies ?? []) {
      const s = await statusOf(d);
      if (s === null && !unreadLogged.has(`${t.number}:${d}`)) {
        unreadLogged.add(`${t.number}:${d}`);
        log(t.number, "blocked", `#${t.number} depends on #${d}, which cannot be read`);
      }
      if (s !== "Done") return false;
    }
    return true;
  };

  // 0. Close Done tickets whose issue is still open (a close that failed earlier).
  for (const t of tickets.filter((t) => t.status === "Done")) {
    const reason = "Done but the issue is still open";
    if (dryRun) log(t.number, "would close", reason);
    else await attempt(log, t.number, "close", reason, () => board.close(t.number));
  }

  // After a usage limit, nothing resumes and no agent starts until the resume time.
  const now = deps.now();
  const backingOff = deps.backoff.active(now);
  if (backingOff) log(null, "usage limit backoff", `no agent starts until ${deps.backoff.resumeAt!.toISOString()}`);

  // 1. Resume Paused tickets.
  for (const t of tickets.filter((t) => !backingOff && t.status === "Paused")) {
    const to = t.pausedFrom ?? "Ready";
    const reason = "resumed after usage limit";
    if (dryRun) log(t.number, "would resume", `to ${to}, ${reason}`);
    else if (!(await attempt(log, t.number, "resume", `to ${to}, ${reason}`, () => board.move(t.number, to, reason)))) continue;
    t.status = to;
    delete t.pausedFrom;
  }

  // 2. Promote Backlog tickets whose dependencies are all Done.
  for (const t of tickets.filter((t) => t.status === "Backlog")) {
    if (!t.body || !(await depsDone(t))) continue;
    const reason = "all dependencies Done";
    if (dryRun) log(t.number, "would promote", `to Ready, ${reason}`);
    else if (!(await attempt(log, t.number, "promote", `to Ready, ${reason}`, () => board.move(t.number, "Ready", reason)))) continue;
    t.status = "Ready";
  }

  // 3. Release stale claims.
  for (const t of tickets) {
    const c = t.claim;
    if (!c || now.getTime() - c.at.getTime() < timeoutMs) continue;
    const reason =
      `stale claim by ${c.by} for ${c.stage} since ${c.at.toISOString()}, ` +
      `older than ${settings.claimTimeoutMin} min`;
    if (dryRun) log(t.number, "would release", reason);
    else if (!(await attempt(log, t.number, "release", reason, () => board.release(t.number, reason)))) continue;
    delete t.claim;
  }

  // 4. Merge passed tickets (or wait for CI or a human).
  for (const t of tickets.filter((t) => t.status === "QA" && t.passedSha !== undefined)) {
    try {
      if (await mergePassed({ ...deps, board, log }, t, t.passedSha!)) t.status = "Done";
    } catch (e) {
      log(t.number, "merge check failed", (e as Error).message);
    }
  }

  // 5. Pick the lowest-numbered eligible ticket per stage.
  const picked = new Set<number>();
  const picks: { stage: StageConfig; ticket: Ticket }[] = [];
  for (const stage of backingOff ? [] : settings.stages) {
    for (const t of tickets) {
      if (picked.has(t.number) || !stage.triggers.includes(t.status)) continue;
      if (t.claim || !t.body || t.passedSha !== undefined || !(await depsDone(t))) continue;
      picked.add(t.number);
      picks.push({ stage, ticket: t });
      break;
    }
  }

  if (dryRun) {
    for (const { stage, ticket } of picks) log(ticket.number, `would start ${stage.name}`, `status ${ticket.status}`);
    return;
  }

  // 6. Run the picks; stages run at the same time.
  const outcomes = await Promise.all(picks.map(({ stage, ticket }) => runPick({ ...deps, board, log }, stage, ticket)));

  // 7. A usage limit in this cycle sets the resume time; runs without one reset the backoff.
  const resumeAt = deps.backoff.afterRuns(outcomes.filter((o) => o !== undefined), deps.now());
  if (resumeAt) log(null, "usage limit backoff", `no agent starts until ${resumeAt.toISOString()}`);
}

const FAIL_LINE = /^\s*Result:\s*FAIL\s*$/m;

/**
 * The latest `Result: FAIL` report among the runner's own comments (`comments` returns only those),
 * or undefined when there is none or the read fails.
 */
async function latestFailReport(deps: CycleDeps, n: number): Promise<string | undefined> {
  try {
    return (await deps.board.comments(n)).findLast((c) => FAIL_LINE.test(c));
  } catch (e) {
    deps.log(n, "report read failed", (e as Error).message);
    return undefined;
  }
}

/** The outcome's kind and reason, for a log line. */
function describeOutcome(o: AgentRunOutcome): string {
  if (o.kind === "result") return o.result.reason ? `${o.result.result}: ${o.result.reason}` : o.result.result;
  return "error" in o && o.error ? `${o.kind}: ${o.error}` : o.kind;
}

/** Claims, runs and applies one pick. Returns the agent's outcome, or undefined when no agent ran to an outcome. */
async function runPick(deps: CycleDeps, stage: StageConfig, ticket: Ticket): Promise<AgentRunOutcome | undefined> {
  const { board, log } = deps;
  const n = ticket.number;
  try {
    await board.claim(n, stage.name, deps.runnerId);
  } catch (e) {
    log(n, "skip", `claim failed: ${(e as Error).message}`);
    return undefined;
  }
  let outcome: AgentRunOutcome | undefined;
  log(n, `claim ${stage.name}`, `claimed by ${deps.runnerId}`);

  try {
    if (ticket.status === "Ready") {
      await board.move(n, "In progress", "build started");
      ticket.status = "In progress";
      ticket.failedRuns = 0;
    }
    const reviewReport = stage.name === "build" && ticket.round > 1 ? await latestFailReport(deps, n) : undefined;
    let headSha = "";
    let wt: PreparedWorktree | undefined;
    try {
      wt = await deps.worktrees.prepare(n, stage.name);
      deps.prepareFailures.delete(n);
    } catch (e) {
      if (e instanceof MergeConflictError) {
        const reason = "merge conflict with main";
        await board.move(n, "Needs human", reason);
        log(n, "move Needs human", `${reason}: ${e.message}`);
        return undefined;
      }
      // Usually git or the network, not the ticket: retry next cycle, and count a failed run only after a few in a row.
      const count = (deps.prepareFailures.get(n) ?? 0) + 1;
      log(n, "prepare failed", `${(e as Error).message} (${count} in a row)`);
      if (count < MAX_PREPARE_FAILURES) {
        deps.prepareFailures.set(n, count);
        return undefined;
      }
      deps.prepareFailures.delete(n);
      outcome = { kind: "crashed", error: `prepare failed ${count} times in a row: ${(e as Error).message}`, transcript: "" };
    }
    if (wt) {
      headSha = wt.headSha;
      for (const p of wt.removed) log(n, "remove leftover worktree", p);
      log(n, "skills from origin/main", wt.path);
      try {
        log(n, `run ${stage.name}`, `round ${ticket.round} in ${wt.path}`);
        outcome = await deps.agents[stage.name].run({
          stage: stage.name,
          skill: stage.skill,
          ticket,
          workdir: wt.path,
          round: ticket.round,
          ...(reviewReport !== undefined && { reviewReport }),
        });
      } catch (e) {
        outcome = { kind: "crashed", error: (e as Error).message, transcript: "" };
      } finally {
        const wtPath = wt.path;
        await attempt(log, n, "remove worktree", wtPath, () => deps.worktrees.remove(wtPath));
      }
    }
    const result = outcome!;
    // A board or GitHub error here would throw the agent's work away: each call is tried twice.
    const retryDelayMs = deps.retryDelayMs ?? RETRY_DELAY_MS;
    const retrying = { ...deps, board: retryOnce(board, retryDelayMs), pulls: retryOnce(deps.pulls, retryDelayMs) };
    try {
      await applyOutcome(retrying, stage, ticket, result, headSha);
    } catch (e) {
      log(n, "result lost", `${describeOutcome(result)} (${(e as Error).message})`);
    }
  } catch (e) {
    log(n, "error", (e as Error).message);
  } finally {
    await attempt(log, n, "release", `${stage.name} run finished`, () => board.release(n, `${stage.name} run finished`));
  }
  return outcome;
}
