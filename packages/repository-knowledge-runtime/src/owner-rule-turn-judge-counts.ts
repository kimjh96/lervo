// What the turn judge answered over a day's turns, counted per judged subject: an owner rule, an
// agent's own instruction, or Lervo's own requirement. The day report shows each source apart.
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgments.js";

/** What the turn judge answered for a rule over the day's turns. */
export interface OwnerRuleTurnJudgeCounts {
  /** Turns that gave the rule to the judge. */
  given: number;
  /** Turns whose judgment decided the rule: kept, violated, or cleared by the check. */
  checked: number;
  kept: number;
  violated: number;
  cleared: number;
  not_judgeable: number;
  unchecked: number;
}

export const emptyTurnJudgeCounts = (): OwnerRuleTurnJudgeCounts => ({
  given: 0,
  checked: 0,
  kept: 0,
  violated: 0,
  cleared: 0,
  not_judgeable: 0,
  unchecked: 0,
});

/** The counts of every subject the entries record, by its ID. */
export function turnJudgeCounts(
  entries: readonly Pick<TurnJudgmentEntry, "rules">[],
): Map<string, OwnerRuleTurnJudgeCounts> {
  const counts = new Map<string, OwnerRuleTurnJudgeCounts>();
  for (const entry of entries)
    for (const { ruleId, result } of entry.rules) {
      const count = counts.get(ruleId) ?? emptyTurnJudgeCounts();
      count.given += 1;
      count[result] += 1;
      if (result === "kept" || result === "violated" || result === "cleared") count.checked += 1;
      counts.set(ruleId, count);
    }
  return counts;
}
