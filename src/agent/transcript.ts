import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentAdapter, AgentRunInput, AgentRunOutcome } from "./types.ts";

export interface TranscriptOptions {
  /** Folder for `ticket-<n>-<stage>-<time>.txt` files; created if missing. */
  dir: string;
  /** Strings replaced by `***` in the saved file. */
  secrets: string[];
  log: (ticket: number, action: string, reason: string) => void;
  now?: () => Date;
}

/** Wraps an agent so each run's output is saved to a file. The outcome is never changed. */
export function withTranscripts(agent: AgentAdapter, opts: TranscriptOptions): AgentAdapter {
  const now = opts.now ?? (() => new Date());
  const secrets = opts.secrets.filter((s) => s.length > 0);
  const scrub = (s: string) => secrets.reduce((acc, secret) => acc.split(secret).join("***"), s);
  return {
    async run(input: AgentRunInput): Promise<AgentRunOutcome> {
      const time = now().toISOString().replace(/[:.]/g, "-");
      const outcome = await agent.run(input);
      const n = input.ticket.number;
      const file = path.join(opts.dir, `ticket-${n}-${input.stage}-${time}.txt`);
      try {
        mkdirSync(opts.dir, { recursive: true });
        writeFileSync(file, scrub(outcome.transcript));
      } catch (e) {
        opts.log(n, "transcript failed", (e as Error).message);
        return outcome;
      }
      opts.log(n, "transcript", file);
      return outcome;
    },
  };
}
