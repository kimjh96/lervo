// ADR-0693: what a hook tells the owner when it could not tell whose agent memory it reads or feeds.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Hooks that could not tell which agent a session runs as (ADR-0693): the hosted launch records
 * did not read, so a `Stop` captured nothing and a session start, action, or prompt delivered no
 * memory, rather than guess. `action_required` while the records still do not read, and
 * `informational` once a hook reads them again, saying what was lost, because the missed turns'
 * memory is never recovered. It clears a day after the last such hook, as the commitment gate's
 * `commitment_gate_unchecked` item does, so both appear and clear together. One item per checkout.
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
 * A repository agents work in whose event writer is below the schema agent memory needs
 * (ADR-0693): no new agent memory is kept there. Lervo debt: `lervo upgrade` raises the writer once
 * every reader supports it, or names what blocks it. It clears at the first report after the
 * writer reaches `requiredSchemaVersion`. One item per repository.
 */
export interface AgentMemoryInactiveAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "agent_memory_inactive";
  state: "lervo_debt";
  reasonCode: "event_schema_below_agent_memory";
  selectedSchemaVersion: number;
  requiredSchemaVersion: number;
  /** `records_unreadable` when the launch records, or one of them, cannot rule an agent out. */
  agents: "recorded" | "records_unreadable";
}
