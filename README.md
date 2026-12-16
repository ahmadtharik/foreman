# Foreman

Foreman lets one developer direct a team of AI agents through plan, build and review, using a GitHub issue board as the shared workspace.

## Status

v1 is done: milestones F0 to F5. The write-up is in [WRITEUP.md](WRITEUP.md).

- Specs 001 and 002 were run by hand, one fresh session per stage.
- Specs 003 to 006 were run by the runner (`npm run runner`). A human approved each plan. After that the runner promoted, built, reviewed and merged the tickets itself.
- Spec 005 ran from Ready to Done with no human move on the board. Spec 006 needed no human step at all: 4 tickets in 27 minutes.
- Pause and resume: the runner resumed a paused ticket live (#68). The pause itself was set by hand. A pause from Claude's real limit message is covered by unit tests only.

Every number below comes from the board, the pull requests or a run report. Details in [RESULTS.md](RESULTS.md), what went wrong in [FAILURES.md](FAILURES.md), and why things are the way they are in [DECISIONS.md](DECISIONS.md).

## How it works

1. **Planner** (skill `foreman-plan`, interactive): turns a specification into dependency-ordered tickets, each with a definition of done and test cases. A human approves the plan before any ticket is created.
2. **Builder** (skill `foreman-build`): builds one ticket in its own git worktree, opens a pull request, and ends with a result block.
3. **Reviewer** (skill `foreman-review`): tests the ticket against its own test cases in QA and posts a pass or fail report with evidence.
4. **Runner** (`npm run runner`): watches the board, starts agents, reads their result blocks and moves tickets. Only the runner changes ticket status.

The board is the ticket issues on GitHub. Status is one `status: ...` label per issue (Backlog, Ready, In progress, QA, Done, Needs human, Paused). Every move and claim is a comment, so the board's history is the run log.

The runner's rules on top of the agents:
- A pass is accepted only with a report that has one row of evidence per test case.
- It merges only at the commit the reviewer tested, and only after CI is green.
- A failed run is retried up to the round cap, then the ticket goes to Needs human.
- A plan usage limit pauses the ticket instead of counting a failed run. No agent starts and nothing resumes until the reset time in Claude's message, or else a backoff of 30 minutes that doubles per limit in a row, up to 5 hours. Merges and promotions go on meanwhile.
- A claim older than the timeout is released, so a stopped runner does not hold a ticket.
- It starts only if Claude Code is signed in and git can push without a prompt.
- It reads board state and evidence only from comments by its own GitHub login, so an outside comment cannot change a ticket.
- Only one runner runs at a time (`foreman.lock`).

## Results

| Spec | Run by | Tickets done | Review fails | Failed runs | Human steps after plan approval | Code merged |
|---|---|---|---|---|---|---|
| 001 GitHub board adapter | hand | 5 of 5 | 0 | 0 | every status move (15) and 5 merges, by design | +971 / -58 |
| 002 Runner | hand | 6 of 6 | 0 | 0 | every status move (18) and 6 merges, by design | +2103 / -38 |
| 003 Runner start-up messages | runner | 2 of 2 | 0 | 2 | 4 on #37 (login, skill fix, branch merge, config); #38 none | +153 / -7 |
| 004 Runner gaps | runner | 4 of 4 | 0 | 3 | 6 (git sign-in and a hand push, restart after the 5-hour limit, git account setting, two runner fixes, branch merge) | +456 / -23 |
| 005 Run report | runner | 3 of 3 | 0 | 2 | 0 on the board; #63 fixed the cause of the 2 failed runs | +832 / -9 |
| 006 Push check and saved agent output | runner | 4 of 4 | 0 | 0 | 0 | +278 / -11 |

Planted-bug audit: 1 of 1 caught. The reviewer of #3 found a removed token mask that the builder's weakened tests passed.

Run reports written by `npm run report` are in [`reports/`](reports/).

## Run

Requires Node 24+, git, and Claude Code signed in with a Claude plan. Do not set `ANTHROPIC_API_KEY`.

```
npm install
npm run check          # type check + unit tests
npm run check:claude   # confirms a non-interactive run works on the plan
```

Set up a target repo:
1. Copy the `foreman-*` skills from `.claude/skills/` into the target repo.
2. Create the status labels: `npm run setup:labels -- owner/name`.
3. Copy `foreman.config.example.json` to `foreman.config.json` and set `targetRepo`, `targetPath` and the tool lists.
4. Set `FOREMAN_GITHUB_TOKEN` to a fine-grained token for the target repo. This is the runner's token. It moves tickets and merges, and no agent ever sees it.
5. Set `FOREMAN_AGENT_TOKEN` to a second fine-grained token for the target repo (issues, pull requests and contents: read and write). Agents get it under the name `FOREMAN_GITHUB_TOKEN`. If it is not set, agents get no GitHub token and the runner logs `no agent token` at start.
6. Protect `main` in the target repo (branch protection or a ruleset) so that only the runner's token can merge, for example with a bypass for the runner's account only. Foreman does not change this setting for you.
7. Make sure git can push without a prompt.

Agents get only allow-listed environment variables (`PATH`, `HOME`, temp folders, the Windows system variables, `LANG`, `TERM`, and `CLAUDE_CODE_*` and `GIT_*` ones whose name does not look like a secret). Anything else needs the `keepEnv` option of `ClaudeCodeAgent`. Text the runner writes to the board has both tokens replaced by `***` in plain, URL-encoded and base64 form.

The tool allow-list in `foreman.config.json` guards against mistakes, not against a hostile agent: `node`, `npm` and `git` can run any code and reach any host. Against a hostile agent (for example, a prompt injection in a dependency), what holds is the agent's own limited token and a `main` that only the runner's token can merge.

Run a spec:
1. Write the spec under `specs/`.
2. Plan it in Claude Code with the `foreman-plan` skill, approve the plan, and create the tickets: `npm run create-tickets -- owner/name plans/<spec>.json`.
3. Start the runner:
   ```
   npm run runner -- --dry-run   # one cycle: prints what it would do, changes nothing
   npm run runner                # runs a cycle every pollIntervalSec until stopped
   ```
4. Watch the board. Tickets in Needs human say why in their last comment.
5. Write the run report: `npm run report -- <spec> <ticket numbers>`, for example `npm run report -- 005 59 60 61`.

The runner logs each action to the console and to `logs/runner-<date>.log`, and saves each agent run's output to `runs/transcripts/`.

## Layout

| Path | What |
|---|---|
| `.claude/skills/` | The three stage skills (`foreman-*`), plus `quality-review` for work on this repo. |
| `specs/`, `plans/` | Specifications and the approved plans made from them. |
| `reports/` | Run reports. |
| `src/runner/` | The runner cycle, lock, worktrees, evidence check and log. |
| `src/board/` | Board adapter (GitHub issues and labels) and the comment formats. |
| `src/agent/` | Agent adapter and the Claude Code implementation. |
| `src/github/` | Pull requests and CI. |
| `src/report/` | Run report analysis and rendering. |
| `src/config.ts` | Settings and the stage table (stages are data). |
| `src/ticket.ts`, `src/result.ts` | The ticket template and the `FOREMAN-RESULT` block. |

## Development workflow

- Work on a short branch, never directly on `main`.
- Run `npm run check` before pushing.
- Run the quality loop: a fresh reviewer runs the `quality-review` skill, blockers get fixed, repeat until clean (max 3 rounds). See `CLAUDE.md`.
- Open a pull request. CI (`.github/workflows/ci.yml`) runs the type check and unit tests.
- Squash-merge when CI is green. `main` is protected and requires the `check` job.
- CI never runs Claude. Agent runs stay on the local machine, on the Claude plan.
