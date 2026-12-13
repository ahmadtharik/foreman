# Foreman v1: write-up

What Foreman set out to do, what the runs showed, and what is still open. The numbers come from [RESULTS.md](RESULTS.md), [FAILURES.md](FAILURES.md) and the run reports in [`reports/`](reports/).

## The goal

One developer writes a spec and approves a plan. Agents build and review the tickets, and the work merges with no further human step. The board (GitHub issues and labels) is the only shared state, and a runner, not an agent, moves tickets and merges.

## What was built

| Milestone | What | Proven by |
|---|---|---|
| F0 | Agent adapter: `claude -p` on the Claude plan, strict result blocks | unit tests, `npm run check:claude` |
| F1 to F3 | Board adapter and the three stage skills (plan, build, review) | specs 001 and 002, run by hand |
| F4 | The runner: claims, retries, evidence check, merge at the tested commit on green CI, pause and resume, stale claims | specs 003 to 006, run by the runner |
| F5 | Run reports (`npm run report`) and this write-up | reports for specs 003, 005 and 006 |

Foreman was built with itself: specs 001 and 002 by hand with the stage skills, specs 003 to 006 by its own runner.

## The numbers

| Measure | Value |
|---|---|
| Specs | 6 |
| Tickets done | 24 of 24 |
| Review rounds | 1 per ticket. No review returned fail. #49's review ran 4 times: 1 false pause and 2 passes rejected for no posted report |
| Failed runs (a crash or a rejected pass, counted toward the retry cap) | 7, all in specs 003 to 005, all caused by the runner, its environment or agent behaviour |
| Code merged | +4793 / -146 lines |
| Planted-bug audit | 1 of 1 caught |

Human steps after plan approval, per runner spec:

| Spec | Human steps |
|---|---|
| 003 | 4 |
| 004 | 6 |
| 005 | 0 on the board (1 runner fix merged) |
| 006 | 0: 4 tickets in 27 minutes |

## What the runs showed

**Most failures were around the code, not in it.** FAILURES.md has 17 rows:
- 9 were the runner or its environment: an expired Claude login, git asking for a password, an allow rule that refused the agent's API calls, a reused branch with old skills, config read only at start, issues left open at Done, the real limit message not matched, a false pause, and a leftover worktree after a stop.
- 5 were the planner: a lint step the repo does not have, test cases that only re-ran the builder's own tests, unrestricted curl, chained test cases sharing state, and a Windows pid trap.
- 3 were agent behaviour: a closing keyword in a PR, a token in a git remote URL, and a review report kept in the final message instead of posted.

Each was fixed in a skill or in the runner, and the next spec ran on the fix.

**Live runs found what unit tests did not.** The real limit message, the git sign-in prompt and the leftover worktree each showed up only in a live run. The git and worktree fixes then ran live: the worktree fix on the restart that found it, and the push check in spec 006. The limit-message fix has not been seen live (see below).

**Human steps went to zero.** Spec 003 needed 4 steps and spec 004 needed 6, all caused by gaps now fixed. Spec 006 needed none.

**The runner's rules held.** Every merge was at the commit the reviewer tested, after green CI. Every accepted pass had one row of evidence per test case. Two passes without a posted report were rejected, as designed, even though the work was right.

## What is still open

- **A real usage-limit pause.** The resume was seen live (#68), but the pause was set by hand. The match on Claude's real limit message is covered by unit tests only, because seeing it live means using a whole 5-hour window on purpose.
- **Reviewer strictness.** No review returned fail in 24 tickets. One planted bug was caught, which is a small sample. More planted bugs would show how often a reviewer misses one.
- **One repo, one machine.** Every spec targeted Foreman itself, on Windows, with one runner at a time.

## Next

v1 stops here, at F5. The next project is WhatIf, which Foreman is meant to help build. That would be its first run on a repo other than Foreman.
