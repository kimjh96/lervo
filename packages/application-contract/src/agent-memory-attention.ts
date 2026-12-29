// ADR-0693: what a hook tells the owner when it could not tell whose agent memory it reads or feeds.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Hooks that could not tell which agent a session runs as (ADR-0693): the hosted launch records
 * did not read, so a `Stop` captured nothing and a session start, action, or prompt delivered no
 * memory, rather than guess. `action_required` while the records still do not read, and
 * `informational` once a hook reads them again, saying what was lost, because the missed turns'
 * memory is never recovered. It clears a day after the last such hook. One item per checkout.
 */
export interface AgentMemoryUnattributedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "agent_memory_unattributed";
  state: "action_required" | "informational";
  reason: "launch_records_unreadable";
  /** The first and the newest such hook. */
  firstAt: string;
  since: string;
  ageSeconds: number;
  /** When a hook read the records again, or null while they still do not read. */
  recoveredAt: string | null;
  /** Turns whose memory was not captured. */
  captures: number;
  /** Hook answers that carried no memory. */
  deliveries: number;
}

/**
 * A step of the knowledge resident's memory upkeep that failed in its latest run (owner rule
 * rule_71ba2fb3): marking lessons' subject origins, counting unused entries, judging growth,
 * scanning reverts or deleted paths, checking anchors, reading the failed checks of pushed commits,
 * a rise, the `canon` check of entries against the owner rules or the `ground` judgment of entries
 * whose ground moved, which run beside the cycle, or the
 * `cycle` around the others, which opens the store and reads and settles the queued turns.
 * The step's own schedule runs it again. The steps after a failed step still ran; a failed `cycle`
 * ran no step after its throw, while a step before it, such as `origins`, already ran. A step that
 * keeps failing is a defect of its module; `failed_checks` also fails while the forge cannot be read,
 * and its code says how to look. One item per step, gone once the step succeeds.
 */
export interface AgentMemoryStepFailedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "agent_memory_step_failed";
  state: "observed";
  step:
    | "origins"
    | "lesson_files"
    | "reverts"
    | "paths_gone"
    | "unused"
    | "growth"
    | "anchors"
    | "failed_checks"
    | "rise"
    | "canon"
    | "ground"
    | "cycle";
  /** Why the latest run failed, at most 200 characters. */
  code: string;
  /** The first failed run since the step last succeeded, and the newest. */
  firstAt: string;
  since: string;
  ageSeconds: number;
  /** Failed runs since the step last succeeded. */
  failures: number;
}
