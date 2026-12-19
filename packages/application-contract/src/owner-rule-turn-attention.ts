// ADR-0738: what the attention report shows about turn judgments: confirmed violations per agent
// and rule, and turns whose judgment did not finish. Both are observations an agent acts on, and
// no judgment is ever passed as kept. ADR-0757: a record that exists and cannot be read is the
// owner's, since Lervo writes nothing over bytes it could not read.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * One agent broke one owner rule in the last day, as a turn judgment and its independent check
 * confirmed. It clears once the last day holds no confirmed violation of that rule by that agent.
 */
export interface OwnerRuleViolatedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "owner_rule_violated";
  state: "observed";
  /** The agent, or null for turns of a session that no Lervo agent ran. */
  agentId: string | null;
  ruleId: string;
  /** Confirmed violations in the last day. */
  count: number;
  firstAt: string;
  newestAt: string;
  /** The newest violation's quote, at most 300 characters. */
  newestQuote: string;
  /** Turns whose first `Stop` kept them open for it, and of those, turns put right after. */
  sentBack: number;
  putRight: number;
  /** Turns sent back whose correction no judgment reached, so neither put right nor not. */
  correctionUnchecked: number;
  /**
   * ADR-0770: the rule fixes the conversation language, so its violations are counted and never
   * held, and `sentBack`, `putRight`, and `correctionUnchecked` stay 0. Absent for other rules.
   */
  counted?: true;
}

/**
 * ADR-0744, the third step: one agent broke one owner rule in three or more turns of the last day,
 * as judgments and their independent checks confirmed. The owner reads it; nothing waits on the
 * owner. It clears once fewer than three of that agent's turns of the last day broke the rule.
 */
export interface OwnerRuleRepeatedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "owner_rule_repeated";
  state: "observed";
  agentId: string;
  ruleId: string;
  /** Turns of the last day that broke the rule, each counted once. */
  count: number;
  firstAt: string;
  newestAt: string;
  /** The newest turn's quote, at most 300 characters. */
  newestQuote: string;
}

/** A turn sent back whose correction no judgment reached, with why. */
export interface UncheckedCorrectionV1 {
  at: string;
  agentId: string | null;
  /** The rules it was sent back for. */
  ruleIds: string[];
  /** The second `Stop`'s unchecked reason, or `after_hold_missed`. */
  reason: string;
}

/**
 * Turns whose judgment has not finished: still `unchecked`, to be judged by the session's next
 * `Stop` or the knowledge resident's next cycles; `unjudged` after a day, or at once when no
 * transcript range names the turn's words, never to be judged; or not recorded at all, because
 * the record's lock was not free in time. Also turns sent back whose correction no judgment
 * reached: nothing judges that text later.
 */
export interface RuleComplianceUncheckedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "rule_compliance_unchecked";
  state: "observed";
  unchecked: number;
  /** Turns of the last day left `unjudged`. */
  unjudged: number;
  /** Turns of the last day whose judgment could not even be recorded. */
  unrecorded: number;
  /** Each reason with its count of unchecked turns. */
  reasons: Record<string, number>;
  /** Turns of the last day sent back whose correction no judgment reached. */
  correctionsUnchecked: number;
  /** The newest of them, at most 16, each with its reason. */
  corrections: UncheckedCorrectionV1[];
  oldestAt: string;
  /**
   * When the oldest turn the knowledge resident still has to judge ended, or null when none is:
   * `unchecked`, with the stretch of its words recorded, and within its resident attempts and
   * calls. A resident that stopped judging shows here before the turn goes `unjudged` a day after
   * it ended; a turn past its attempts waits for no judgment and is not counted (ADR-0852).
   */
  oldestUncheckedAt: string | null;
}

/**
 * ADR-0757: the host's turn judgment record exists and cannot be read. Lervo neither reads it as
 * empty nor writes over it, so until the owner repairs it or moves it aside, no turn judgment is
 * recorded: each `Stop` is counted as unrecorded, and the resident's judgments and day report wait.
 */
export interface TurnJudgmentsUnreadableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "turn_judgments_unreadable";
  state: "action_required";
  /** The record, relative to the evidence root. */
  path: string;
  /**
   * `file`: it cannot be opened, is not a regular file, or is over 16 MiB; `json`: it is not JSON;
   * `shape`: it is not a schema 1 record; `entry`: an entry is not a judgment this CLI reads, such
   * as one a newer CLI wrote.
   */
  reason: "file" | "json" | "shape" | "entry";
}
