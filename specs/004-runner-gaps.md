# Spec 004: Runner gaps from the first live run

## Goal

Spec 003 was the first spec run by `npm run runner`. Ticket #37 needed a human four times, each for a different reason. This spec removes those reasons, so a spec like 003 needs no human after plan approval. The reasons are logged in FAILURES.md, dated 2026-11-28 and 2026-12-01.

## What it must do

**A returned ticket builds on current main.** When a build reuses the ticket's existing branch, `prepare` in `src/runner/worktree.ts` first merges `origin/main` into it, so the agent reads the current skills and code. If the merge has conflicts, `prepare` aborts the merge and leaves the branch unchanged. It reports the conflict as its own kind of error, distinct from other git failures. The cycle moves the ticket to Needs human with the reason `merge conflict with main` and does not count a failed run. Fetch, checkout and other git errors keep their current behaviour. A build on a new branch is unchanged: it starts from `origin/main`.

**Default tool lists match what the stages need.** `DEFAULTS.allowedTools` in `src/config.ts` adds `Bash(node *)` to both stages and `Write` to review. Review needs `Write` to save the JSON body of its report before posting it. Nothing else is added. A local `foreman.config.json` that sets its own `allowedTools` replaces the defaults whole, as it does today, so it needs the same edit by hand.

**Done closes the issue.** Every move the runner makes to Done also closes the issue as completed. That covers both paths: a passed ticket merged by the runner, and a pull request merged by a human in supervised mode. The close is part of the board adapter's move to Done, so both paths get it. A ticket that is already closed is left alone. If the close fails, the runner logs it and tries again on a later cycle, as it does for a failed move after a merge.

**An expired login is not a failed run.** When an agent run fails because Claude Code is not signed in, or its login has expired, the run:
- does not count toward the three failed runs;
- leaves the status as the run found it. A Ready ticket was already moved to In progress when its build started, so it stays In progress, and the next cycle picks it up as a returned build;
- releases the claim;
- writes the log line `agent login: sign in again with claude auth login`.

At start, the runner also runs `claude auth status`. If that shows no usable login, it prints the same message and exits 1 before taking the lock. With `--dry-run` the login check is skipped, and the output says it was skipped. The text that marks a login failure must come from Claude Code's real output, checked by running it.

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

- Unit tests with fakes are the proof for each fix. They cover:
  - a reused branch merged with main before a build;
  - a merge conflict that goes to Needs human without a failed run;
  - both Done paths closing the issue, and a failed close retried;
  - a login failure that adds no failed run;
  - the start check refusing to start with no login;
  - the start line naming the tools.
- `npm run runner -- --dry-run` still changes nothing.
- This spec is built by the current runner, which still has these gaps, so its own run cannot prove the fixes. Spec 005 is the live proof: it runs under the fixed runner, and its final check covers that.
