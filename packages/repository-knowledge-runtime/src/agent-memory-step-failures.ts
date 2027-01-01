import { AGENT_MEMORY_STATE_ROOT } from "./agent-memory-git.js";
import { GitReadError } from "./git-read-error.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * The knowledge resident's memory upkeep runs in steps, each on its own schedule, and a step that
 * fails must not stop the steps after it. Before this record a failed step was either swallowed,
 * so a failure that repeats every cycle was never seen, or stopped the steps after it (owner rule
 * rule_71ba2fb3). Each step now runs here: a failure is kept, with when it began and how often it
 * came back, until the step next succeeds, and the CLI shows it as `agent_memory_step_failed`.
 * `origins` is the subject origin backfill the cycle runs first, `lesson_files` the one that gives
 * older lessons their exact files, and `cycle` the whole cycle around the steps: its import, the
 * store it opens, and the turns it reads.
 * `canon` is the check against the owner rules (ADR-0973) and `ground` the judgment of entries whose
 * ground moved (ADR-1071); both run beside the cycle.
 */
export const AGENT_MEMORY_STEPS = [
  "origins",
  "lesson_files",
  "reverts",
  "paths_gone",
  "unused",
  "growth",
  "anchors",
  "failed_checks",
  "rise",
  "canon",
  "ground",
  "cycle",
] as const;
export type AgentMemoryStep = (typeof AGENT_MEMORY_STEPS)[number];

export interface AgentMemoryStepFailure {
  readonly step: AgentMemoryStep;
  /** Why the step failed last, at most 200 characters. */
  readonly code: string;
  /** The first failure since the step last succeeded, and the newest. */
  readonly firstAt: string;
  readonly lastAt: string;
  /** Runs that failed since the step last succeeded. */
  readonly failures: number;
}

const STEPS_FILE = "steps.json";
const CODE_LENGTH = 200;

const reasonOf = (error: unknown): string =>
  error instanceof GitReadError
    ? `${error.code}: ${error.message}`
    : error instanceof Error
      ? error.message || error.name
      : String(error);

/** Told of a step whose outcome its record could not keep, why, and the error that says so. */
export type AgentMemoryStepUnkept = (step: AgentMemoryStep, why: string, error: unknown) => void;

const isStep = (value: string): value is AgentMemoryStep =>
  (AGENT_MEMORY_STEPS as readonly string[]).includes(value);

/** The failing steps, each checked field by field; anything else in the file is ignored. */
export async function readAgentMemoryStepFailures(
  root: string,
): Promise<readonly AgentMemoryStepFailure[]> {
  const read = (await readPrivate(root, AGENT_MEMORY_STATE_ROOT, STEPS_FILE)) as {
    steps?: unknown;
  } | null;
  const steps = read?.steps;
  if (typeof steps !== "object" || steps === null || Array.isArray(steps)) return [];
  const failures: AgentMemoryStepFailure[] = [];
  for (const [step, value] of Object.entries(steps as Record<string, unknown>)) {
    const kept = value as Record<string, unknown> | null;
    if (
      !isStep(step) ||
      typeof kept !== "object" ||
      kept === null ||
      typeof kept.code !== "string" ||
      typeof kept.firstAt !== "string" ||
      typeof kept.lastAt !== "string" ||
      !Number.isSafeInteger(kept.failures) ||
      (kept.failures as number) < 1
    )
      continue;
    failures.push({
      step,
      code: kept.code.slice(0, CODE_LENGTH),
      firstAt: kept.firstAt,
      lastAt: kept.lastAt,
      failures: kept.failures as number,
    });
  }
  return failures.sort(
    (left, right) => AGENT_MEMORY_STEPS.indexOf(left.step) - AGENT_MEMORY_STEPS.indexOf(right.step),
  );
}

async function keep(
  root: string,
  step: AgentMemoryStep,
  code: string | null,
  now: Date,
): Promise<void> {
  const earlier = await readAgentMemoryStepFailures(root);
  const was = earlier.find((failure) => failure.step === step);
  if (code === null && was === undefined) return;
  const at = now.toISOString();
  const others = earlier.filter((failure) => failure.step !== step);
  const steps =
    code === null
      ? others
      : [
          ...others,
          {
            step,
            code: code.slice(0, CODE_LENGTH),
            firstAt: was?.firstAt ?? at,
            lastAt: at,
            failures: (was?.failures ?? 0) + 1,
          },
        ];
  await writePrivate(root, AGENT_MEMORY_STATE_ROOT, STEPS_FILE, {
    schemaVersion: 1,
    steps: Object.fromEntries(steps.map(({ step: name, ...failure }) => [name, failure])),
  });
}

/**
 * Runs one step. A step fails when it throws, or when `failed` names a failure in what it
 * returned; either is kept until the step succeeds, and the step's own schedule runs it again.
 * Nothing it throws reaches the caller, so the steps after it still run: a step that threw returns
 * `undefined`. An outcome that cannot be written shows nowhere else, so `unkept` gets why, with the
 * outcome it was, and the caller says it where it reports what it did.
 */
export async function runAgentMemoryStep<T>(input: {
  readonly root: string;
  readonly step: AgentMemoryStep;
  readonly now: Date;
  readonly run: () => Promise<T>;
  readonly failed?: ((value: T) => string | null) | undefined;
  readonly unkept: AgentMemoryStepUnkept;
}): Promise<T | undefined> {
  let value: T | undefined;
  let code: string | null;
  try {
    value = await input.run();
    code = input.failed?.(value) ?? null;
  } catch (error) {
    code = reasonOf(error);
  }
  try {
    await keep(input.root, input.step, code, input.now);
  } catch (error) {
    input.unkept(
      input.step,
      `${reasonOf(error).slice(0, CODE_LENGTH)} (step ${code?.slice(0, CODE_LENGTH) ?? "succeeded"})`,
      error,
    );
  }
  return value;
}
