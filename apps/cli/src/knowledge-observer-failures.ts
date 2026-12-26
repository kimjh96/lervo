// The detached `observe-knowledge` process runs after each `Stop` with nobody reading its output, so
// a failure it swallowed left no record: an unopenable observer slot lock or a failed observation
// kept the deliveries waiting with no sign why (pli_85ab3e21, owner rule rule_71ba2fb3). Each part
// of a run now keeps its latest failure here, with when it began and how often it came back, until
// that part next succeeds, and the attention report shows it as `knowledge_observer_failed`.
import {
  DETACHED_RUN_FAILURE_CODE_LENGTH,
  DetachedRunFailures,
  detachedRunFailureCode,
  type DetachedRunFailure,
} from "@lervo/repository-knowledge-runtime";

/**
 * - `observer`: the run as a whole: the observer slot, the store it opens, and the rules and
 *   memory it reads; a failure here observed nothing.
 * - `rule_checks`: recording the ended turns' rule checks; the deliveries were still observed.
 * - `session`: observing one session's transcript; the other sessions were still observed.
 * - `delivery`: a hook leaving its delivery for the observer (ADR-0900); the delivery itself was
 *   given and recorded, and the next one tries again.
 */
export const KNOWLEDGE_OBSERVER_STEPS = ["observer", "rule_checks", "session", "delivery"] as const;
export type KnowledgeObserverStep = (typeof KNOWLEDGE_OBSERVER_STEPS)[number];

export type KnowledgeObserverFailure = DetachedRunFailure<KnowledgeObserverStep>;

/** One private record per checkout, beside the other knowledge hook records. */
export const KNOWLEDGE_OBSERVER_FAILURES = ".lervo/state/knowledge/observer-failures.json";
export const KNOWLEDGE_OBSERVER_FAILURE_CODE_LENGTH = DETACHED_RUN_FAILURE_CODE_LENGTH;

const failures = new DetachedRunFailures(KNOWLEDGE_OBSERVER_FAILURES, KNOWLEDGE_OBSERVER_STEPS);

export const knowledgeObserverFailureCode = detachedRunFailureCode;

/** The failing steps of the checkout at `root`, or why its record does not read. */
export const readKnowledgeObserverFailures = (root: string) => failures.read(root);

/** Keeps how `step` ended in this run; null clears its failure. */
export const keepKnowledgeObserverStep = (
  root: string,
  step: KnowledgeObserverStep,
  code: string | null,
  now: Date,
) => failures.keep(root, step, code, now);

const RUN_STEPS = KNOWLEDGE_OBSERVER_STEPS.filter((step) => step !== "delivery");

/**
 * Clears the steps of the observer's run, for a run that finds nothing waiting. A delivery that
 * could not be left waiting is exactly what such a run does not see, so that step stays.
 */
export const clearKnowledgeObserverFailures = (root: string) => failures.clear(root, RUN_STEPS);
