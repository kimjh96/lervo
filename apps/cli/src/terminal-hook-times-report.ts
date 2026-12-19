// A day's whole hook times, judged (resident-context-socket.md#hook-times): per kind, the count
// and the buckets that hold p50 and p95 by nearest rank, and the tool hook p95 against its target.
// A bucket is a range, so a percentile is reported as the range that holds it, never as a point.
// A file that could not be read may hold any of the day's answers, so while one is unreadable
// every count is a lower bound and no percentile is judged.
import { TOOL_HOOK_P95_TARGET_MS } from "./performance-targets.js";
import { TERMINAL_HOOK_TIME_BOUNDS, type TerminalHookTimesRead } from "./terminal-hook-times.js";

/** Fewer answers than this are reported but not judged. */
const HOOK_TIMES_MINIMUM_SAMPLES = 30;

/** The range, in milliseconds, of the bucket that holds a percentile: above `over`, at most `atMost`. */
export interface HookTimeRange {
  readonly over: number;
  readonly atMost: number;
}

/** One part of the answers that came with the client's part, over `timed` of them. */
export interface HookTimePart {
  readonly timed: number;
  readonly p50: HookTimeRange;
  readonly p95: HookTimeRange;
}

export interface HookKindTimes {
  readonly kind: string;
  /** The answers read; only a lower bound when the report is not `complete`. */
  readonly answered: number;
  readonly p50: HookTimeRange;
  readonly p95: HookTimeRange;
  /**
   * The client's time before it connected and the rest until the answer left, over the answers
   * that came with the client's part; null when none did, so the split is unknown.
   */
  readonly client: HookTimePart | null;
  readonly server: HookTimePart | null;
  /**
   * The server's part split into the wait before the hook ran, for the connection, a lane, and
   * admission, and the hook's run until the answer left, over the answers that came with the run;
   * null when none did, so that split is unknown.
   */
  readonly wait: HookTimePart | null;
  readonly run: HookTimePart | null;
  /**
   * Only the tool hook has a target. `not_judged` names fewer answers than the minimum;
   * `unknown` names a day with an unreadable file, whose answers may move the p95 either way.
   */
  readonly target: {
    readonly p95AtMostMs: number;
    readonly judgment: "met" | "missed" | "not_judged" | "unknown";
  } | null;
}

export interface HookTimesReport {
  readonly day: string;
  /** Server files that held the day and could be read. */
  readonly files: number;
  /** False when a file could not be read, so the counts below may be short. */
  readonly complete: boolean;
  readonly kinds: readonly HookKindTimes[];
  /**
   * Requests the server took or declined but could not time: declines, whose hooks ran in their
   * own process; clients that left before any answer; and clients that sent no start.
   * Null, unknown, when a file could not be read.
   */
  readonly untimed: number | null;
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

function partOf(buckets: readonly number[] | undefined): HookTimePart | null {
  const timed = buckets?.reduce((sum, count) => sum + count, 0) ?? 0;
  if (buckets === undefined || timed === 0) return null;
  return { timed, p50: rangeAt(buckets, 0.5), p95: rangeAt(buckets, 0.95) };
}

function judged(
  complete: boolean,
  answered: number,
  p95: HookTimeRange,
): "met" | "missed" | "not_judged" | "unknown" {
  if (!complete) return "unknown";
  if (answered < HOOK_TIMES_MINIMUM_SAMPLES) return "not_judged";
  return p95.atMost <= TOOL_HOOK_P95_TARGET_MS ? "met" : "missed";
}

/** Judges the counts `read` summed for `day`. */
export function hookTimesReport(day: string, read: TerminalHookTimesRead): HookTimesReport {
  const complete = read.unreadable.length === 0;
  const kinds = Object.entries(read.answered)
    .map(([kind, buckets]): HookKindTimes => {
      const answered = buckets.reduce((sum, count) => sum + count, 0);
      const p95 = rangeAt(buckets, 0.95);
      return {
        kind,
        answered,
        p50: rangeAt(buckets, 0.5),
        p95,
        client: partOf(read.client[kind]),
        server: partOf(read.server[kind]),
        wait: partOf(read.wait[kind]),
        run: partOf(read.run[kind]),
        target:
          kind === "tool"
            ? { p95AtMostMs: TOOL_HOOK_P95_TARGET_MS, judgment: judged(complete, answered, p95) }
            : null,
      };
    })
    .filter((times) => times.answered > 0)
    .sort((left, right) => left.kind.localeCompare(right.kind));
  return {
    day,
    files: read.files,
    complete,
    kinds,
    untimed: complete ? read.untimed : null,
    unreadable: read.unreadable,
  };
}

const range = (times: HookTimeRange) => `${times.over} to ${times.atMost} ms`;

function targetText(target: NonNullable<HookKindTimes["target"]>): string {
  const head = `target p95 at most ${target.p95AtMostMs} ms`;
  if (target.judgment === "not_judged")
    return `${head}: not judged, fewer than ${HOOK_TIMES_MINIMUM_SAMPLES} answers`;
  if (target.judgment === "unknown") return `${head}: unknown, a file could not be read`;
  return `${head}: ${target.judgment}`;
}

const part = (name: string, timed: HookTimePart) =>
  `${name} p50 ${range(timed.p50)}, p95 ${range(timed.p95)}`;

function partText(times: HookKindTimes): string {
  if (times.client === null || times.server === null)
    return "split unknown: no answer came with the client's part";
  return `of ${times.client.timed} answers with the client's part: ${part("client before connecting", times.client)}; ${part("server and connection", times.server)}`;
}

function runText(times: HookKindTimes): string {
  if (times.wait === null || times.run === null)
    return "server's part split unknown: no answer came with the hook's run";
  return `of ${times.run.timed} answers with the hook's run: ${part("waiting before the hook ran", times.wait)}; ${part("hook run", times.run)}`;
}

/** The report as lines: what was timed, what was not, and what could not be read. */
export function formatHookTimesReport(report: HookTimesReport): string {
  const lines = [`Whole hook times on ${report.day} (UTC), timed by the context server`];
  if (report.files === 0 && report.complete)
    lines.push("  No server recorded hook times on this day: every time is unknown.");
  if (report.files === 0 && !report.complete)
    lines.push("  No readable server file held this day: every time is unknown.");
  const answered = report.complete ? "" : "at least ";
  for (const times of report.kinds) {
    lines.push(
      `  ${times.kind}: ${answered}${times.answered} answered; p50 ${range(times.p50)}; p95 ${range(times.p95)}; ${times.target === null ? "no target" : targetText(times.target)}`,
    );
    lines.push(`    ${partText(times)}`);
    lines.push(`    ${runText(times)}`);
  }
  if (report.files > 0 && !report.kinds.some((times) => times.kind === "tool"))
    lines.push("  tool: none answered; its p95 is unknown.");
  const untimed =
    report.untimed === null
      ? "an unknown number of requests the server took or declined"
      : `${report.untimed} requests the server took or declined`;
  lines.push(
    `  Not timed: ${untimed} without a client start or an answer, and every hook that found no server.`,
  );
  if (!report.complete)
    lines.push(
      `  Lervo could not read ${report.unreadable.length} files, so every count above is a lower bound and no p95 is judged: ${report.unreadable.join(", ")}`,
    );
  return `${lines.join("\n")}\n`;
}
