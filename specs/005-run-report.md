# Spec 005: Run report

## Goal

Milestone F5. After a spec is run, one command writes a readable page about the run. It replaces the hand-written spec sections in RESULTS.md and is what a reader looks at to see how Foreman did. This spec is also the live proof of spec 004: it runs under the fixed runner.

## What it must do

**Command.** `npm run report -- <spec number> <ticket numbers>`, for example `npm run report -- 003 37 38`. It reads the tickets and their pull requests from GitHub with `FOREMAN_GITHUB_TOKEN`, writes `reports/<spec number>.md`, and prints the path. It changes nothing on GitHub.

**What the page shows.** Every value comes from the board's comments and their timestamps, the issues, and the pull requests. Nothing is typed in by hand.
- A summary:
  - tickets planned and done;
  - total time from the first ticket created to the last ticket Done;
  - code merged (additions and deletions);
  - how many tickets reached Done without a human.
- One row per ticket:
  - title and final status;
  - review rounds, failed runs, and times sent to Needs human;
  - the pull request and its merge commit;
  - time from Ready to Done.
- A timeline per ticket: every move, claim, release, round, failed run and recorded pass, with the comment's time and the reason, oldest first.
- What needed the human: every move to Needs human with its reason, and every move the runner did not make. A move is the runner's if one of these holds:
  - it is one of the runner's own promote, resume or merge moves;
  - it falls inside one of the runner's claims, between the claim and its release.

  A claim with no release ends at the next claim on that ticket, or at the last comment if there is none.

**Rules.**
- If a ticket has no machine-readable comments, the report says so for that ticket. It does not guess.
- The token never appears in the page or the output.
- Times are shown in UTC.

## Constraints

- TypeScript run by Node 24 with no build step. No new runtime dependencies.
- It reuses the comment parsing in `src/board/comments.ts` and the GitHub clients in `src/board/github.ts` and `src/github/pulls.ts`.
- The report needs a few read-only additions to those clients. Existing methods keep their current behaviour, and the runner's output does not change. The additions are:
  - a reader for comments with their `created_at`, beside the existing `comments()`;
  - the issue's `created_at`;
  - the merge commit SHA and merge time on a pull request;
  - additions and deletions as separate numbers, beside the existing `changedLines`.
- Unit tests fake `fetch` and never call the network.

## Out of scope

- Screenshots. Foreman has no browser tests yet; add them with the first target app that has them.
- An HTML page, charts, or hosting.
- Reports across several specs.
- Changing what the runner writes to the board.

## How we will know it works

- Unit tests with fake board data cover:
  - the summary numbers;
  - a ticket with two failed runs and a Needs human;
  - a human move out of Needs human;
  - a claim with no release;
  - a ticket with no machine-readable comments.
- `npm run report -- 003 37 38`, run on the real repo, writes `reports/003.md` with: 2 tickets done, +153/-7 lines, PRs #42 and #43, and 1 of 2 tickets done without a human (#38 only). These match the spec 003 section of RESULTS.md.
- Final check, done by a human, covering spec 004 and the F4 checks spec 003 did not show live:
  - The runner takes this spec from Ready to Done with no human action after plan approval.
  - During that run, with `claimTimeoutMin` set to 5, stop the runner while an agent is running. Start it again after 5 minutes. The stale claim is released and the ticket is picked up again.
  - A usage-limit pause is shown live only if a limit is reached. Otherwise it stays covered by unit tests, and the report says so.
