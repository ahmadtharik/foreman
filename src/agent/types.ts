import type { AgentResult, StageName, Ticket } from "../types.ts";

export interface AgentRunInput {
  stage: StageName;
  skill: string;
  ticket: Ticket;
  workdir: string; // the ticket's own git worktree
  round: number;
  /** Build of a returned ticket: the latest `Result: FAIL` report posted by the runner's own login. */
  reviewReport?: string;
}

/** What to do when Claude Code has no usable login; logged after `agent login`. */
export const LOGIN_FIX = "sign in again with claude auth login";

export type AgentRunOutcome =
  | { kind: "result"; result: AgentResult; transcript: string }
  /**
   * Plan usage limit hit: ticket goes to Paused, no round is counted, and no agent starts until a
   * resume time: `resetAt` when the message carried a readable reset time, else a backoff.
   */
  | { kind: "usage-limit"; resetAt?: Date; transcript: string }
  /** Agent finished but wrote no valid result block. */
  | { kind: "no-result"; error: string; transcript: string }
  /** Claude Code is not signed in or its login expired: no failed run is counted. */
  | { kind: "login"; error: string; transcript: string }
  | { kind: "crashed"; error: string; transcript: string };

/** "Run this stage on this ticket in this working copy and return a result." */
export interface AgentAdapter {
  run(input: AgentRunInput): Promise<AgentRunOutcome>;
}
