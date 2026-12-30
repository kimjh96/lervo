import type { ScheduledStep } from "./maintenance-schedule.js";

/** ADR-0493: the reserved preparation is due in every third turn; convergence has the others. */
export const FRESHNESS_PREPARATION_EVERY_TURNS = 3;

/** The parts of the owner-turn work, in their usual order. */
export const OWNER_TURN_PARTS = [
  "instruction_capture",
  "apply_rules",
  "rule_scope",
  "rule_enforcement",
  "rule_review",
  "turn_judgment",
  "rule_report",
  "rule_repeats",
  "denial_effects",
  "agent_memory",
] as const;
export type OwnerTurnPartName = (typeof OWNER_TURN_PARTS)[number];

/** The names the steps have in the schedule, in status, and as their cost scopes. */
export const STEP = {
  terminalSkills: "terminal_skills",
  artifactRetention: "artifact_retention",
  freshnessPreparation: "freshness_prepare",
  retention: "retention",
  practice: "practice",
  changeReview: "change_review",
  convergence: "convergence",
  backLinks: "back_links",
  freshness: "freshness",
} as const;

/** The steps that look at the documents; status reads when each last ran. */
export const DOCUMENT_CHECK_STEPS = [STEP.freshnessPreparation, STEP.freshness] as const;

export const ownerTurnStep = <Part extends string>(part: Part) => `owner_turns/${part}` as const;

type OwnStepName = (typeof STEP)[keyof typeof STEP];
export type OwnerTurnStepName = `owner_turns/${OwnerTurnPartName}`;
export type CycleStepName = OwnStepName | OwnerTurnStepName;

/**
 * The steps of a turn on the host that owns convergence, in their usual order and under the names
 * their cost scopes have. New work comes in before convergence, and the document steps follow what
 * convergence found. The schedule changes the order only for steps that earlier turns did not reach.
 */
export const CYCLE_STEPS: readonly (ScheduledStep & { name: CycleStepName })[] = [
  { name: STEP.terminalSkills },
  { name: STEP.artifactRetention },
  { name: STEP.freshnessPreparation, everyTurns: FRESHNESS_PREPARATION_EVERY_TURNS },
  { name: STEP.retention },
  ...OWNER_TURN_PARTS.map((part) => ({ name: ownerTurnStep(part) })),
  { name: STEP.practice },
  { name: STEP.changeReview },
  { name: STEP.convergence },
  { name: STEP.backLinks },
  { name: STEP.freshness },
];
