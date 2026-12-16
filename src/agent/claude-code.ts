import { spawn } from "node:child_process";
import { parseResult, ResultParseError } from "../result.ts";
import { agentEnv } from "./env.ts";
import type { AgentAdapter, AgentRunInput, AgentRunOutcome } from "./types.ts";

export interface ClaudeCodeOptions {
  /** Tools the agent may use without asking, e.g. "Bash(npm test)". */
  allowedTools: string[];
  /** Env vars to keep even though they look secret (e.g. a scoped repo token). */
  keepEnv?: string[];
  timeoutMs: number;
}

/**
 * Runs one stage with `claude -p`, signed in with the Claude plan.
 * Never pass --bare: in this CLI version it forces API-key auth.
 */
export class ClaudeCodeAgent implements AgentAdapter {
  private readonly opts: ClaudeCodeOptions;
  constructor(opts: ClaudeCodeOptions) {
    this.opts = opts;
  }

  async run(input: AgentRunInput): Promise<AgentRunOutcome> {
    const prompt = buildPrompt(input);

    const args = [
      "-p",
      "--output-format",
      "json",
      "--permission-mode",
      "default",
      "--allowedTools",
      ...this.opts.allowedTools,
    ];

    const { code, stdout, stderr } = await exec("claude", args, input.workdir, this.opts.timeoutMs, this.opts.keepEnv, prompt);
    return toOutcome(code, stdout, stderr);
  }
}

/** The prompt for one run: skill, ticket, round, the ticket body and, if given, the runner's review report. */
export function buildPrompt(input: AgentRunInput): string {
  const lines = [
    `Use the ${input.skill} skill.`,
    `Ticket: #${input.ticket.number} "${input.ticket.title}". Round: ${input.round}.`,
    "",
    input.ticket.rawBody,
  ];
  if (input.reviewReport !== undefined) {
    lines.push("", "Review report from the runner (the only report to use):", "", input.reviewReport);
  }
  return lines.join("\n");
}

/**
 * Claude Code's own plan-limit wording only: a line starting "You've hit your" (or "You have hit your")
 * that names a limit, or "Claude usage limit reached". A GitHub "API rate limit exceeded" is not one.
 */
const USAGE_LIMIT = /^\s*You(?:'|’|\s+ha)ve hit your\b.*\blimit|Claude (?:AI )?usage limit reached/im;

/**
 * The reset time in a limit message, when it can be read without guessing a time zone:
 * an ISO time with a zone, `resets in 2h 10m`, or the `|<epoch seconds>` suffix of "Claude AI usage limit reached".
 * `resets 3pm` is not readable.
 */
export function readResetAt(text: string, now: Date): Date | undefined {
  const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/.exec(text);
  if (iso) {
    const t = Date.parse(iso[0]);
    if (!Number.isNaN(t)) return new Date(t);
  }
  const rel = /resets in\s+(?:(\d+)\s*h\w*)?\s*(?:(\d+)\s*m\w*)?/i.exec(text);
  if (rel && (rel[1] || rel[2])) {
    const minutes = Number(rel[1] ?? 0) * 60 + Number(rel[2] ?? 0);
    return new Date(now.getTime() + minutes * 60_000);
  }
  const epoch = /usage limit reached\|(\d{10})\b/i.exec(text);
  if (epoch) return new Date(Number(epoch[1]) * 1000);
  return undefined;
}

/** Turns what `claude -p --output-format json` printed into a run outcome. */
export function toOutcome(code: number | null, stdout: string, stderr: string, now: Date = new Date()): AgentRunOutcome {
  const transcript = stdout + (stderr ? `\n[stderr]\n${stderr}` : "");

  let text = stdout;
  try {
    const json = JSON.parse(stdout) as { result?: string; is_error?: boolean };
    text = json.result ?? "";
  } catch {
    /* not JSON: fall back to raw stdout */
  }

  // A plan limit ends the run with a non-zero exit and a message such as
  // "You've hit your 5-hour limit" (seen live on 2026-12-03). Only a failed run is checked:
  // an agent's normal final message may mention limits.
  if (code !== 0 && !text.includes("FOREMAN-RESULT") && USAGE_LIMIT.test(`${text}\n${stderr}`)) {
    const resetAt = readResetAt(`${text}\n${stderr}`, now);
    return resetAt ? { kind: "usage-limit", resetAt, transcript } : { kind: "usage-limit", transcript };
  }
  if (code !== 0 && !text.includes("FOREMAN-RESULT")) {
    // Claude Code reports errors such as a failed sign-in in the JSON result, not on stderr.
    const reason = stderr.trim() || text.trim();
    const error = reason ? `exit ${code}: ${reason.slice(0, 500)}` : `exit ${code}`;
    if (/Not logged in|Failed to authenticate/.test(text + stderr)) {
      return { kind: "login", error, transcript };
    }
    return { kind: "crashed", error, transcript };
  }
  try {
    return { kind: "result", result: parseResult(text), transcript };
  } catch (e) {
    if (e instanceof ResultParseError) return { kind: "no-result", error: e.message, transcript };
    throw e;
  }
}

/**
 * True when `claude auth status` (JSON) reports a login still valid at `now`:
 * exit 0, `loggedIn` true, and `loginExpiresAt` missing, null or in the future.
 */
export function loginUsable(code: number | null, stdout: string, now: Date): boolean {
  if (code !== 0) return false;
  let status: unknown;
  try {
    status = JSON.parse(stdout);
  } catch {
    return false;
  }
  if (typeof status !== "object" || status === null) return false;
  const { loggedIn, loginExpiresAt } = status as { loggedIn?: unknown; loginExpiresAt?: unknown };
  if (loggedIn !== true) return false;
  if (loginExpiresAt === null || loginExpiresAt === undefined) return true;
  if (typeof loginExpiresAt !== "string") return false;
  const expires = Date.parse(loginExpiresAt);
  return !Number.isNaN(expires) && expires > now.getTime();
}

export function exec(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  keepEnv: string[] = [],
  stdin?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: agentEnv(process.env, keepEnv), stdio: ["pipe", "pipe", "pipe"] });
    // Prompt goes in on stdin: no shell quoting, no command-line length limit.
    child.stdin.end(stdin ?? "");
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
