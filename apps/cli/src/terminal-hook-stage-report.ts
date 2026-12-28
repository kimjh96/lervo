// The part of `lervo terminal hook-times` that says where a tool hook's run went
// (resident-context-socket.md#hook-times): per handler and band of the run's time, and per handler
// and number of hooks beside, the mean time of each named step. The bands stand beside each other,
// so a step that grows with the run, or with the hooks beside it, shows.
import { messageText } from "@lervo/message-catalog";

import { ascendingConditionBands } from "./terminal-hook-conditions.js";
import {
  addHookStageCounts,
  HOOK_STAGE_RUN_BANDS,
  overEveryRunBand,
  type HookStageCounts,
  type HookStageSums,
  type HookStageTally,
} from "./terminal-hook-stage-times.js";
import type { StagesBeside } from "./terminal-hook-times-file.js";

/** How many steps the text names per line; the JSON report names every one. */
const STEPS_SHOWN = 8;

/** One named step, over the answers of its band. */
export interface HookStepTimes {
  /** The step's name after the steps it ran in, as `outer/inner`. */
  readonly step: string;
  readonly calls: number;
  /** Mean milliseconds per answer of the band, whether or not the step ran in it. */
  readonly meanMs: number;
  readonly meanCpuMs: number;
}

/** The means over some runs of one handler. */
interface HookStageMeans {
  readonly handler: string;
  readonly answered: number;
  readonly meanRunMs: number;
  /** The whole process's CPU during a run, other work in the process included. */
  readonly meanCpuMs: number;
  /** The mean time of a run in which no named step was open. */
  readonly meanUnnamedMs: number;
  /** Longest first. A step holds the time of the steps inside it, and steps may run at once. */
  readonly steps: readonly HookStepTimes[];
}

/** The runs of one handler within one band of the run's time. */
export interface HookStageBand extends HookStageMeans {
  /** The run's own time in milliseconds, above the first number and at most the second. */
  readonly run: string;
}

/** The runs of one handler that had this many other hooks beside them. */
export interface HookStageBesideBand extends HookStageMeans {
  /** The band's name (terminal-hook-conditions.ts); `unknown` when the count was not read. */
  readonly beside: string;
  /** The same runs by their own time. */
  readonly runs: readonly HookStageBand[];
}

export interface HookStageTimes {
  /** The answers that came with their steps; the others' steps are unknown. */
  readonly timed: number;
  readonly bands: readonly HookStageBand[];
  /** The same answers by the hooks beside them. */
  readonly beside: readonly HookStageBesideBand[];
}

/** Mean milliseconds, to a tenth, of `microseconds` summed over `answers`. */
const mean = (microseconds: number, answers: number) =>
  Math.round(microseconds / answers / 100) / 10;

function meansOf(handler: string, sums: HookStageSums): HookStageMeans {
  const { answers } = sums;
  return {
    handler,
    answered: answers,
    meanRunMs: mean(sums.runMicroseconds, answers),
    meanCpuMs: mean(sums.cpuMicroseconds, answers),
    meanUnnamedMs: mean(sums.runMicroseconds - sums.namedMicroseconds, answers),
    steps: Object.entries(sums.steps)
      .sort(([left, [, a]], [right, [, b]]) => b - a || left.localeCompare(right))
      .map(([step, [calls, wall, cpu]]) => ({
        step,
        calls,
        meanMs: mean(wall, answers),
        meanCpuMs: mean(cpu, answers),
      })),
  };
}

const byHandler = (counts: HookStageCounts) =>
  Object.entries(counts).sort(([left], [right]) => left.localeCompare(right));

const runsOf = (handler: string, byRun: HookStageCounts[string]): HookStageBand[] =>
  HOOK_STAGE_RUN_BANDS.flatMap((run) =>
    byRun[run] === undefined ? [] : [{ run, ...meansOf(handler, byRun[run]) }],
  );

/** The day's steps, or null when no answer came with them, so where its runs went is unknown. */
export function hookStageTimes(counts: StagesBeside): HookStageTimes | null {
  const all: HookStageTally = {};
  for (const sums of Object.values(counts)) addHookStageCounts(all, sums);
  const bands = byHandler(all).flatMap(([handler, byRun]) => runsOf(handler, byRun));
  if (bands.length === 0) return null;
  const beside = Object.entries(counts)
    .flatMap(([band, sums]) =>
      byHandler(sums).map(([handler, byRun]) => ({
        beside: band,
        ...meansOf(handler, overEveryRunBand(byRun)),
        runs: runsOf(handler, byRun),
      })),
    )
    .sort(
      (left, right) =>
        left.handler.localeCompare(right.handler) ||
        ascendingConditionBands(left.beside, right.beside),
    );
  return { timed: bands.reduce((sum, band) => sum + band.answered, 0), bands, beside };
}

/** Every sentence the text report shows about the steps, apart from the code that picks them. */
const STAGE_REPORT_TEXT = {
  unknown: "    hook run's steps unknown: no answer came with them",
  heading: (timed: number) =>
    `    of ${timed} answers with the run's steps, mean ms per answer by handler and run time (a step holds the steps inside it, and steps may run at once):`,
  step: ({ step, meanMs }: HookStepTimes) => `${step} ${meanMs}`,
  moreSteps: (count: number) => `${count} more steps in --json`,
  band: (band: HookStageBand) =>
    `      ${band.handler}, run ${band.run} ms: ${band.answered} answered; mean run ${band.meanRunMs} ms, process CPU ${band.meanCpuMs}, in no named step ${band.meanUnnamedMs}`,
} as const;

const besideText = (band: HookStageBesideBand) =>
  `      ${messageText("hookTimes.stages.beside.band", {
    handler: band.handler,
    beside: band.beside,
    answered: String(band.answered),
    run: String(band.meanRunMs),
    cpu: String(band.meanCpuMs),
    unnamed: String(band.meanUnnamedMs),
  })}`;

function bandLine(head: string, band: HookStageMeans): string {
  const shown = band.steps.slice(0, STEPS_SHOWN).map(STAGE_REPORT_TEXT.step);
  const more = band.steps.length - shown.length;
  const steps = [...shown, ...(more > 0 ? [STAGE_REPORT_TEXT.moreSteps(more)] : [])];
  return [head, ...(steps.length === 0 ? [] : [steps.join(", ")])].join("; ");
}

/** The report's lines for the steps of a kind's runs. */
export function hookStageLines(times: HookStageTimes | null): string[] {
  if (times === null) return [STAGE_REPORT_TEXT.unknown];
  return [
    STAGE_REPORT_TEXT.heading(times.timed),
    ...times.bands.map((band) => bandLine(STAGE_REPORT_TEXT.band(band), band)),
    `    ${messageText("hookTimes.stages.beside.heading")}`,
    ...times.beside.map((band) => bandLine(besideText(band), band)),
  ];
}
