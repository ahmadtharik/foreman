import { setTimeout as sleep } from "node:timers/promises";
import { LOGIN_FIX, type AgentRunOutcome } from "../agent/types.ts";
import { parseComment } from "../board/comments.ts";
import type { StageConfig } from "../config.ts";
import type { Ticket } from "../types.ts";
import type { CycleDeps } from "./cycle.ts";
import { checkEvidence } from "./evidence.ts";

/** Runs in a row without a valid result that send a ticket to Needs human. */
export const MAX_FAILED_RUNS = 3;

/** Wait after the first usage limit with no readable reset time; doubles per usage limit in a row. */
export const BACKOFF_START_MIN = 30;
/** The longest backoff wait: 5 hours. */
export const BACKOFF_MAX_MIN = 300;

/**
 * When agents may start again after a usage limit. Lives in the runner process only:
 * a restart forgets it.
 */
export class UsageBackoff {
  resumeAt: Date | undefined;
  private inARow = 0;

  /** True while no Paused ticket may resume and no agent may start. */
  active(now: Date): boolean {
    return this.resumeAt !== undefined && now.getTime() < this.resumeAt.getTime();
  }

  /**
   * After one cycle's runs: any usage limit sets the resume time (the reset time when it was read
   * and is in the future, else the backoff); runs with no usage limit reset the backoff.
   */
  afterRuns(outcomes: AgentRunOutcome[], now: Date): Date | undefined {
    if (!outcomes.length) return undefined;
    const limits = outcomes.filter((o): o is Extract<AgentRunOutcome, { kind: "usage-limit" }> => o.kind === "usage-limit");
    if (!limits.length) {
      this.inARow = 0;
      return undefined;
    }
    const waitMin = Math.min(BACKOFF_START_MIN * 2 ** this.inARow, BACKOFF_MAX_MIN);
    this.inARow++;
    const resets = limits.map((o) => o.resetAt?.getTime() ?? 0).filter((t) => t > now.getTime());
    this.resumeAt = new Date(resets.length ? Math.max(...resets) : now.getTime() + waitMin * 60_000);
    return this.resumeAt;
  }
}

export async function applyOutcome(
  deps: CycleDeps,
  stage: StageConfig,
  ticket: Ticket,
  outcome: AgentRunOutcome,
  headSha: string,
) {
  const { board, log, settings } = deps;
  const n = ticket.number;

  if (outcome.kind === "usage-limit") {
    await board.move(n, "Paused", "usage limit reached");
    log(n, "pause", "usage limit reached");
    return;
  }
  if (outcome.kind === "login") {
    // Not the ticket's fault: count no failed run and move nothing until someone signs in.
    log(n, "agent login", LOGIN_FIX);
    return;
  }
  if (outcome.kind !== "result") {
    return runFailed(deps, ticket, `${outcome.kind}: ${outcome.error}`);
  }

  const r = outcome.result;
  if (r.stage !== stage.name || r.ticket !== n) {
    return runFailed(deps, ticket, `result for ${r.stage} #${r.ticket} does not match the ${stage.name} run on #${n}`);
  }
  const tr = stage.on[r.result];
  if (!tr) return runFailed(deps, ticket, `stage ${stage.name} has no rule for result ${r.result}`);

  // Rules enforced on top of the stage table: a pass needs evidence and merges
  // later; a build needs an open pull request and a diff within maxDiffLines.
  if (r.result === "pass") return acceptPass(deps, stage, ticket, headSha);
  if (tr.action === "retry") {
    log(n, "retry", `${r.result}: ${tr.log}`);
    return;
  }
  let to = tr.to;
  let reason = r.reason ? `${r.result}: ${r.reason}` : r.result;
  if (r.result === "built") {
    const tooBig = await checkBuild(deps, ticket);
    if (tooBig === undefined) return;
    if (tooBig) [to, reason] = ["Needs human", tooBig];
  }
  if (tr.countRound && ticket.round >= settings.maxRounds) {
    const reason = `round cap ${settings.maxRounds} reached`;
    await board.move(n, "Needs human", reason);
    log(n, "move Needs human", reason);
    return;
  }
  // The round goes up only once the move is done, so a failed move cannot cost a round.
  await board.move(n, to, reason);
  if (tr.countRound) await board.setRound(n, ticket.round + 1);
  log(n, `move ${to}`, reason);
}

/**
 * `target` with every method tried a second time, after `delayMs`, when its first call rejects.
 * The second error is the one thrown.
 */
export function retryOnce<T extends object>(target: T, delayMs: number): T {
  return new Proxy(target, {
    get(t, key) {
      const v: unknown = Reflect.get(t, key);
      if (typeof v !== "function") return v;
      return async (...args: unknown[]) => {
        try {
          return await v.apply(t, args);
        } catch {
          await sleep(delayMs);
          return v.apply(t, args);
        }
      };
    },
  });
}

/**
 * After `built`: the ticket needs an open pull request. Names files outside
 * "Files likely touched" in one comment. Returns the Needs human reason when the
 * diff is over maxDiffLines, "" when it may go on, or undefined after a failed run.
 */
export async function checkBuild(deps: CycleDeps, ticket: Ticket): Promise<string | undefined> {
  const { board, log, settings } = deps;
  const n = ticket.number;
  const pr = await deps.pulls.forTicket(n);
  if (!pr || pr.state !== "open") {
    await runFailed(deps, ticket, `built but no open pull request on foreman/ticket-${n}`);
    return undefined;
  }
  const files = await deps.pulls.files(pr.number);
  const listed = new Set(ticket.body?.filesLikelyTouched ?? []);
  const outside = files.paths.filter((p) => !listed.has(p));
  if (outside.length) {
    const list = outside.map((p) => `- ${p}`).join("\n");
    await board.comment(n, `Files outside "Files likely touched":\n${list}`);
    log(n, "comment", `${outside.length} files outside "Files likely touched"`);
  }
  if (files.changedLines > settings.maxDiffLines) {
    return `diff of ${files.changedLines} lines exceeds maxDiffLines ${settings.maxDiffLines}`;
  }
  return "";
}

/**
 * After `pass`: every test case needs evidence in the report posted since this
 * run's claim. Records the tested sha; the merge happens in a later cycle.
 */
export async function acceptPass(deps: CycleDeps, stage: StageConfig, ticket: Ticket, headSha: string): Promise<void> {
  const { board, log } = deps;
  const n = ticket.number;
  const all = await board.comments(n);
  const claimAt = all.findLastIndex((c) => {
    const e = parseComment(c);
    return e?.kind === "claim" && e.stage === stage.name;
  });
  const since = claimAt < 0 ? [] : all.slice(claimAt + 1);
  const problems = checkEvidence(ticket.body?.testCases ?? [], since);
  if (problems.length) return runFailed(deps, ticket, `pass rejected: ${problems.join("; ")}`);
  await board.recordPassed(n, headSha);
  log(n, "record pass", `tested ${headSha}, waiting to merge`);
}

export async function runFailed(deps: CycleDeps, ticket: Ticket, reason: string): Promise<void> {
  const { board, log } = deps;
  await board.recordRunFailed(ticket.number, reason);
  const count = ticket.failedRuns + 1;
  log(ticket.number, "run failed", `${reason} (${count} in a row)`);
  if (count >= MAX_FAILED_RUNS) {
    const why = `${MAX_FAILED_RUNS} runs in a row without a valid result`;
    await board.move(ticket.number, "Needs human", why);
    log(ticket.number, "move Needs human", why);
  }
}
