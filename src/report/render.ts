import type { BoardEvent } from "../board/comments.ts";
import type { RunReport, TicketReport } from "./analyze.ts";

/**
 * Writes a run report as a Markdown page. Pure: reads no network, no files
 * and no clock. Every time is shown in UTC.
 */

/** Rounded to the nearest whole minute: `<d>d <h>h <m>m`, `<h>h <m>m` or `<m>m`. */
export function formatDuration(ms: number): string {
  const total = Math.round(ms / 60_000);
  const d = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** `YYYY-MM-DD HH:MM:SS` in UTC. */
function formatTime(at: Date): string {
  return at.toISOString().slice(0, 19).replace("T", " ");
}

/** A table cell: a line break becomes a space and `|` becomes `\|`. */
function cell(text: string): string {
  return text.replace(/\r?\n|\r/g, " ").replace(/\|/g, "\\|");
}

function row(cells: string[]): string {
  return `| ${cells.map(cell).join(" | ")} |`;
}

function table(header: string[], rows: string[][]): string[] {
  return [row(header), `|${header.map(() => "---|").join("")}`, ...rows.map(row)];
}

function eventName(event: BoardEvent): string {
  return event.kind === "run-failed" ? "failed run" : event.kind;
}

function eventDetail(event: BoardEvent): string {
  switch (event.kind) {
    case "move":
      return `${event.from ?? "none"} to ${event.to}: ${event.reason}`;
    case "claim":
      return `${event.stage} by ${event.by}`;
    case "release":
    case "run-failed":
      return event.reason;
    case "round":
      return `round ${event.round}`;
    case "passed":
      return event.sha;
  }
}

function ticketRow(t: TicketReport): string[] {
  const pull = t.pull ? `[#${t.pull.number}](${t.pull.url})` : "none";
  const merge =
    t.pull?.state === "merged" && t.pull.mergeCommitSha && t.pull.mergedAt
      ? `${t.pull.mergeCommitSha.slice(0, 7)} at ${formatTime(t.pull.mergedAt)}`
      : "not merged";
  const mr = t.machineReadable;
  return [
    `#${t.number}`,
    t.title,
    t.status ?? "no status",
    mr ? String(t.rounds) : "-",
    mr ? String(t.failedRuns) : "-",
    mr ? String(t.needsHuman) : "-",
    pull,
    merge,
    mr && t.readyToDoneMs !== undefined ? formatDuration(t.readyToDoneMs) : "-",
  ];
}

function humanRows(t: TicketReport): string[][] {
  const rows: string[][] = [];
  for (const { at, event, byRunner } of t.timeline) {
    if (event.kind !== "move") continue;
    if (event.to === "Needs human") rows.push([formatTime(at), `#${t.number}`, "Sent to Needs human", event.reason]);
    if (byRunner === false) {
      const what = `Moved by a human from ${event.from ?? "none"} to ${event.to}`;
      rows.push([formatTime(at), `#${t.number}`, what, event.reason]);
    }
  }
  return rows;
}

export function renderReport(report: RunReport): string {
  const total =
    report.totalMs !== undefined && report.firstCreatedAt && report.lastDoneAt
      ? `${formatDuration(report.totalMs)}, from ${formatTime(report.firstCreatedAt)} to ${formatTime(report.lastDoneAt)}`
      : "not finished: not every ticket is Done";

  const lines: string[] = [
    `# Run report: spec ${report.spec}`,
    "",
    "All times are UTC.",
    "",
    "## Summary",
    "",
    ...table(
      ["Measure", "Value"],
      [
        ["Tickets planned", String(report.planned)],
        ["Tickets done", `${report.done} of ${report.planned}`],
        ["Total time", total],
        ["Code merged", `+${report.additions} / -${report.deletions} lines`],
        ["Done without a human", `${report.doneWithoutHuman} of ${report.planned}`],
        ["Usage-limit pauses", String(report.pauses)],
      ],
    ),
    "",
    "## Tickets",
    "",
    ...table(
      [
        "Ticket",
        "Title",
        "Status",
        "Review rounds",
        "Failed runs",
        "Needs human",
        "Pull request",
        "Merge commit",
        "Ready to Done",
      ],
      report.tickets.map(ticketRow),
    ),
    "",
    "## Timeline",
  ];

  for (const t of report.tickets) {
    lines.push("", `### #${t.number} ${t.title.replace(/\r?\n|\r/g, " ")}`, "");
    if (!t.machineReadable) {
      lines.push("No machine-readable comments on this ticket.");
      continue;
    }
    lines.push(
      ...table(
        ["Time", "Event", "Detail"],
        t.timeline.map(({ at, event }) => [formatTime(at), eventName(event), eventDetail(event)]),
      ),
    );
  }

  lines.push("", "## What needed the human", "");
  const human = report.tickets.flatMap(humanRows);
  if (human.length > 0) lines.push(...table(["Time", "Ticket", "What", "Reason"], human));
  else lines.push("No moves to Needs human and no human moves.");
  for (const t of report.tickets) {
    if (!t.machineReadable) {
      lines.push("", `#${t.number} has no machine-readable comments, so this report cannot say what it needed.`);
    }
  }
  lines.push("");
  return lines.join("\n");
}
