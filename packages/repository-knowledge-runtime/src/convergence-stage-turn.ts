/** ADR-0493: the deterministic stage work one worker turn may do before it yields. */
export const CONVERGENCE_STAGE_WORK_MILLISECONDS = 30_000;

/**
 * When the convergence stages of one worker turn stop. ADR-0893: the budget starts when the turn
 * first asks to run a stage, so the retention, owner-turn work and repository discovery before it
 * cannot spend it and leave every turn with a single stage.
 *
 * `admitted` refuses a stage without the turn's provider call (ADR-0752) and records a due one's
 * wait (ADR-0755). `contended` is true while another repository waits for the full cycle.
 */
export function convergenceStageTurn(input: {
  now: () => number;
  admitted: () => Promise<boolean>;
  contended: (() => Promise<boolean>) | undefined;
}): { stageAdmitted: () => Promise<boolean>; shouldYield: () => Promise<boolean> } {
  let startedAt: number | null = null;
  return {
    stageAdmitted: () => {
      startedAt ??= input.now();
      return input.admitted();
    },
    shouldYield: async () =>
      (startedAt !== null && input.now() - startedAt >= CONVERGENCE_STAGE_WORK_MILLISECONDS) ||
      ((await input.contended?.()) ?? false),
  };
}
