// Writes a run report for one spec from the board and its pull requests. Read-only on GitHub.
// Usage: npm run report -- <spec number> <ticket numbers>   e.g. npm run report -- 003 37 38
import { mkdirSync, writeFileSync } from "node:fs";
import { GitHubBoard } from "../board/github.ts";
import { loadSettings, type Settings } from "../config.ts";
import { GitHubPulls } from "../github/pulls.ts";
import { analyzeRun, type PullInput, type TicketInput } from "../report/analyze.ts";
import { renderReport } from "../report/render.ts";

const args = process.argv.slice(2);
if (args.length < 2 || !args.every((a) => /^\d+$/.test(a))) {
  console.error("usage: npm run report -- <spec number> <ticket numbers>");
  process.exit(1);
}
const [spec, ...ticketArgs] = args as [string, ...string[]];

const token = process.env.FOREMAN_GITHUB_TOKEN;
if (!token) {
  console.error("FOREMAN_GITHUB_TOKEN is not set");
  process.exit(1);
}
const redact = (s: string) => s.split(token).join("***");

let settings: Settings;
try {
  settings = loadSettings();
} catch (e) {
  console.error(redact((e as Error).message));
  process.exit(1);
}

const board = new GitHubBoard({ repo: settings.targetRepo, token, claimTimeoutMin: settings.claimTimeoutMin });
const pulls = new GitHubPulls({ repo: settings.targetRepo, token });

async function readTicket(number: number): Promise<TicketInput> {
  const [issue, comments, pr] = await Promise.all([
    board.issue(number),
    board.timedComments(number),
    pulls.forTicket(number),
  ]);
  const ticket: TicketInput = { ...issue, comments };
  if (pr) {
    const files = await pulls.files(pr.number);
    const pull: PullInput = {
      number: pr.number,
      url: pr.url,
      state: pr.state,
      additions: files.additions,
      deletions: files.deletions,
    };
    if (pr.mergeCommitSha) pull.mergeCommitSha = pr.mergeCommitSha;
    if (pr.mergedAt) pull.mergedAt = pr.mergedAt;
    ticket.pull = pull;
  }
  return ticket;
}

let page: string;
try {
  const tickets = await Promise.all(ticketArgs.map((n) => readTicket(Number(n))));
  page = renderReport(analyzeRun(spec, tickets));
} catch (e) {
  console.error(redact((e as Error).message));
  process.exit(1);
}

const out = `reports/${spec}.md`;
mkdirSync("reports", { recursive: true });
writeFileSync(out, page);
console.log(out);
