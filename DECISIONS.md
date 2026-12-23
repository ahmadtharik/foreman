# Decisions

Plain-language record of the main choices and why.

## 2026-11-17: TypeScript run directly by Node 24, no build step

Node 24 runs `.ts` files natively by stripping types. So there is no compile step and only two dev dependencies (`typescript` for the type check, `@types/node`). The cost: no TypeScript-only syntax such as enums or constructor parameter properties. `erasableSyntaxOnly` in tsconfig enforces that.

## 2026-11-17: Tests use Node's built-in test runner

`node --test` needs no extra library. Enough for parsers and the runner's state logic.

## 2026-11-17: Agents run with `claude -p`, prompt sent on stdin

Sending the ticket body on stdin avoids shell quoting problems on Windows and command-line length limits.

Never use `--bare`. In Claude Code 2.1.311 it forces API-key auth, which would break the cost rule.

## 2026-11-17: The agent environment is scrubbed, not trusted

`src/agent/env.ts` removes `ANTHROPIC_API_KEY` and anything that looks like a token or secret before starting an agent. A scoped repo token can be kept only by naming it on purpose. Unit tested.

## 2026-11-17: Result blocks are parsed strictly

A missing or malformed `FOREMAN-RESULT`, a result that does not belong to the stage (a builder saying `pass`), or a fail without a reason is rejected. The runner never guesses a result. The block format was added to the builder and reviewer skills themselves, because the agents cannot see the draft document.

## 2026-11-17: Stages are a table, not code

`src/config.ts` maps each stage's results to a transition (move to a status, or retry). A new stage is a new table entry. Two rules sit in the runner on top of the table: a pass without evidence is rejected, and a fail at the round cap goes to Needs human.

A returned ticket sits in "In progress" with no claim. That is how the builder trigger tells "waiting for a fix" apart from "being built".

## 2026-11-17: Branch, pull request, CI, squash merge

Every change goes through a pull request, so the repo's history shows the same discipline Foreman asks of its agents. CI is one GitHub Actions job on Ubuntu: `npm ci`, type check, unit tests. It takes about a minute and uses only free Actions minutes.

Left out on purpose:
- No Windows runner yet. The tests do not spawn processes, so Ubuntu catches the same failures. Add Windows when runner code that spawns `claude` gets tests.
- No Claude in CI. It would need a login or an API key, and the cost rule rules out the API key. Agent runs are tested locally.
- No lint step yet. The type check in strict mode covers most of it. Add ESLint if style drift shows up.

## 2026-11-17: `total_cost_usd` is reported on the plan too

The smoke check showed Claude Code reports a dollar figure even when signed in with the plan. It is an estimate, not a charge. Useful later as a rough "effort" number in run reports.

## 2026-11-17: Status lives on labels, not a Projects board

Fine-grained tokens cannot reach Projects boards on a personal account. So status is one `status: ...` label per issue, and claims use a `foreman: claimed` label plus a comment. A board view can be added later with a separate token that only has the `project` scope.

## 2026-11-17: Skills live in `.claude/skills/`

That is where Claude Code finds project skills. Foreman is its own first target, so the skills sit there directly. For another target repo they get copied in.

## 2026-11-17: The planner creates issues through a script

`npm run create-tickets` reads an approved plan file, checks every ticket against the template first, and creates nothing if one fails. Tickets refer to earlier tickets as `#T1` until real issue numbers exist. Plans are committed under `plans/` so edits made at approval can be counted later.

## 2026-11-21: Quality loop before every pull request

Changes made with Claude go through a review loop before the PR: a fresh subagent runs the `quality-review` skill, blockers get fixed, and it repeats until clean, at most 3 rounds. The author does not grade its own work, the same rule Foreman applies to its builder and reviewer.

The skill borrows ideas, in its own words, from Cursor's thermo-nuclear code quality review (structural blockers, "code judo"), Ponytail (should this code exist at all) and pstack (fix root causes, remove filler). Only blockers send code back, so the loop cannot churn on taste.

Foreman's stage agents do not use it yet, so spec results stay comparable. Adding it as a stage is a candidate for after spec 001.

Stop rules in CLAUDE.md keep it from eating plan usage: a round cap, early stops when blockers stop dropping or come back, and a hard stop at a usage warning. Follow-up rounds only check the previous blockers and the new fixes, so the reviewer cannot keep finding fresh issues.

## 2026-12-13: The board trusts only its own comments

The repo is public, so anyone can comment on a ticket. Board state (claims, rounds, failed runs, a recorded pass) and the reviewer's evidence are read only from comments written by the token's own GitHub login, looked up once with `GET /user`. Before this, a hidden `<!-- foreman ... -->` marker from any account could record a pass and get a ticket merged with no review (finding R1 of the December codebase review).

The token belongs to Ahmad's account, so his own hand-written comments still count. It must be a user token (a fine-grained personal access token): a GitHub App installation token cannot call `GET /user`, and the runner would stop at its first board read. The builder skill still reads review reports from the issue with its own API call; that is finding R17, left for spec 007.

## 2026-12-23: Whatever an agent leaves running is stopped

An agent may start a server and forget it, which blocks the next agent's port and keeps the worktree from being deleted. Telling agents in the skills to clean up would work only when they remember.

Searching for leftovers by parent process fails when the program that started them has already exited, which is what happened. On Windows the runner uses a job instead: every program an agent starts belongs to it, and stopping the job stops them all. Node cannot create a job, so a small PowerShell script does it. If the script cannot start, the run fails with an error and does not go ahead unguarded. Elsewhere the runner uses a process group, which misses a program that starts its own session.
