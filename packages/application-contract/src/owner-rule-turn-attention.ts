// ADR-0738: what the attention report shows about turn judgments: confirmed violations per agent
// and rule, and turns whose judgment did not finish. Both are observations an agent acts on, and
// no judgment is ever passed as kept. ADR-0757: a record that exists and cannot be read is the
// owner's, since Lervo writes nothing over bytes it could not read.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * ADR-0945: one agent's breaks of one rule sent back at a session's next tool call in the last
 * day, one per break, and what the session's next judged words did.
 */
export interface OwnerRuleNextCallSendBacksV1 {
  /** Delivered with a denied call: `putRight`, `brokenAgain`, and `notKnown` add up to it. */
  sentBack: number;
  putRight: number;
  brokenAgain: number;
  notKnown: number;
  /** Recorded, and no tool call came after to deliver them; not in `sentBack`. */
  undelivered: number;
  /** Not sent back, since the owner had ended the rule by then; in none of the counts above. */
  ruleEnded: number;
  /** Not sent back, since a record opened after the judgment covers it; in none of the counts above. */
  covered: number;
  /** Of all these, those only the line check found, so not in `count`. */
  foundOnlyByLineCheck: number;
}

/**
 * One agent broke one owner rule in the last day, as a turn judgment and its independent check
 * confirmed, or as the line check at a tool call found (ADR-0854). It clears once the last day
 * holds no break of that rule by that agent.
 */
export interface OwnerRuleViolatedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "owner_rule_violated";
  state: "observed";
  /** The agent, or null for turns of a session that no Lervo agent ran. */
  agentId: string | null;
  ruleId: string;
  /** Violations turn judgments confirmed in the last day; 0 when only the line check found any. */
  count: number;
  /** The first and newest of those violations, or of the line check's breaks when there are none. */
  firstAt: string;
  newestAt: string;
  /** The newest one's quote, at most 300 characters. */
  newestQuote: string;
  /**
   * ADR-0945: what both paths sent back: turns whose first `Stop` kept them open for it, and
   * breaks sent back at the next tool call. `putRight`, `brokenAgain`, and `notKnown` add up to
   * it; `notKnown` holds those no judgment has settled. The next-call part is `atNextCall`; while
   * that is null, these count held turns alone.
   */
  sentBack: number;
  putRight: number;
  brokenAgain: number;
  notKnown: number;
  /**
   * Held turns that broke the rule and whose entry, written before holds recorded their rules, does
   * not say for which one; not in `sentBack`, which is then a lower bound.
   */
  heldUnnamed: number;
  /**
   * Of `notKnown`, held turns whose correction no judgment will reach. One whose judgment did not
   * finish but confirmed the rule broken again is in `brokenAgain` alone.
   */
  correctionUnchecked: number;
  /** The part sent back at a tool call; null when its records could not be read, so unknown. */
  atNextCall: OwnerRuleNextCallSendBacksV1 | null;
  /**
   * ADR-0770: the rule fixes the conversation language, so its violations never hold a turn, and
   * all it sends back went at a tool call. Absent for other rules.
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

/** A turn that wrote on after a hold that was not the judgment's, and whose words none reached. */
export interface UncheckedLaterWordsV1 {
  at: string;
  agentId: string | null;
  /** The unchecked reason its second `Stop` or the resident left. */
  reason: string;
}

/**
 * What the report cannot say about how the rules were kept. Turns whose judgment has not
 * finished: still `unchecked`, to be judged by the session's next `Stop` or the knowledge
 * resident's next cycles; `unjudged` after a day, or at once when no transcript range names the
 * turn's words, never to be judged; or not recorded at all, because the record's lock was not free
 * in time. Also turns sent back whose correction no judgment reached: nothing judges that text
 * later. And send-backs no agent's item counts (ADR-0945).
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
  /** Turns of the last day another check held, whose words after it no judgment reached. */
  laterWordsUnchecked: number;
  /** The newest of them, at most 16, each with its reason. */
  laterWords: UncheckedLaterWordsV1[];
  /** Breaks recorded to send back at a tool call whose agent no turn names; null when unknown. */
  sendBacksUnattributed: number | null;
  /** Session send-back records that could not be read; null when none could be listed. */
  sendBackRecordsUnreadable: number | null;
  /**
   * The send-back database when it is no usable one: until that is put right no session of the
   * project is sent anything back at a tool call. Null otherwise, also when it is only unknown.
   */
  sendBackStoreUnusable: string | null;
  /** Whether a bound may have dropped send-backs of the last day; null when unknown. */
  sendBacksMayBeCut: boolean | null;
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
