// What a candidate that restates an owner rule keeps of the words it rests on (ADR-0938).

/** The most rules one candidate may say were checked: those a catalog gives the full text of. */
const MAXIMUM_CHECKED_LATER_RULES = 256;
const RULE_ID = /^rule_[a-f0-9]{24}$/u;

/**
 * ADR-0938: when the words of a restated rule were said, and what the check that agreed with it
 * knew of the owner's later words. The apply compares both again, because more can be said while
 * the candidate waits. It holds a time and rule IDs, never the words.
 */
export interface DurableInstructionRestatedWords {
  /** When the owner said the newest of the words; null when that is not known. */
  saidAt: string | null;
  /** The rules said after the words whose text the check was given. */
  checkedLater: string[];
}

export function validRestatedWords(words: DurableInstructionRestatedWords): boolean {
  return (
    words !== null &&
    typeof words === "object" &&
    Object.keys(words).sort().join() === "checkedLater,saidAt" &&
    (words.saidAt === null ||
      (typeof words.saidAt === "string" && !Number.isNaN(Date.parse(words.saidAt)))) &&
    Array.isArray(words.checkedLater) &&
    words.checkedLater.length <= MAXIMUM_CHECKED_LATER_RULES &&
    words.checkedLater.every((ruleId) => typeof ruleId === "string" && RULE_ID.test(ruleId)) &&
    new Set(words.checkedLater).size === words.checkedLater.length
  );
}
