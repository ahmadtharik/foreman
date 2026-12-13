import type { Ticket } from "../types.ts";
import { attempt } from "./attempt.ts";
import type { CycleDeps } from "./cycle.ts";

/**
 * A QA ticket with a recorded pass: Done if its pull request is merged; otherwise,
 * unless supervised, squash-merge at the tested sha once CI is green.
 * Returns true when the ticket moved to Done.
 */
export async function mergePassed(deps: CycleDeps, t: Ticket, sha: string): Promise<boolean> {
  const { board, log, settings, dryRun = false } = deps;
  const n = t.number;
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
  const ci = await deps.pulls.ciStatus(sha);
  if (ci !== "green") {
    log(n, "waiting", `CI ${ci} on ${sha}`);
    return false;
  }
  const reason = `merged #${pr.number} at ${sha}`;
  if (dryRun) {
    log(n, "would merge", `#${pr.number} at ${sha}, CI green`);
    return false;
  }
  if (!(await attempt(log, n, "merge", `#${pr.number} at ${sha}, CI green`, () => deps.pulls.squashMerge(pr.number, sha)))) {
    return false;
  }
  // If this move fails, the next cycle sees the merged pull request and moves the ticket.
  return attempt(log, n, "move Done", reason, () => board.move(n, "Done", reason));
}
