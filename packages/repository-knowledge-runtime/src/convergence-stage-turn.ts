import type { KnowledgeConvergenceStage } from "@lervo/schemas";

/** ADR-0493: the stage work after which one worker turn starts no further round of stages. */
export const CONVERGENCE_STAGE_WORK_MILLISECONDS = 30_000;

/**
 * When the convergence stages of one worker turn stop. ADR-0893: the budget starts when the turn
 * first asks to run a stage, so the retention, owner-turn work and repository discovery before it
 * cannot spend it and leave every turn with a single stage. The owner asks `shouldYield` only before
 * a stage the turn already ran, so a spent budget ends the turn after the round, not inside it.
 *
 * `admitted` refuses a stage without the turn's provider call (ADR-0752) and records a due one's
 * wait (ADR-0755). `contended` is true while another repository waits for the full cycle.
 */
export function convergenceStageTurn(input: {
  now: () => number;
  admitted: (stage: KnowledgeConvergenceStage | null) => Promise<boolean>;
  contended: (() => Promise<boolean>) | undefined;
}): {
  stageAdmitted: (stage: KnowledgeConvergenceStage | null) => Promise<boolean>;
  shouldYield: () => Promise<boolean>;
} {
  let startedAt: number | null = null;
  return {
    stageAdmitted: (stage) => {
      startedAt ??= input.now();
      return input.admitted(stage);
    },
    shouldYield: async () =>
      (startedAt !== null && input.now() - startedAt >= CONVERGENCE_STAGE_WORK_MILLISECONDS) ||
      ((await input.contended?.()) ?? false),
  };
}
