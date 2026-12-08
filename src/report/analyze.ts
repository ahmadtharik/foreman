import { parseComment, type BoardEvent } from "../board/comments.ts";
import type { Status } from "../types.ts";

/**
 * Turns each ticket's issue, comments and pull request into the numbers of a
 * run report. Pure: reads no network, no files and no clock.
 */

export interface PullInput {
  number: number;
  url: string;
  state: "open" | "merged" | "closed";
  mergeCommitSha?: string;
  mergedAt?: Date;
  additions: number;
  deletions: number;
}

export interface TicketInput {
  number: number;
  title: string;
  status: Status | null;
  createdAt: Date;
  /** Oldest first. */
  comments: { body: string; createdAt: Date }[];
  pull?: PullInput;
}

export interface TimelineEntry {
  at: Date;
  event: BoardEvent;
  /** Set on moves only: true for the runner's moves, false for a human's. */
  byRunner?: boolean;
}

export interface TicketReport {
  number: number;
  title: string;
  status: Status | null;
  pull?: PullInput;
  /** At least one comment carries a Foreman event. */
  machineReadable: boolean;
  /** The last round event, else 1. */
  rounds: number;
  failedRuns: number;
  /** Moves to Needs human. */
  needsHuman: number;
  /** First move to Ready. */
  readyAt?: Date;
  /** Last move to Done. */
  doneAt?: Date;
  readyToDoneMs?: number;
  timeline: TimelineEntry[];
  doneWithoutHuman: boolean;
}

export interface RunReport {
  spec: string;
  planned: number;
  done: number;
  firstCreatedAt?: Date;
  lastDoneAt?: Date;
  totalMs?: number;
  additions: number;
  deletions: number;
  doneWithoutHuman: number;
  pauses: number;
  tickets: TicketReport[];
}

type Move = Extract<BoardEvent, { kind: "move" }>;

/** The moves `src/runner/cycle.ts` makes outside a claim: promote, resume and merge. */
function isRunnerOwnMove(move: Move): boolean {
  if (move.from === "Backlog" && move.to === "Ready" && move.reason === "all dependencies Done") return true;
  if (move.from === "Paused" && move.reason === "resumed after usage limit") return true;
  if (move.to === "Done" && /^(merged #\d+ at \S+|pull request #\d+ merged)$/.test(move.reason)) return true;
  return false;
}

/**
 * Index ranges, inclusive, covered by the runner's claims. A claim ends at
 * the next release, else the next claim, else the ticket's last comment.
 */
function claimSpans(events: (BoardEvent | undefined)[]): [number, number][] {
  const spans: [number, number][] = [];
  for (let i = 0; i < events.length; i++) {
    if (events[i]?.kind !== "claim") continue;
    let end = events.length - 1;
    for (let j = i + 1; j < events.length; j++) {
      const kind = events[j]?.kind;
      if (kind === "release" || kind === "claim") {
        end = j;
        break;
      }
    }
    spans.push([i, end]);
  }
  return spans;
}

export function analyzeTicket(input: TicketInput): TicketReport {
  const events = input.comments.map((c) => parseComment(c.body));
  const spans = claimSpans(events);
  const inClaim = (i: number) => spans.some(([start, end]) => start <= i && i <= end);

  let rounds = 1;
  let failedRuns = 0;
  let needsHuman = 0;
  let readyAt: Date | undefined;
  let doneAt: Date | undefined;
  let humanMoved = false;
  const timeline: TimelineEntry[] = [];

  events.forEach((event, i) => {
    if (!event) return;
    const at = input.comments[i]!.createdAt;
    if (event.kind !== "move") {
      if (event.kind === "round") rounds = event.round;
      else if (event.kind === "run-failed") failedRuns++;
      timeline.push({ at, event });
      return;
    }
    const byRunner = isRunnerOwnMove(event) || inClaim(i);
    if (!byRunner) humanMoved = true;
    if (event.to === "Needs human") needsHuman++;
    if (event.to === "Ready" && readyAt === undefined) readyAt = at;
    if (event.to === "Done") doneAt = at;
    timeline.push({ at, event, byRunner });
  });

  const machineReadable = timeline.length > 0;
  const report: TicketReport = {
    number: input.number,
    title: input.title,
    status: input.status,
    machineReadable,
    rounds,
    failedRuns,
    needsHuman,
    timeline,
    doneWithoutHuman: input.status === "Done" && machineReadable && needsHuman === 0 && !humanMoved,
  };
  if (input.pull) report.pull = input.pull;
  if (readyAt) report.readyAt = readyAt;
  if (doneAt) report.doneAt = doneAt;
  if (readyAt && doneAt) report.readyToDoneMs = doneAt.getTime() - readyAt.getTime();
  return report;
}

export function analyzeRun(spec: string, tickets: TicketInput[]): RunReport {
  const reports = tickets.map(analyzeTicket).sort((a, b) => a.number - b.number);
  const merged = reports.flatMap((t) => (t.pull?.state === "merged" ? [t.pull] : []));

  const run: RunReport = {
    spec,
    planned: reports.length,
    done: reports.filter((t) => t.status === "Done").length,
    additions: merged.reduce((sum, p) => sum + p.additions, 0),
    deletions: merged.reduce((sum, p) => sum + p.deletions, 0),
    doneWithoutHuman: reports.filter((t) => t.doneWithoutHuman).length,
    pauses: reports.reduce(
      (sum, t) => sum + t.timeline.filter((e) => e.event.kind === "move" && e.event.to === "Paused").length,
      0,
    ),
    tickets: reports,
  };

  const created = tickets.map((t) => t.createdAt.getTime());
  if (created.length > 0) run.firstCreatedAt = new Date(Math.min(...created));

  const allDone = reports.length > 0 && reports.every((t) => t.status === "Done" && t.doneAt);
  if (allDone && run.firstCreatedAt) {
    const last = Math.max(...reports.map((t) => t.doneAt!.getTime()));
    run.lastDoneAt = new Date(last);
    run.totalMs = last - run.firstCreatedAt.getTime();
  }
  return run;
}
