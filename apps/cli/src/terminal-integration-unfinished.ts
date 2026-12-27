import { errorCode } from "./command-error-output.js";

/**
 * A step that failed after the hook files were written and verified. The files stay, because they
 * work; the result names the step, so the write is never reported as one that did not happen.
 */
export interface UnfinishedTerminalStep {
  code: "effect_backup_not_sealed" | "held_effect_not_released";
  detail: string;
}

const cause = (error: unknown) =>
  `[${errorCode(error)}] ${error instanceof Error ? error.message : String(error)}`;

export function backupNotSealed(backupId: string, error: unknown): UnfinishedTerminalStep {
  return {
    code: "effect_backup_not_sealed",
    detail: `Lervo could not mark backup ${backupId} as finished: ${cause(error)}. Its undo works while the files hold what Lervo wrote.`,
  };
}

export function heldEffectNotReleased(error: unknown): UnfinishedTerminalStep {
  return {
    code: "held_effect_not_released",
    detail: `Lervo could not clear its record of an earlier failed attempt: ${cause(error)}. The hooks are in place.`,
  };
}

/** One line per step, its code first. */
export const unfinishedTerminalStepLines = (steps: readonly UnfinishedTerminalStep[]): string[] =>
  steps.map((step) => `Not finished [${step.code}] ${step.detail}`);
