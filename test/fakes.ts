// In-memory fakes for the board, the agents, the worktrees and the pull requests. No network, git or Claude Code.
import type { AgentAdapter, AgentRunInput, AgentRunOutcome } from "../src/agent/types.ts";
import {
  boardState,
  formatClaim,
  formatMove,
  formatPassed,
  formatRelease,
  formatRound,
  formatRunFailed,
} from "../src/board/comments.ts";
import type { BoardAdapter } from "../src/board/types.ts";
import type { CiStatus, PullFiles, PullRequest, Pulls, UpToDate } from "../src/github/pulls.ts";
import type { PreparedWorktree, Worktrees } from "../src/runner/worktree.ts";
import { parseTicket } from "../src/ticket.ts";
import type { Claim, StageName, Status, Ticket } from "../src/types.ts";

/** A ticket body that matches the template, with the given dependencies, test case ids and files. */
export function ticketBody(dependencies: number[] = [], cases: string[] = ["1"], files: string[] = ["src/x.ts"]): string {
  return [
    "## Summary",
    "Do a thing.",
    "## Context",
    "None.",
    "## Definition of done",
    "- [ ] It works.",
    "## Test cases",
    "| # | Type | Steps | Expected result |",
    "|---|------|-------|-----------------|",
    ...cases.map((id) => `| ${id} | check | Run it | It exits 0 |`),
    "## Dependencies",
    dependencies.length ? dependencies.map((d) => `- #${d}`).join("\n") : "None",
    "## Files likely touched",
    ...files.map((f) => `- ${f}`),
    "## Out of scope",
    "Everything else.",
  ].join("\n");
}

export interface FakeTicketInput {
  number: number;
  status: Status;
  deps?: number[];
  /** Test case ids; default ["1"]. */
  cases?: string[];
  /** Files likely touched; default ["src/x.ts"]. */
  files?: string[];
  rawBody?: string;
  round?: number;
  claim?: Claim;
  failedRuns?: number;
  passedSha?: string;
  /** Time stored in the seeded passed marker; none when unset. */
  passedAt?: Date;
  pausedFrom?: Status;
}

export function fakeTicket(input: FakeTicketInput): Ticket {
  const rawBody = input.rawBody ?? ticketBody(input.deps, input.cases, input.files);
  const t: Ticket = {
    number: input.number,
    title: `Ticket ${input.number}`,
    status: input.status,
    body: null,
    rawBody,
    round: input.round ?? 1,
    failedRuns: input.failedRuns ?? 0,
  };
  try {
    t.body = parseTicket(rawBody);
  } catch (e) {
    t.parseError = (e as Error).message;
  }
  if (input.claim) t.claim = input.claim;
  if (input.passedSha !== undefined) t.passedSha = input.passedSha;
  if (input.passedAt !== undefined) t.passedAt = input.passedAt;
  if (input.pausedFrom !== undefined) t.pausedFrom = input.pausedFrom;
  return t;
}

export interface BoardCall {
  method: string;
  number: number;
  args: unknown[];
}

const WRITES = new Set<string>(["create", "claim", "release", "move", "close", "setRound", "comment", "recordRunFailed", "recordPassed"]);

/** A board write, the methods `failAfter` can make fail. */
export type BoardWrite = "create" | "claim" | "release" | "move" | "close" | "setRound" | "comment" | "recordRunFailed" | "recordPassed";

/** The fake runner's GitHub login. Only its comments count for board state, as on `GitHubBoard`. */
export const RUNNER_LOGIN = "runner";

export interface FakeComment {
  author: string;
  body: string;
}

/**
 * In-memory board with the same state rules as the GitHub board: every write appends a
 * runner comment, and claim, round, failed runs, passed sha and paused-from are rebuilt
 * with `boardState` from the runner's comments only.
 */
export class FakeBoard implements BoardAdapter {
  readonly tickets = new Map<number, Ticket>();
  /** Tickets not in the open list (e.g. closed), readable with `get`. */
  readonly closed = new Map<number, Ticket>();
  /** Issues closed with `close`; `list` leaves them out. */
  readonly closedNumbers = new Set<number>();
  /** When set, `close` rejects with it. */
  closeError?: Error;
  /** When set, `comments` rejects with it. */
  commentsError?: Error;
  readonly calls: BoardCall[] = [];
  /** Every text written to the board. */
  readonly texts: string[] = [];
  /** Comments per ticket, oldest first, with their authors. */
  readonly commentLog = new Map<number, FakeComment[]>();
  readonly claimTimeoutMin: number;
  readonly now: () => Date;
  /** Tickets whose initial state fields are already turned into runner comments. */
  readonly #seeded = new Set<number>();
  #failure?: { method: BoardWrite; steps: number; times: number };

  constructor(tickets: Ticket[], opts: { claimTimeoutMin?: number; now?: () => Date } = {}) {
    for (const t of tickets) this.tickets.set(t.number, t);
    this.claimTimeoutMin = opts.claimTimeoutMin ?? 60;
    this.now = opts.now ?? (() => new Date());
  }

  get writes(): BoardCall[] {
    return this.calls.filter((c) => WRITES.has(c.method));
  }

  callsFor(number: number, method?: string): BoardCall[] {
    return this.calls.filter((c) => c.number === number && (!method || c.method === method));
  }

  /** `method` throws `Error("fake failure")` on its next `times` calls (default once), after `steps` further successful board writes. */
  failAfter(method: BoardWrite, steps: number, times = 1): void {
    this.#failure = { method, steps, times };
  }

  /** The open or closed ticket, with its state rebuilt from comments. */
  #find(number: number): Ticket | undefined {
    const t = this.tickets.get(number) ?? this.closed.get(number);
    if (t) this.#sync(t);
    return t;
  }

  #t(number: number): Ticket {
    const t = this.#find(number);
    if (!t) throw new Error(`#${number} not found`);
    return t;
  }

  /**
   * The first time the board sees a ticket built with state fields (e.g. `fakeTicket({ claim })`),
   * it puts runner comments holding that state before any other comment, so comments stay the only source.
   */
  #seed(t: Ticket): void {
    if (this.#seeded.has(t.number)) return;
    this.#seeded.add(t.number);
    const bodies: string[] = [];
    if (t.pausedFrom !== undefined) bodies.push(formatMove(t.pausedFrom, "Paused", "seeded"));
    if (t.round !== 1) bodies.push(formatRound(t.round));
    if (t.claim) bodies.push(formatClaim(t.claim));
    for (let i = 0; i < t.failedRuns; i++) bodies.push(formatRunFailed("seeded"));
    if (t.passedSha !== undefined) bodies.push(formatPassed(t.passedSha, t.passedAt));
    const list = this.commentLog.get(t.number) ?? [];
    list.unshift(...bodies.map((body) => ({ author: RUNNER_LOGIN, body })));
    this.commentLog.set(t.number, list);
  }

  #sync(t: Ticket): void {
    this.#seed(t);
    const own = (this.commentLog.get(t.number) ?? []).filter((c) => c.author === RUNNER_LOGIN).map((c) => c.body);
    const state = boardState(own);
    t.round = state.round;
    t.failedRuns = state.failedRuns;
    if (state.claim) t.claim = state.claim;
    else delete t.claim;
    if (state.passedSha !== undefined) t.passedSha = state.passedSha;
    else delete t.passedSha;
    if (state.passedAt !== undefined) t.passedAt = state.passedAt;
    else delete t.passedAt;
    if (state.pausedFrom !== undefined) t.pausedFrom = state.pausedFrom;
    else delete t.pausedFrom;
  }

  /** A comment on the ticket. The default author is not the runner, so it never changes state. */
  addComment(number: number, body: string, author = "someone"): void {
    const t = this.tickets.get(number) ?? this.closed.get(number);
    if (t) this.#seed(t);
    const list = this.commentLog.get(number) ?? [];
    list.push({ author, body });
    this.commentLog.set(number, list);
    if (t) this.#sync(t);
  }

  #record(method: string, number: number, ...args: unknown[]): void {
    this.calls.push({ method, number, args });
    for (const a of args) if (typeof a === "string") this.texts.push(a);
  }

  /** Records a write, then throws if `failAfter` picked this call. */
  #write(method: BoardWrite, number: number, ...args: unknown[]): void {
    this.#record(method, number, ...args);
    const f = this.#failure;
    if (f?.method === method && f.steps === 0) {
      if (--f.times === 0) this.#failure = undefined;
      throw new Error("fake failure");
    }
  }

  /** Counts one successful write toward a pending `failAfter`. */
  #succeeded(): void {
    if (this.#failure && this.#failure.steps > 0) this.#failure.steps--;
  }

  /** Appends a runner comment for a write and counts the write as successful. */
  #post(number: number, body: string): void {
    this.#t(number);
    this.addComment(number, body, RUNNER_LOGIN);
    this.#succeeded();
  }

  async create(input: { title: string; body: string; status: Status }): Promise<Ticket> {
    const number = Math.max(0, ...this.tickets.keys()) + 1;
    this.#write("create", number, input.title, input.body, input.status);
    const t = fakeTicket({ number, status: input.status, rawBody: input.body });
    this.tickets.set(number, t);
    this.#succeeded();
    return structuredClone(this.#t(number));
  }

  async get(number: number): Promise<Ticket> {
    this.#record("get", number);
    return structuredClone(this.#t(number));
  }

  async list(filter?: { statuses?: Status[] }): Promise<Ticket[]> {
    this.calls.push({ method: "list", number: 0, args: [filter] });
    return [...this.tickets.values()]
      .filter((t) => !this.closedNumbers.has(t.number))
      .filter((t) => !filter?.statuses || filter.statuses.includes(t.status))
      .map((t) => structuredClone(this.#t(t.number)));
  }

  async claim(number: number, stage: StageName, by: string): Promise<Claim> {
    this.#write("claim", number, stage, by);
    const current = this.#t(number).claim;
    const now = this.now();
    if (current && now.getTime() - current.at.getTime() < this.claimTimeoutMin * 60_000) {
      throw new Error(`#${number} is already claimed by ${current.by}`);
    }
    const claim: Claim = { by, stage, at: now };
    this.#post(number, formatClaim(claim));
    return claim;
  }

  async release(number: number, reason: string): Promise<void> {
    this.#write("release", number, reason);
    this.#post(number, formatRelease(reason));
  }

  async move(number: number, to: Status, reason: string): Promise<void> {
    this.#write("move", number, to, reason);
    const t = this.#t(number);
    this.#post(number, formatMove(t.status, to, reason));
    t.status = to;
    if (to === "Done") await this.close(number);
  }

  /** Recorded as a write; rejects with `closeError` when set. */
  async close(number: number): Promise<void> {
    this.#write("close", number);
    if (this.closeError) throw this.closeError;
    this.closedNumbers.add(number);
    this.#succeeded();
  }

  async setRound(number: number, round: number): Promise<void> {
    this.#write("setRound", number, round);
    this.#post(number, formatRound(round));
  }

  async comment(number: number, body: string): Promise<void> {
    this.#write("comment", number, body);
    this.#post(number, body);
  }

  async recordRunFailed(number: number, reason: string): Promise<void> {
    this.#write("recordRunFailed", number, reason);
    this.#post(number, formatRunFailed(reason));
  }

  async recordPassed(number: number, sha: string): Promise<void> {
    this.#write("recordPassed", number, sha);
    this.#post(number, formatPassed(sha, this.now()));
  }

  /** The runner's own comment bodies, oldest first, as on `GitHubBoard`. */
  async comments(number: number): Promise<string[]> {
    this.#record("comments", number);
    if (this.commentsError) throw this.commentsError;
    return (this.commentLog.get(number) ?? []).filter((c) => c.author === RUNNER_LOGIN).map((c) => c.body);
  }
}

/** An agent that returns queued outcomes, or `fallback` when the queue is empty. */
export class FakeAgent implements AgentAdapter {
  readonly runs: AgentRunInput[] = [];
  readonly queue: (AgentRunOutcome | ((input: AgentRunInput) => AgentRunOutcome))[];
  fallback: (input: AgentRunInput) => AgentRunOutcome;

  constructor(...queue: (AgentRunOutcome | ((input: AgentRunInput) => AgentRunOutcome))[]) {
    this.queue = queue;
    this.fallback = () => ({ kind: "no-result", error: "no FOREMAN-RESULT block", transcript: "" });
  }

  async run(input: AgentRunInput): Promise<AgentRunOutcome> {
    this.runs.push(input);
    const next = this.queue.shift();
    if (!next) return this.fallback(input);
    return typeof next === "function" ? next(input) : next;
  }
}

/** Worktrees that only record calls. */
export class FakeWorktrees implements Worktrees {
  readonly calls: { method: "prepare" | "remove"; args: unknown[] }[] = [];
  headSha = "abc123";
  /** Leftover worktrees the next prepare reports as removed. */
  removed: string[] = [];

  async prepare(ticket: number, stage: StageName): Promise<PreparedWorktree> {
    this.calls.push({ method: "prepare", args: [ticket, stage] });
    return { path: `/runs/ticket-${ticket}-${stage}`, branch: `foreman/ticket-${ticket}`, headSha: this.headSha, removed: this.removed };
  }

  async remove(path: string): Promise<void> {
    this.calls.push({ method: "remove", args: [path] });
  }
}

export interface PullsCall {
  method: "forTicket" | "files" | "ciStatus" | "upToDate" | "squashMerge";
  args: unknown[];
}

/** Pull requests in memory: one per ticket, files per pull request, CI per sha. */
export class FakePulls implements Pulls {
  readonly calls: PullsCall[] = [];
  /** The pull request `forTicket` returns, by ticket number. */
  readonly byTicket = new Map<number, PullRequest>();
  readonly filesByPr = new Map<number, PullFiles>();
  readonly ci = new Map<string, CiStatus>();
  /** What `upToDate` returns, by pull request number; default `clean`. */
  readonly upToDateByPr = new Map<number, UpToDate>();
  /** When set, `squashMerge` rejects with it. */
  mergeError?: Error;

  /**
   * Adds an open pull request for `ticket` and returns it.
   * Without `additions` and `deletions`, every changed line counts as an addition.
   */
  open(
    ticket: number,
    pr: number,
    files: Omit<PullFiles, "additions" | "deletions"> & Partial<PullFiles> = { paths: [], changedLines: 0 },
  ): PullRequest {
    const p: PullRequest = {
      number: pr,
      url: `https://github.com/owner/target/pull/${pr}`,
      headRef: `foreman/ticket-${ticket}`,
      headSha: "head",
      state: "open",
    };
    this.byTicket.set(ticket, p);
    this.filesByPr.set(pr, { additions: files.changedLines, deletions: 0, ...files });
    return p;
  }

  get merges(): unknown[][] {
    return this.calls.filter((c) => c.method === "squashMerge").map((c) => c.args);
  }

  async forTicket(ticket: number): Promise<PullRequest | undefined> {
    this.calls.push({ method: "forTicket", args: [ticket] });
    const p = this.byTicket.get(ticket);
    return p && { ...p };
  }

  async files(pr: number): Promise<PullFiles> {
    this.calls.push({ method: "files", args: [pr] });
    const f = this.filesByPr.get(pr);
    if (!f) throw new Error(`no files for pull request #${pr}`);
    return structuredClone(f);
  }

  async ciStatus(sha: string): Promise<CiStatus> {
    this.calls.push({ method: "ciStatus", args: [sha] });
    return this.ci.get(sha) ?? "pending";
  }

  async upToDate(pr: number): Promise<UpToDate> {
    this.calls.push({ method: "upToDate", args: [pr] });
    return this.upToDateByPr.get(pr) ?? "clean";
  }

  async squashMerge(pr: number, sha: string): Promise<void> {
    this.calls.push({ method: "squashMerge", args: [pr, sha] });
    if (this.mergeError) throw this.mergeError;
    for (const p of this.byTicket.values()) if (p.number === pr) p.state = "merged";
  }
}
