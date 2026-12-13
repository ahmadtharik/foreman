# Spec 007: Fixes from the December codebase review

## Goal

Fix the correctness, security and test-gap findings from `reviews/2026-12-codebase-review.md` that can wedge a board or let a build through unchecked. The review is the source for every detail below: each item names its findings (R numbers) and the report gives file, scenario and proposed fix. R1 (any account could post a hidden pass marker) is already fixed by PR #81, so item 1 here is only R17.

This spec also tests the reviewer. It has returned 0 fails in 24 tickets and caught 1 of 1 planted bugs, which is too little to trust. The planted-bug audit for this spec is recorded in RESULTS.md and not in this file.

## What it must do

Nine items. Each is one ticket. "After" lists the tickets it must follow. Tickets that share a file are chained.

1. **Build prompt carries only the runner's own review report** (R17). The runner puts the latest review report posted by the token's own login into the build prompt, and `.claude/skills/foreman-build/SKILL.md` says to use only that and not to read issue comments for a report. After: 2.
2. **Fake board derives state from comments** (R19). In `test/fakes.ts`, `FakeBoard` keeps one comment list with an author per comment and derives claim, round, failed runs, passed sha and paused-from with the real `boardState`. It gets a hook to fail a named call after N steps. Test-only change; existing tests pass unchanged. After: none.
3. **Merge or escalate, never wait forever** (R3, R8, R22). A passed ticket moves to Needs human with a named reason when CI is red at the tested sha, when the PR head is no longer the tested sha, when the PR is closed unmerged, and when CI stays pending past a new `ciTimeoutMin` setting. Before merging, the PR must be up to date with main (`mergeable_state` clean); when behind, the runner waits for CI on the updated branch. Rewrite test `24.5b` to the new rule and say so in the PR. After: 9.
4. **Usage-limit backoff and an exact limit match** (R4, R5, R22). After a usage-limit outcome no agent starts until a resume time: the reset time from Claude's own message when it can be read, else a backoff of 30 minutes, doubling, capped at 5 hours. Paused tickets resume only after it. Only Claude Code's own limit message (`You've hit your ... limit` and known variants, anchored) counts; a GitHub "API rate limit exceeded" message is a crash. Rewrite test `6` and say so in the PR. After: 9.
5. **Board writes that fail halfway recover** (R2, R32, R13). `move` adds the new status label before it removes the old ones. A claim posts its comment before its label and removes the label on failure. `list` logs, once per cycle, each open Foreman issue without exactly one status label, and each dependency that cannot be read. After: 1.
6. **Reviewer hardening** (R33, R34, R35, R36). Reviews and builds take `.claude/` from `origin/main`, not from the branch. `foreman-review` gets a fixed diff step: list deleted or changed assertions, skipped tests and files outside the ticket; any unexplained one is a fail. For `check` cases the evidence cell must contain the command and a quoted output line, and `checkEvidence` rejects a row without them. Step 5 gets a code-level version: for each changed function, one bad input and one error path, run directly. After: 8.
7. **Agent env and token** (R15, R16, R18). `agentEnv` becomes an allow-list (`PATH`, `HOME` or `USERPROFILE`, `APPDATA`, `TEMP`, `SystemRoot`, the Claude Code and git variables it needs, plus `keepEnv`). Agents get their own token (`FOREMAN_AGENT_TOKEN`), not the runner's. One scrub function covers the token in plain, URL-encoded and base64 forms. README and the planner skill say the allow-list guards against mistakes, not a hostile agent. Protecting `main` so only the runner merges is a setting on the repo and is done by Ahmad; the ticket documents it. After: 9.
8. **Runner git and post-run errors** (R6, R7, R11, R12, R14). Git calls in `GitWorktrees` run one at a time. The runner's git uses `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never` and a timeout. At start the runner removes every worktree under `runs/worktrees`, and a failed `prepare` removes the worktree it created. An error before the agent starts is logged as `prepare failed` and retried without counting as a failed run, until N cycles in a row. Post-run board and pulls calls retry once with a short backoff; the round is recorded after the move; if it still fails the log says `result lost` with the result. After: 4.
9. **Split `cycle.ts`** (R24). No behaviour change. `src/runner/cycle.ts` keeps phases and picking; `outcome.ts` takes `applyOutcome`, `checkBuild`, `acceptPass`, `runFailed`; `merge.ts` takes `mergePassed`; `scrub.ts` takes the scrubbing board. All existing tests pass unchanged. After: none.

## Constraints

- TypeScript run by Node 24 with no build step. No new runtime dependencies.
- Unit tests fake git, the board, the agent and `fetch`. They never start Claude Code, push, or call the network.
- A test that must change because the rule changed (`24.5b`, `6`) is rewritten to the new rule, with the reason in the PR. Other tests are not weakened or deleted.
- No change to board statuses or the stage table beyond what an item says.
- Items 3 and 4 both change `outcome.ts`: the plan chains 3 before 4. Each new file from item 9 stays under 300 lines.

## Out of scope

Moved to a later spec (finding numbers from the review): the shared `GitHubClient` and `makeScrub` (R25, R26), deep config merge and full `validate` (R27, R28), config-relative paths (R29), resumable `create-tickets` (R30), a runner marker on moves for the report (R23), process-tree kill on timeout and stop (R10), `exec` tests (R20), a Windows CI job (R21), single-runner-per-board (R9), exit text for timeouts (R31).

## How we will know it works

- Each item has unit tests with fakes that fail before the change and pass after: an outsider comment changes nothing; a half-failed move leaves a recoverable label state; each escalation in item 3 reaches Needs human; a GitHub rate-limit message is a crash and a Claude limit message pauses until the resume time; a loosened assertion or an out-of-scope file makes the reviewer fail; an unknown env variable is dropped from the agent env.
- `npm run check` passes after every ticket.
- Planted-bug audit: about 5 tickets get a bug planted after the build and before the review. The result, caught or missed, goes in RESULTS.md. A miss leads to a fix in `.claude/skills/foreman-review/SKILL.md` and a FAILURES.md row.
- This spec is built by the runner as it is today, so the fixes prove themselves only on the next spec's run.
