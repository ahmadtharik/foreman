# Spec 006: Push check and saved agent output

## Goal

Close the last two gaps that FAILURES.md lists as open. A git login that cannot push without a prompt sent #47 to Needs human after its build hung (2026-12-03). The runner keeps no agent output, so the cause of #49's rejected passes was found only in Claude Code's own session log (2026-12-06). This spec makes the first fail fast and the second easy to read.

## What it must do

**Git can push before the runner starts.** At start, after the login check and before taking the lock, the runner checks that git can push from `targetPath` without a prompt. It runs `git push --dry-run origin HEAD:refs/heads/foreman-push-check` there, with `GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never` set, and a 60 second timeout. A dry-run push creates no branch. If the command fails or times out, the runner prints `git push: sign in so git can push without a prompt, for example with git credential-manager github login` and the command's own error, then exits 1. With `--dry-run` the check is skipped, and the output says it was skipped, as it does for the login check.

Checked on this machine: with working credentials the command exits 0 in about 1 second. With no credential helper (`git -c credential.helper=`) it exits 128 at once with `terminal prompts disabled`.

**A push in an agent run fails instead of hanging.** The agent environment (`agentEnv` in `src/agent/env.ts`) sets `GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never`, so a build whose push needs a sign-in gets an error it can report as blocked, not a wait until the agent timeout.

**Each agent run's output is saved.** After every agent run, the runner writes what the agent printed (stdout, and stderr if any) to `runs/transcripts/ticket-<n>-<stage>-<time>.txt`, where `<time>` is the run's start time in a form that is safe in a Windows file name. Every secret the runner knows (the GitHub token) is replaced with `***` before writing. A `transcript` log line for the ticket names the file. If the write fails, the runner logs it and carries on; the run's outcome is applied as usual. `runs/` is already in `.gitignore`. With `--dry-run` nothing is written, because no agent runs.

**A crash with no output reads cleanly.** When an agent exits non-zero with nothing on stdout or stderr, the failed run's reason is `exit 1`, not `exit 1: ` with a trailing colon and spaces. Reports render the reason as it was recorded.

## Constraints

- TypeScript run by Node 24 with no build step. No new runtime dependencies.
- Unit tests fake git, the board, the agent and `fetch`. They never start Claude Code, push, or call the network.
- `src/runner/cycle.ts` is already 382 lines. Do not grow it by more than a few lines; put new logic in its own small module.
- No change to the stage table, the evidence check, the merge rules or board statuses.

## Out of scope

- Fixing a git login. The runner only reports it.
- Deleting old transcripts.
- Saving Claude Code's full session log. The saved output is what `claude -p --output-format json` prints.
- Rewriting reasons already recorded on old tickets.

## How we will know it works

- Unit tests with fakes cover: the push check passing, failing and timing out; the start refusing to run when it fails; the agent environment having both git variables; a transcript written with the token redacted and named in the log; a failed transcript write that still applies the outcome; and the `exit 1` reason with no output.
- `npm run runner -- --dry-run` still changes nothing and says both start checks were skipped.
- This spec is built by a runner without these fixes, so its own run proves only that they merge cleanly. After the last merge, the runner is restarted once: it must pass the push check and log the start line. The next spec's runs must each leave a file under `runs/transcripts/`.
