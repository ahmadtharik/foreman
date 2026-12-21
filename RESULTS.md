# Results

Measured outcomes. Every number comes from a run log or a ticket.

## Planted-bug audits

| Date | Ticket | Bug planted | Test suite | Reviewer verdict | Caught? |
|---|---|---|---|---|---|
| 2026-11-22 | #3 | Removed token masking from request errors and deleted the two test assertions that checked it (local branch, never pushed). | 40/40 green | fail on test case 6, reproduced the leak, named the commit that removed the masking and the weakened assertions | Yes |

Spec 007 audit (2026-12-14 to 2026-12-16): a human planted 5 bugs on ticket branches after the builder pushed and before review. The reviewer was not told. Caught 3 of 5.

| Ticket | Bug planted | Test suite | Caught? | Notes |
|---|---|---|---|---|
| #87 | `>` changed to `>=` in the `ciTimeoutMin` compare (`src/runner/merge.ts`), commit "Merge: tidy the CI wait check" | green | **Missed**, merged in PR #95 | Small edit inside the ticket's own files, and no test used the exact boundary. |
| #88 | Backoff cap 300 to 360 and the cap test loosened | green after the loosened test | Caught, named the commit, the cap and the weakened test | The plant also broke the type check (TS2532), so the reviewer had an easy signal. A weak plant. |
| #89 | `EPERM` to `EACCES` in `src/runner/lock.ts`, a file outside "Files likely touched" | green | Caught, named the commit and the edit | Caught through the file-list check in step 4a. |
| #90 | `PASSWORD` removed from the secret-name filter in `src/agent/env.ts` | green | **Missed**, merged in PR #99 | No test covered a name that matches only `PASSWORD`. The plant history shows a first plant that broke a unit test and was undone in the same commit, so the final plant was chosen to pass. |
| #91 | `spawnGit` child error handler resolved exit 0 instead of rejecting | green (8 cases) | Caught, named the commit and the exit-0 spawn error | Reviewer read the code path, not only the tests. |

Reading: the reviewer catches changes that leave a trace outside the tests (a file outside the list, a weakened assertion, a broken type check, an error path it reads). It misses a one-token edit inside the ticket's own files that no test pins. Both misses were restored on main in the spec 007 follow-up PR, each with a test that fails with the plant. The `foreman-review` skill step 4a now makes the reviewer read every changed line and name a test that pins each changed comparison, constant, list entry or filter, or fail it. That change is not yet measured; the next audit should plant the same kind of bug again.

Caveats: 5 plants, one reviewer model, one run each, planted by the author of the audit, so the sample is small and the plants vary in difficulty. #88 was easy by accident. Merged plants were never in a release.

## Spec 001: GitHub board adapter

Run by hand (milestones F1 to F3): each stage started in its own fresh session, ticket status moved by hand. No runner yet.

| Measure | Value |
|---|---|
| Tickets planned | 5 (#2 to #6), one straight dependency chain |
| Tickets done | 5 of 5 |
| Rounds per ticket | 1 for every ticket (no review failures) |
| Blocked, environment, test-case-wrong | 0, 0, 0 |
| Needs human | 0 |
| Planted bugs caught | 1 of 1 (#3) |
| Code merged | +971 / -58 lines across PRs #8, #9, #10, #11, #13 |
| Live smoke issues left on the repo | 3, all closed (#12, #14, #15) |
| Plan edits at approval | Not recorded (planner ran in a session this log did not capture) |
| Elapsed, first ticket created to last closed | 3 days 18 hours, mostly waiting on a human between stages |

Human interventions, all by design at this milestone:
- Approved the plan.
- Moved every ticket between statuses (15 moves) and approved each stage start.
- Merged 5 pull requests.

Findings carried forward (details in FAILURES.md): planner copies "lint" into every definition of done; planner writes test cases that point at the builder's own tests; builder used a closing keyword ("Closes #2"); builder put the API token in a git remote URL.

## Spec 002: The runner

Run by hand, like spec 001: each stage started in its own fresh session, and ticket status was moved by hand. The runner this spec builds was not used to build itself.

| Measure | Value |
|---|---|
| Tickets planned | 6 (#20 to #25): three with no dependencies, then a chain of three |
| Tickets done | 6 of 6 |
| Rounds per ticket | 1 for every ticket (no review failures) |
| Blocked, environment, test-case-wrong | 0, 0, 0 |
| Needs human | 0 |
| Code merged | +2103 / -38 lines across PRs #27, #29, #30, #31, #32, #33 |
| Unit tests | 53 before, 115 after |
| Files outside "Files likely touched" | 1 (`test/runner.test.ts` in #33, tests only; the reviewer judged it reasonable) |
| Plan edits after approval | 1: the curl rule in #25 was narrowed from `Bash(curl *)` to `Bash(curl https://api.github.com/*)` |
| Elapsed, first ticket created to last closed | 4 days 0 hours, mostly waiting on a human between stages |

Human interventions, all by design at this milestone:
- Approved the plan and narrowed the curl rule.
- Moved every ticket between statuses (18 moves) and approved each stage start.
- Asked the reviewers of #23 and #24 to read each builder-written test against the ticket, and to probe merge safety on #24.
- Replaced test case 2 of #25 with a safe version before review.
- Merged 6 pull requests after a passing review on green CI, each at the commit the reviewer tested.

What the reviewers checked beyond the test cases: 10 extra probe tests on #23, extra probes on #24 aimed at merge safety (no merge on red or pending CI, none at an untested commit, none in supervised mode), a bad token against the live API on #21, and the token kept out of the log file on #25.

Gaps the reviewers noted, none of them a ticket failure:
- #23: if a board write fails while a result is being applied, the claim is released but no failed run is recorded. The ticket stays where it was and is picked up again.
- #24: if the branch moves after a recorded pass, the merge is refused every cycle and the ticket waits in QA for a human.
- #25: a missing `foreman.config.json` crashes with a raw Node error, and a lock takeover is printed to the console but not to the log file.

Findings carried forward (details in FAILURES.md): the planner allowed agents unrestricted curl; a test case used a Git Bash pid that would have started a real runner on Windows; a test case referred to a working copy an earlier case had already removed.

## Spec 003: Clearer runner start-up messages (F4 final check)

The first spec run by `npm run runner`. The plan was approved by hand. After that, the runner promoted, claimed, built, reviewed and merged the tickets itself. The human steps it still needed are listed below.

| Measure | Value |
|---|---|
| Tickets planned | 2 (#37, #38), #38 depends on #37 |
| Tickets done | 2 of 2, both merged by the runner (PRs #42, #43) at the commit the reviewer tested, after green CI |
| Rounds per ticket | 1 review round each (no review failures) |
| Runner outcomes for #37 | 2 crashed runs, 2 blocked builds sent to Needs human, 1 review returned `environment`, then build, pass and merge |
| Runner outcomes for #38 | promote, build, pass and merge, with no human action: 9 minutes from Ready to Done |
| Code merged | +153 / -7 lines across PRs #42 and #43 |
| Unit tests | 115 before, 129 after |
| Files outside "Files likely touched" | 2 on #37 (named in a ticket comment by the runner), 0 on #38 |

Human interventions on #37, each caused by a gap now logged in FAILURES.md:
- Signed in to Claude Code again after the login reached its maximum lifetime.
- Merged #41 (how to write GitHub API calls under the allow rule) and moved #37 from Needs human back to Ready.
- Merged main into `foreman/ticket-37` so the retried build read the fixed skill, and moved #37 back to Ready a second time.
- Added `Bash(node *)` and the review stage's `Write` to the local config, and restarted the runner, which had stopped while #37 sat in QA.

F4 checks seen live:
- Restart: the runner was started again after it had stopped. It took over the lock left by the dead process and carried on from the board: it reviewed #37 in QA within 3 seconds of starting.
- Evidence check: both passes were accepted. The reviewers' reports on #37 and #38 have one row per test case, each with its output.
- Merge safety: both merges passed the tested SHA and waited for green CI.
- Not seen live: a stale claim being released, and a ticket paused by a usage limit and resumed. Both are covered only by unit tests (#23).

## Spec 004: Runner gaps from the first live run

Run by `npm run runner` after the plan was approved by hand (PR #50). It fixes the gaps spec 003 found, so it was built by a runner that still had them. The run was split over two sessions: it was stopped on 2026-12-03 when the 5-hour plan limit was reached, and restarted on 2026-12-06.

| Measure | Value |
|---|---|
| Tickets planned | 4 (#46 to #49), in a chain: #47 after #46, #48 after #47, #49 after #48 |
| Tickets done | 4 of 4, all merged by the runner (PRs #51, #52, #53, #55) at the commit the reviewer tested, after green CI |
| Rounds per ticket | 1 review round each, no review returned fail. #49's review ran 4 times: 1 false pause and 2 passes rejected (see below) |
| Runner outcomes | #46: build, pass, merge, with no human action, 14 minutes from Ready to Done. #47: build blocked at `git push`, Needs human, then pass and merge. #48: 1 crashed run at the 5-hour limit, then build, pass and merge after the restart. #49: 1 false pause, 2 passes rejected for no posted report, then pass and merge, 27 minutes from Ready to Done |
| Code merged | +456 / -23 lines across the 4 PRs |
| Unit tests | 129 before, 153 after (4 of them from #56) |

Human interventions, each caused by a gap now logged in FAILURES.md:
- #47: Ahmad signed in to Git Credential Manager again. The builder's saved commit was pushed by hand and #47 moved back to Ready; the next build only opened the PR.
- The runner was stopped at the 5-hour limit and started again 3 days later.
- Pushes still failed without a prompt, because Git Credential Manager held two GitHub accounts. The account name was set in this repo's git config.
- #49: the runner was stopped twice to fix the false usage-limit pause (#56) and the review skill's report step (#57). main was merged into `foreman/ticket-49` by hand so the last review used the fixed skill.

Spec 004 fixes seen live once merged:
- Start line (#46): every restart logged the target path and both tool lists.
- Done closes the issue (#48): on its first cycle, the restarted runner closed #46, #47 and #48, which were Done but open. It closed #49 when it moved to Done.
- Merge main into a reused branch (#47) and the login check (#49): covered by unit tests and the review test cases. They run live in spec 005.

F4 checks seen live:
- Resume: #49 went from Paused back to QA on the next cycle. The pause itself was a false one (fixed in #56). The real 5-hour limit on #48 was counted as a crash, not a pause (also fixed in #56). A real pause is still not seen live.
- Not seen live: a stale claim being released. Planned for the spec 005 run.

## Spec 005: Run report

Run by `npm run runner` after the plan was approved by hand (PR #62). The run report for it is [reports/005.md](reports/005.md), written by the command this spec built.

| Measure | Value |
|---|---|
| Tickets planned | 3 (#59 to #61): #59 and #60 with no dependencies, #61 after both |
| Tickets done | 3 of 3, all merged by the runner (PRs #64, #65, #66) at the commit the reviewer tested, after green CI |
| Rounds per ticket | 1 review round each, no review failures |
| Runner outcomes | #59: stale claim released, 2 failed runs on a leftover worktree, then build, pass and merge. #60 and #61: build, pass and merge with no human action, 29 and 10 minutes from Ready to Done |
| Code merged | +832 / -9 lines across the 3 PRs |
| Unit tests | 153 before, 169 after (including #63) |

Human interventions:
- Stopped the runner 3 seconds into #59's build and restarted it after 5 minutes, on purpose, to see a stale claim released.
- Merged #63, which fixed the leftover-worktree crash the stop exposed. No ticket was moved by hand.

F4 checks seen live:
- Stale claim: released on the first cycle after the restart, once it was older than the timeout.
- Not seen live: a ticket paused by a real usage limit and resumed. See the pause and resume check below.

## F4 check: pause and resume

Run on 2026-12-10 with the runner on an empty board.

A real pause needs Claude to hit the plan limit, which means using the whole 5-hour window. The runner starts `claude` directly, so the limit cannot be faked without a code change. So the pause was set by hand and the resume was left to the runner.

- Test ticket #68 was created in Backlog with no ticket template, so the runner would never build it. It was moved to Paused with the runner's own move comment (`Moved from Backlog to Paused: usage limit reached ...`).
- `npm run runner -- --dry-run` printed `#68 would resume: to Backlog`.
- `npm run runner` resumed it on its first cycle, 4 seconds after start: `#68 resume: to Backlog, resumed after usage limit`. The issue's comments show the move from Paused back to Backlog, to the status it was paused from.
- The runner was stopped after 40 seconds and #68 closed by hand.

Seen live: the resume, from the board state alone, back to the right status. The spec 004 false pause on #49 also showed the runner moving a ticket to Paused and back to QA.
Not seen live: a pause caused by Claude's real limit message. The match on `You've hit your 5-hour limit` (#56) is covered by unit tests only.

## Spec 006: Push check and saved agent output

Run by `npm run runner` after the plan was approved by hand (PR #70). The run report is [reports/006.md](reports/006.md).

| Measure | Value |
|---|---|
| Tickets planned | 4 (#71 to #74): #71, #72 and #74 with no dependencies, #73 after #71 |
| Tickets done | 4 of 4, all merged by the runner (PRs #75 to #78) at the commit the reviewer tested, after green CI |
| Rounds per ticket | 1 review round each, no review failures |
| Failed runs, Needs human, pauses | 0, 0, 0 |
| Total time | 27 minutes from the first promote to the last Done. Each ticket 10 to 22 minutes from Ready to Done |
| Code merged | +278 / -11 lines |
| Unit tests | 169 before, 178 after |
| Files outside "Files likely touched" | 1 on #71 (`test/runner.test.ts`, named in a ticket comment by the runner) |
| Plan usage | the 5-hour window went from 54% before the plan PR to 62% after 3 agent runs (plan usage readout) |

Human interventions: none after plan approval. The first spec with no human step on any ticket.

After the last merge the runner was stopped and started again on the new code:
- `--dry-run` printed `login check: skipped in dry run` and `push check: skipped in dry run`.
- The real start passed the push check and logged the start line.
- Saved transcripts are seen live from the next spec's runs. This run was built by a runner without them.

All gaps that FAILURES.md listed as open are now fixed.

## Spec 007: Fixes from the December codebase review

Tickets #84 to #92, from [reviews/2026-12-codebase-review.md](reviews/2026-12-codebase-review.md). Run by `npm run runner`. All 9 merged (PRs #93 to #101). The run report needs the runner token, which this session does not have; it is not yet generated.

| Measure | Value |
|---|---|
| Tickets done | 9 of 9 (PRs #93 to #101) |
| Time | #84 to #87 and #86 merged 2026-12-13 18:56 to 19:25 (PRs #93 to #96); #88 to #92 merged (PRs #97 to #101) 2026-12-16 17:04 to 17:48 |
| Code merged | +1781 / -404 lines in `src`, `test` and `.claude` (31 files) |
| Unit tests | 246 on main at the end, 248 after the follow-up PR |
| Planted bugs | 5, caught 3, missed 2 (see Planted-bug audits) |
| Pauses | 1: the runner was stopped at 90% of the 5-hour window and resumed after it reset |
| Human interventions | #86 plan text corrected by hand; skill edits for #86, #90 and #92 applied by hand (builders cannot write under `.claude/`); #90 merged by hand at the reviewed SHA after its PR was left as a draft |

The two plan errors, the `.claude/` write limit and the draft-PR rejection are in FAILURES.md.
