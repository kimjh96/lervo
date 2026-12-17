// A day's whole hook times, judged (resident-context-socket.md#hook-times): per kind, the count
// and the buckets that hold p50 and p95 by nearest rank, and the tool hook p95 against its target.
// A bucket is a range, so a percentile is reported as the range that holds it, never as a point.
import { TOOL_HOOK_P95_TARGET_MS } from "./performance-targets.js";
import { TERMINAL_HOOK_TIME_BOUNDS, type TerminalHookTimesRead } from "./terminal-hook-times.js";

/** Fewer answers than this are reported but not judged. */
const HOOK_TIMES_MINIMUM_SAMPLES = 30;

/** The range, in milliseconds, of the bucket that holds a percentile: above `over`, at most `atMost`. */
export interface HookTimeRange {
  readonly over: number;
  readonly atMost: number;
}

export interface HookKindTimes {
  readonly kind: string;
  readonly answered: number;
  readonly p50: HookTimeRange;
  readonly p95: HookTimeRange;
  /** Only the tool hook has a target; `not_judged` names fewer answers than the minimum. */
  readonly target: {
    readonly p95AtMostMs: number;
    readonly judgment: "met" | "missed" | "not_judged";
  } | null;
}

export interface HookTimesReport {
  readonly day: string;
  /** Server files that held the day. */
  readonly files: number;
  readonly kinds: readonly HookKindTimes[];
  /** Requests the server declined; those hooks ran in their own process and are not timed. */
  readonly declined: number;
  readonly unreadable: readonly string[];
}

function rangeAt(buckets: readonly number[], fraction: number): HookTimeRange {
  const total = buckets.reduce((sum, count) => sum + count, 0);
  const rank = Math.max(1, Math.ceil(total * fraction));
  let seen = 0;
  const index = buckets.findIndex((count) => (seen += count) >= rank);
  return {
    over: index <= 0 ? 0 : TERMINAL_HOOK_TIME_BOUNDS[index - 1]!,
    atMost: TERMINAL_HOOK_TIME_BOUNDS[index]!,
  };
}

function judged(answered: number, p95: HookTimeRange): "met" | "missed" | "not_judged" {
  if (answered < HOOK_TIMES_MINIMUM_SAMPLES) return "not_judged";
  return p95.atMost <= TOOL_HOOK_P95_TARGET_MS ? "met" : "missed";
}

/** Judges the counts `read` summed for `day`. */
export function hookTimesReport(day: string, read: TerminalHookTimesRead): HookTimesReport {
  const kinds = Object.entries(read.answered)
    .map(([kind, buckets]): HookKindTimes => {
      const answered = buckets.reduce((sum, count) => sum + count, 0);
      const p95 = rangeAt(buckets, 0.95);
      return {
        kind,
        answered,
        p50: rangeAt(buckets, 0.5),
        p95,
        target:
          kind === "tool"
            ? { p95AtMostMs: TOOL_HOOK_P95_TARGET_MS, judgment: judged(answered, p95) }
            : null,
      };
    })
    .filter((times) => times.answered > 0)
    .sort((left, right) => left.kind.localeCompare(right.kind));
  return {
    day,
    files: read.files,
    kinds,
    declined: read.declined,
    unreadable: read.unreadable,
  };
}

const range = (times: HookTimeRange) => `${times.over} to ${times.atMost} ms`;

/** The report as lines: what was timed, what was not, and what could not be read. */
export function formatHookTimesReport(report: HookTimesReport): string {
  const lines = [`Whole hook times on ${report.day} (UTC), timed by the context server`];
  if (report.files === 0)
    lines.push("  No server recorded hook times on this day: every time is unknown.");
  for (const times of report.kinds) {
    const target =
      times.target === null
        ? "no target"
        : times.target.judgment === "not_judged"
          ? `target p95 at most ${times.target.p95AtMostMs} ms: not judged, fewer than ${HOOK_TIMES_MINIMUM_SAMPLES} answers`
          : `target p95 at most ${times.target.p95AtMostMs} ms: ${times.target.judgment}`;
    lines.push(
      `  ${times.kind}: ${times.answered} answered; p50 ${range(times.p50)}; p95 ${range(times.p95)}; ${target}`,
    );
  }
  if (report.files > 0 && !report.kinds.some((times) => times.kind === "tool"))
    lines.push("  tool: none answered; its p95 is unknown.");
  lines.push(
    `  Not timed: ${report.declined} requests the server declined, and every hook that found no server; those ran in their own process.`,
  );
  if (report.unreadable.length > 0)
    lines.push(
      `  Lervo could not read ${report.unreadable.length} files, so these counts may be short: ${report.unreadable.join(", ")}`,
    );
  return `${lines.join("\n")}\n`;
}
