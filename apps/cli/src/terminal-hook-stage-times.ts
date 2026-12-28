// Where the run of a served tool hook went (resident-context-socket.md#hook-times): each UTC day,
// per handler and per band of the run's own time, the sums of its named steps. A whole run says
// that a hook was slow, not which step was; comparing a step between the bands says where the tail
// goes. Only sums are kept, never a line per hook, with code-defined step names and no path.
import type { ProcessCostSoFar } from "@lervo/repository-knowledge";

/** A step's calls, wall time, and process-wide CPU time, both in microseconds. */
export type HookStepSum = readonly [calls: number, wall: number, cpu: number];

/** One tool hook's run, from its start until its answer was ready, split by its named steps. */
export interface TerminalHookStages {
  /** The handler that ran (`HOOK_STAGE_HANDLERS`). */
  readonly handler: string;
  readonly runMicroseconds: number;
  /** The whole process's CPU during the run, the server's own work beside it included. */
  readonly cpuMicroseconds: number;
  /** The part of the run with at least one named step open; the rest has no name. */
  readonly namedMicroseconds: number;
  /** Per step, its cost with the steps inside it (`outer/inner`); steps may run at once. */
  readonly steps: Readonly<Record<string, HookStepSum>>;
}

/** The runs of one handler within one band, summed. */
export interface HookStageSums extends Omit<TerminalHookStages, "handler"> {
  readonly answers: number;
}

/** Sums per handler, then per band of the run's time. */
export type HookStageCounts = Readonly<Record<string, Readonly<Record<string, HookStageSums>>>>;

/** The same sums while a server or a reader adds to them. */
export type HookStageTally = Record<string, Record<string, HookStageSums>>;

/** Every handler a tool hook can name; `none` is a tool hook without one. */
const HOOK_STAGE_HANDLERS = ["claim", "knowledge", "every-reply", "observe", "none"] as const;

/** Ascending bounds in milliseconds: at most each; a longer run is in the band above the last. */
const RUN_BAND_BOUNDS_MS = [100, 200] as const;

/** The bands a run's time falls in, shortest first. */
export const HOOK_STAGE_RUN_BANDS: readonly string[] = [
  ...RUN_BAND_BOUNDS_MS.map((bound, index) => `${RUN_BAND_BOUNDS_MS[index - 1] ?? 0}-${bound}`),
  `${RUN_BAND_BOUNDS_MS.at(-1)}+`,
];

/** The most steps one run or one sum holds by name; later ones count together as `other`. */
const MAXIMUM_STEPS = 64;
const OTHER_STEPS = "other";
const STEP = /^[a-z][a-z0-9_./-]{0,255}$/u;

/** The handler a tool hook's arguments name. */
function handlerOf(args: readonly string[]): string {
  return HOOK_STAGE_HANDLERS.find((handler) => args.includes(`--${handler}`)) ?? "none";
}

/** What a tool hook run with `args` had cost when its answer was ready. */
export function terminalHookStages(
  args: readonly string[],
  cost: ProcessCostSoFar,
): TerminalHookStages {
  const steps: Record<string, HookStepSum> = {};
  for (const [step, sum] of Object.entries(cost.scopes))
    addStep(steps, step, [sum.calls, sum.wallMicroseconds, sum.cpuMicroseconds]);
  return {
    handler: handlerOf(args),
    runMicroseconds: cost.wallMicroseconds,
    cpuMicroseconds: cost.cpuMicroseconds,
    namedMicroseconds: Math.min(cost.scopedMicroseconds, cost.wallMicroseconds),
    steps,
  };
}

function addStep(steps: Record<string, HookStepSum>, name: string, sum: HookStepSum): void {
  const known = Object.hasOwn(steps, name) || Object.keys(steps).length < MAXIMUM_STEPS;
  const key = known ? name : OTHER_STEPS;
  const [calls, wall, cpu] = Object.hasOwn(steps, key) ? steps[key]! : [0, 0, 0];
  steps[key] = [calls + sum[0], wall + sum[1], cpu + sum[2]];
}

/** The sums of the runs in `before`, when there are any, and in `sums` together. */
function together(before: HookStageSums | undefined, sums: HookStageSums): HookStageSums {
  const steps = { ...before?.steps };
  for (const [step, sum] of Object.entries(sums.steps)) addStep(steps, step, sum);
  return {
    answers: (before?.answers ?? 0) + sums.answers,
    runMicroseconds: (before?.runMicroseconds ?? 0) + sums.runMicroseconds,
    cpuMicroseconds: (before?.cpuMicroseconds ?? 0) + sums.cpuMicroseconds,
    namedMicroseconds: (before?.namedMicroseconds ?? 0) + sums.namedMicroseconds,
    steps,
  };
}

function addSums(tally: HookStageTally, handler: string, band: string, sums: HookStageSums): void {
  const bands = (tally[handler] ??= {});
  bands[band] = together(bands[band], sums);
}

/** One handler's sums over every band of the run's time; at least one band has runs. */
export const overEveryRunBand = (bands: HookStageCounts[string]): HookStageSums =>
  Object.values(bands).reduce((all, sums) => together(all, sums));

/** Adds one answered run to `tally`, in the band its own time falls in. */
export function countHookStages(tally: HookStageTally, stages: TerminalHookStages): void {
  const { handler, ...sums } = stages;
  const index = RUN_BAND_BOUNDS_MS.findIndex((bound) => sums.runMicroseconds <= bound * 1_000);
  addSums(tally, handler, HOOK_STAGE_RUN_BANDS.at(index)!, { answers: 1, ...sums });
}

/** Adds the sums another server recorded. */
export function addHookStageCounts(tally: HookStageTally, counts: HookStageCounts): void {
  for (const [handler, bands] of Object.entries(counts))
    for (const [band, sums] of Object.entries(bands)) addSums(tally, handler, band, sums);
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isStepSum(value: unknown): value is HookStepSum {
  return Array.isArray(value) && value.length === 3 && value.every(isCount);
}

function hasSums(value: Record<string, unknown>): boolean {
  const { runMicroseconds, cpuMicroseconds, namedMicroseconds, steps } = value;
  return (
    [runMicroseconds, cpuMicroseconds, namedMicroseconds].every(isCount) &&
    Number(namedMicroseconds) <= Number(runMicroseconds) &&
    isObject(steps) &&
    // One more than the named steps: `other`.
    Object.keys(steps).length <= MAXIMUM_STEPS + 1 &&
    Object.entries(steps).every(([step, sum]) => STEP.test(step) && isStepSum(sum))
  );
}

const isHandler = (value: unknown): boolean =>
  HOOK_STAGE_HANDLERS.some((handler) => handler === value);

/** Whether `value` is one run's stages, as a lane sends them. */
export function isTerminalHookStages(value: unknown): value is TerminalHookStages {
  return isObject(value) && isHandler(value.handler) && hasSums(value);
}

/** Whether `value` is a day's sums, as a server's file holds them. */
export function isHookStageCounts(value: unknown): value is HookStageCounts {
  return (
    isObject(value) &&
    Object.entries(value).every(
      ([handler, bands]) =>
        isHandler(handler) &&
        isObject(bands) &&
        Object.entries(bands).every(
          ([band, sums]) =>
            HOOK_STAGE_RUN_BANDS.includes(band) &&
            isObject(sums) &&
            isCount(sums.answers) &&
            sums.answers > 0 &&
            hasSums(sums),
        ),
    )
  );
}
