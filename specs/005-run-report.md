# Spec 005: Run report

## Goal

Milestone F5. After a spec is run, one command writes a readable page about the run. It replaces the hand-written spec sections in RESULTS.md and is what a reader looks at to see how Foreman did.

## What it must do

**Command.** `npm run report -- <spec number> <ticket numbers>`, for example `npm run report -- 003 37 38`. It reads the tickets and their pull requests from GitHub with `FOREMAN_GITHUB_TOKEN`, writes `reports/<spec number>.md`, and prints the path. It changes nothing on GitHub.

**What the page shows.** Every value comes from the board's comments, the pull requests, and the issue timestamps. Nothing is typed in by hand.
- A summary: tickets planned and done, total time from the first ticket created to the last ticket Done, code merged (additions and deletions), and how many tickets reached Done without a human.
- One row per ticket: title, final status, review rounds, failed runs, times sent to Needs human, pull request and merge commit, and time from Ready to Done.
- A timeline per ticket: every move, claim, release, round, failed run and recorded pass, with its time and reason, oldest first.
- What needed the human: every move out of Needs human or Paused that the runner did not make, and every move to Needs human with its reason. A move is the runner's if it happened during one of the runner's claims, or if it is one of the runner's own promote, resume or merge moves.

**Rules.**
- If a ticket has no machine-readable comments, the report says so for that ticket. It does not guess.
- The token never appears in the page or the output.
- Times are shown in UTC.

## Constraints

- TypeScript run by Node 24 with no build step. No new runtime dependencies.
- It reuses the comment parsing in `src/board/comments.ts` and the GitHub clients in `src/board/github.ts` and `src/github/pulls.ts`.
- Unit tests fake `fetch` and never call the network.

## Out of scope

- Screenshots. Foreman has no browser tests yet; add them with the first target app that has them.
- An HTML page, charts, or hosting.
- Reports across several specs.
- Changing what the runner writes to the board.

## How we will know it works

- Unit tests with fake board data cover: the summary numbers, a ticket with two failed runs and a Needs human, a human move out of Needs human, and a ticket with no machine-readable comments.
- `npm run report -- 003 37 38`, run on the real repo, writes `reports/003.md`. Its numbers match the spec 003 section of RESULTS.md: 2 tickets done, +153/-7 lines, PRs #42 and #43.
