// The detached steps a terminal hook starts after a `Stop` ran with nobody to tell when they
// failed, so a failure that repeated every turn was never seen (owner rule rule_71ba2fb3). Each
// step now runs here: a failure is kept in a private record beside the other knowledge hook
// records, with when it began and how often it came back, until the step next succeeds, and the
// attention report shows it as `terminal_step_failed`.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { TERMINAL_STEPS, type TerminalStep } from "@lervo/application-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { resolveTerminalRoots } from "./terminal-roots.js";

/** One record per step, so two steps that end at once never replace each other's. */
const TERMINAL_STEP_STATE = ".lervo/state/knowledge/terminal-steps";
const MESSAGE_LENGTH = 200;
const MAXIMUM_BYTES = 4 * 1024;

export interface TerminalStepFailure {
  readonly step: TerminalStep;
  readonly errorKind: string;
  readonly message: string;
  readonly firstAt: string;
  readonly lastAt: string;
  readonly failures: number;
}

const recordPath = (root: string, step: TerminalStep) =>
  resolve(root, TERMINAL_STEP_STATE, `${step}.json`);

async function readFailure(root: string, step: TerminalStep): Promise<TerminalStepFailure | null> {
  const file = await readPrivateJsonFile(recordPath(root, step), MAXIMUM_BYTES);
  if (file.status !== "read") return null;
  const kept = file.value as Record<string, unknown> | null;
  if (
    typeof kept?.errorKind !== "string" ||
    typeof kept.message !== "string" ||
    typeof kept.firstAt !== "string" ||
    typeof kept.lastAt !== "string" ||
    !Number.isSafeInteger(kept.failures) ||
    (kept.failures as number) < 1
  )
    return null;
  return {
    step,
    errorKind: kept.errorKind,
    message: kept.message.slice(0, MESSAGE_LENGTH),
    firstAt: kept.firstAt,
    lastAt: kept.lastAt,
    failures: kept.failures as number,
  };
}

/** The steps whose latest run failed, in step order; a record that does not read adds none. */
export async function readTerminalStepFailures(
  root: string,
): Promise<readonly TerminalStepFailure[]> {
  const failures = await Promise.all(TERMINAL_STEPS.map((step) => readFailure(root, step)));
  return failures.filter((failure): failure is TerminalStepFailure => failure !== null);
}

/** The error's code, such as `EACCES` or `SQLITE_BUSY`, else its name. */
function errorKindOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.length > 0) return code;
  return error instanceof Error ? error.name : typeof error;
}

const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, MESSAGE_LENGTH);

type StepOutcome = { readonly failed: false } | { readonly failed: true; readonly cause: unknown };

async function keep(
  root: string,
  step: TerminalStep,
  outcome: StepOutcome,
  now: Date,
): Promise<void> {
  if (!outcome.failed) {
    await rm(recordPath(root, step), { force: true });
    return;
  }
  const was = await readFailure(root, step);
  const at = now.toISOString();
  await writePrivateJsonFile(recordPath(root, step), {
    schemaVersion: 1,
    errorKind: errorKindOf(outcome.cause),
    message: messageOf(outcome.cause),
    firstAt: was?.firstAt ?? at,
    lastAt: at,
    failures: (was?.failures ?? 0) + 1,
  });
}

/**
 * Runs one detached step from `cwd`, keeping its outcome for the checkout the terminal roots name
 * (`cwd` itself when they cannot be resolved, as the step's own command roots do). A throw is kept
 * as the step's failure and a return clears it; nothing it throws reaches the caller, since the
 * hook that started the step has already answered. A record that cannot be written is tried again
 * by the step's next run.
 */
export async function runTerminalStep(input: {
  readonly cwd: string;
  readonly step: TerminalStep;
  readonly now: Date;
  readonly run: (cwd: string) => Promise<unknown>;
}): Promise<void> {
  let outcome: StepOutcome;
  try {
    await input.run(input.cwd);
    outcome = { failed: false };
  } catch (cause) {
    outcome = { failed: true, cause };
  }
  const evidenceRoot = await resolveTerminalRoots(input.cwd).then(
    (roots) => roots.evidenceRoot,
    () => input.cwd,
  );
  await keep(evidenceRoot, input.step, outcome, input.now).catch(() => undefined);
}
