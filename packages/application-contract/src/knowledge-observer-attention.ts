// pli_85ab3e21: what the attention report shows when the detached knowledge observer failed.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * A part of the detached `observe-knowledge` run that failed in its latest run (owner rule
 * rule_71ba2fb3): `observer`, the run as a whole (its slot lock, the store, and the rules and
 * memory it reads), which observed nothing; `rule_checks`, recording ended turns' rule checks; or
 * `session`, one session's transcript, while the others were observed. What it did not observe
 * stays waiting and its injection `unknown`; the next `Stop` runs the observer again. A fourth part,
 * `delivery`, is a hook that could not leave its delivery for that run: that delivery gets no
 * observation, and the next delivery tries again. One item per part, gone once that part succeeds.
 */
export interface KnowledgeObserverFailedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_observer_failed";
  state: "observed";
  step: "observer" | "rule_checks" | "session" | "delivery";
  /** Why the latest run failed, at most 200 characters. */
  code: string;
  /** The first failed run since the part last succeeded, and the newest. */
  firstAt: string;
  since: string;
  ageSeconds: number;
  /** Failed runs since the part last succeeded. */
  failures: number;
}
