import type { Ticket } from "../types.ts";
import { attempt } from "./attempt.ts";
import type { CycleDeps } from "./cycle.ts";

/**
 * A QA ticket with a recorded pass: Done if its pull request is merged. Otherwise, unless
 * supervised, squash-merge at the tested sha once CI is green and the pull request is up to
 * date with main. A closed pull request, a moved head, red CI, CI pending past `ciTimeoutMin`
 * or a rejected merge go to Needs human; a pull request behind main waits.
 * Returns true when the ticket moved to Done.
 */
export async function mergePassed(deps: CycleDeps, t: Ticket, sha: string): Promise<boolean> {
  const { board, log, settings, dryRun = false } = deps;
  const n = t.number;
  const needsHuman = async (reason: string): Promise<false> => {
    if (dryRun) log(n, "would move Needs human", reason);
    else await attempt(log, n, "move Needs human", reason, () => board.move(n, "Needs human", reason));
    return false;
  };

  const pr = await deps.pulls.forTicket(n);
  if (!pr) {
    log(n, "waiting", `no pull request on foreman/ticket-${n}`);
    return false;
  }
  if (pr.state === "merged") {
    const reason = `pull request #${pr.number} merged`;
    if (dryRun) log(n, "would move Done", reason);
    else if (!(await attempt(log, n, "move Done", reason, () => board.move(n, "Done", reason)))) return false;
    return true;
  }
  if (settings.autonomy === "supervised") {
    log(n, "waiting", "for a human to merge");
    return false;
  }
  if (pr.state === "closed") return needsHuman("pull request closed without merging");
  if (pr.headSha !== sha) return needsHuman("PR head moved after the review");

  const ci = await deps.pulls.ciStatus(sha);
  if (ci === "red") return needsHuman(`CI red on ${sha}`);
  if (ci === "pending") {
    // Timed from the passed marker; a marker written before it carried a time never times out.
    const since = t.passedAt;
    if (since && deps.now().getTime() - since.getTime() >= settings.ciTimeoutMin * 60_000) {
      return needsHuman(`CI pending for more than ${settings.ciTimeoutMin} min`);
    }
    log(n, "waiting", `CI pending on ${sha}`);
    return false;
  }

  const upToDate = await deps.pulls.upToDate(pr.number);
  if (upToDate === "behind") {
    log(n, "waiting", "behind main, waiting for the branch update and CI");
    return false;
  }
  if (upToDate !== "clean") {
    log(n, "waiting", `#${pr.number} is not mergeable yet`);
    return false;
  }

  const reason = `merged #${pr.number} at ${sha}`;
  if (dryRun) {
    log(n, "would merge", `#${pr.number} at ${sha}, CI green`);
    return false;
  }
  try {
    await deps.pulls.squashMerge(pr.number, sha);
  } catch (e) {
    const message = (e as Error).message;
    log(n, "merge failed", message);
    return needsHuman(`merge rejected: ${message}`);
  }
  log(n, "merge", `#${pr.number} at ${sha}, CI green`);
  // If this move fails, the next cycle sees the merged pull request and moves the ticket.
  return attempt(log, n, "move Done", reason, () => board.move(n, "Done", reason));
}
