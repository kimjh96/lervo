// A day's whole hook times, judged (resident-context-socket.md#hook-times): per kind, the count
// and the buckets that hold p50 and p95 by nearest rank, and the tool hook p95 against its target.
// A bucket is a range, so a percentile is reported as the range that holds it, never as a point.
// A file that could not be read may hold any of the day's answers, so while one is unreadable
// every count is a lower bound and no percentile is judged.
import { messageText } from "@lervo/message-catalog";
import { inOneOrder } from "@lervo/name-order-contract";

import { TOOL_HOOK_KIND, TOOL_HOOK_P95_TARGET_MS } from "./performance-targets.js";
import { TERMINAL_HOOK_CONDITION_UNKNOWN } from "./terminal-hook-conditions.js";
import {
  hookStageLines,
  hookStageTimes,
  type HookStageTimes,
} from "./terminal-hook-stage-report.js";
import {
  TERMINAL_HOOK_TIME_BOUNDS,
  type ConditionBuckets,
  type TerminalHookTimesRead,
} from "./terminal-hook-times-file.js";

/** Fewer answers than this are reported but not judged. */
const HOOK_TIMES_MINIMUM_SAMPLES = 30;

/** What the report says of a p95 that rests on too few answers to be judged. */
const TOO_FEW_ANSWERS = `fewer than ${HOOK_TIMES_MINIMUM_SAMPLES} answers`;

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

/** The answers under one condition: how many, their p95, and how many took over the target. */
export interface HookTimeBand {
  /** The band's name (terminal-hook-conditions.ts); `unknown` when the condition was not read. */
  readonly band: string;
  readonly answered: number;
  /** Null when no answer fell in the band. */
  readonly p95: HookTimeRange | null;
  readonly overTarget: number;
}

/**
 * The same answers by what surrounded them. `unknown` is always listed, with 0 when every answer
 * came with the condition; it also holds the answers of a file from before they were counted.
 */
export interface HookTimeConditions {
  /** By the host's one-minute load average per logical core as the answer left. */
  readonly load: readonly HookTimeBand[];
  /** By the most other hooks the server and its lanes held at one moment beside it. */
  readonly beside: readonly HookTimeBand[];
  /** By both at once: `band` is the hooks beside, within the load band `load`. */
  readonly both: readonly (HookTimeBand & { readonly load: string })[];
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
  /** Null for a kind without a target, whose conditions are not counted. */
  readonly conditions: HookTimeConditions | null;
  /**
   * Where the hook's run went, by handler, run time, and hooks beside. Null for a kind without a
   * target, whose steps are not summed, and when no answer came with its steps, so they are unknown.
   */
  readonly stages: HookStageTimes | null;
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

const totalOf = (buckets: readonly number[]) => buckets.reduce((sum, count) => sum + count, 0);

function rangeAt(buckets: readonly number[], fraction: number): HookTimeRange {
  const total = totalOf(buckets);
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

function sumOf(all: readonly (readonly number[])[]): number[] {
  return TERMINAL_HOOK_TIME_BOUNDS.map((_, index) =>
    all.reduce((sum, buckets) => sum + buckets[index]!, 0),
  );
}

function bandOf(band: string, buckets: readonly number[]): HookTimeBand {
  const answered = totalOf(buckets);
  return {
    band,
    answered,
    p95: answered === 0 ? null : rangeAt(buckets, 0.95),
    overTarget: totalOf(
      buckets.filter((_, index) => TERMINAL_HOOK_TIME_BOUNDS[index]! > TOOL_HOOK_P95_TARGET_MS),
    ),
  };
}

/** The bands in ascending order of the number each starts with, the unknown one last. */
function ascending(left: string, right: string): number {
  const rank = (band: string) =>
    band === TERMINAL_HOOK_CONDITION_UNKNOWN ? Number.POSITIVE_INFINITY : Number.parseInt(band, 10);
  return left === right ? 0 : rank(left) - rank(right);
}

/** Splits the answers of `kind`, all counted in `answered`, by what surrounded them. */
function conditionsOf(
  kind: string,
  answered: readonly number[],
  counts: ConditionBuckets,
): HookTimeConditions {
  const cells = Object.entries(counts).flatMap(([load, besides]) =>
    Object.entries(besides).flatMap(([beside, kinds]) =>
      kinds[kind] === undefined ? [] : [{ load, beside, buckets: kinds[kind] }],
    ),
  );
  // An answer counted without its conditions, as in a file from before them, is unknown in both.
  const known = sumOf(cells.map((cell) => cell.buckets));
  cells.push({
    load: TERMINAL_HOOK_CONDITION_UNKNOWN,
    beside: TERMINAL_HOOK_CONDITION_UNKNOWN,
    buckets: answered.map((count, index) => count - known[index]!),
  });
  const by = (condition: "load" | "beside", within = cells) =>
    [...new Set(within.map((cell) => cell[condition]))].sort(ascending).map((band) => {
      const inBand = within.filter((cell) => cell[condition] === band);
      return bandOf(band, sumOf(inBand.map((cell) => cell.buckets)));
    });
  const load = by("load");
  return {
    load,
    beside: by("beside"),
    both: load.flatMap(({ band }) =>
      by(
        "beside",
        cells.filter((cell) => cell.load === band),
      )
        .filter((within) => within.answered > 0)
        .map((within) => ({ load: band, ...within })),
    ),
  };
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
      const answered = totalOf(buckets);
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
        conditions: kind === TOOL_HOOK_KIND ? conditionsOf(kind, buckets, read.conditions) : null,
        stages: kind === TOOL_HOOK_KIND ? hookStageTimes(read.stagesBeside) : null,
        target:
          kind === TOOL_HOOK_KIND
            ? { p95AtMostMs: TOOL_HOOK_P95_TARGET_MS, judgment: judged(complete, answered, p95) }
            : null,
      };
    })
    .filter((times) => times.answered > 0)
    .sort((left, right) => inOneOrder(left.kind, right.kind));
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
  if (target.judgment === "not_judged") return `${head}: not judged, ${TOO_FEW_ANSWERS}`;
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

const share = (times: HookTimeBand) =>
  `${((100 * times.overTarget) / times.answered).toFixed(1)}% over ${TOOL_HOOK_P95_TARGET_MS} ms`;

function bandText(times: HookTimeBand): string {
  if (times.p95 === null) return messageText("hookTimes.band.none", { band: times.band });
  const few = times.answered < HOOK_TIMES_MINIMUM_SAMPLES ? `; ${TOO_FEW_ANSWERS}` : "";
  return `${times.band}: ${times.answered} answered; p95 ${range(times.p95)}; ${share(times)}${few}`;
}

function conditionLines({ load, beside, both }: HookTimeConditions): string[] {
  const loadLine = (times: HookTimeBand) => {
    const split = both
      .filter((cell) => cell.load === times.band)
      .map((cell) => `${cell.band} beside: ${cell.answered}, ${share(cell)}`);
    return `      ${bandText(times)}${split.length === 0 ? "" : ` (${split.join("; ")})`}`;
  };
  return [
    `    ${messageText("hookTimes.load.heading")}`,
    ...load.map(loadLine),
    `    ${messageText("hookTimes.beside.heading")}`,
    ...beside.map((times) => `      ${bandText(times)}`),
  ];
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
    if (times.kind === TOOL_HOOK_KIND) lines.push(...hookStageLines(times.stages));
    if (times.conditions !== null) lines.push(...conditionLines(times.conditions));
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
