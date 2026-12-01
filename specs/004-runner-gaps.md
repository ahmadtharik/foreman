# Spec 004: Runner gaps from the first live run

## Goal

Spec 003 was the first spec run by `npm run runner`. Ticket #37 needed a human four times, each for a different reason. This spec removes those reasons, so a spec like 003 needs no human after plan approval. The reasons are logged in FAILURES.md, dated 2026-11-28 and 2026-12-01.

## What it must do

**A returned ticket builds on current main.** When a build reuses the ticket's existing branch, the runner first merges `origin/main` into it, so the agent reads the current skills and code. If the merge has conflicts, the runner aborts the merge, leaves the branch unchanged, and moves the ticket to Needs human with the reason `merge conflict with main`. A build on a new branch is unchanged: it starts from `origin/main`.

**Default tool lists match what the stages need.** `DEFAULTS.allowedTools` in `src/config.ts` adds `Bash(node *)` to both stages and `Write` to review. Review needs `Write` to save the JSON body of its report before posting it. Nothing else is added.

**Done closes the issue.** When the runner moves a ticket to Done, it also closes the issue as completed. A ticket that is already closed is left alone.

**An expired login is not a failed run.** When an agent run fails because Claude Code is not signed in, or its login has expired, the run:
- does not count toward the three failed runs;
- leaves the ticket's status unchanged and releases the claim;
- writes the log line `agent login: sign in again with claude auth login`.

At start, the runner also runs `claude auth status`. If that shows no usable login, it prints the same message and exits 1 before taking the lock. The text that marks a login failure must come from Claude Code's real output, checked by running it.

**The start line shows the loaded settings.** The `start` log line also names the target path and each stage's allowed tools, so a config edited after start is visible in the log.

## Constraints

- TypeScript run by Node 24 with no build step. No new runtime dependencies.
- Unit tests fake git, the board, the agent and `fetch`. They never start Claude Code or call the network.
- No change to the stage table, the evidence check or the merge rules.

## Out of scope

- Re-reading the config while the runner is running.
- Opening pull requests from the runner. Agents still open their own.
- Any new board status or label.
- The run report (spec 005).

## How we will know it works

- Unit tests with fakes cover: a reused branch merged with main before a build, a merge conflict that goes to Needs human, a Done move that closes the issue, a login failure that adds no failed run, and the start line naming the tools.
- `npm run runner -- --dry-run` still changes nothing.
- Final check, done by a human, which also completes the F4 checks spec 003 did not show live:
  - The runner takes this spec from Ready to Done with no human action after plan approval.
  - During that run, set `claimTimeoutMin` to 5 and stop the runner while an agent is running. Start it again after 5 minutes, and the stale claim is released and the ticket picked up again.
  - A usage-limit pause is shown live only if a limit is reached. Otherwise it stays covered by unit tests, and RESULTS.md says so.
