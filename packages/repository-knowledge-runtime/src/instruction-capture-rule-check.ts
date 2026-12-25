// ADR-0959: how the independent check judged a rule in force, kept in the rule's private source. It
// holds the owner's words, so it never leaves this Mac: no event, rule file, or export carries it.
import type {
  DurableInstructionCrossCheckVerdict,
  RuleComparison,
} from "@lervo/repository-knowledge";

import { MAXIMUM_PRIVATE_RECORD_BYTES } from "./instruction-capture-private-file.js";

/**
 * Why the check ran. `registered`: the rule's text was stored. `stated_again`: the rule
 * was stated again, in newer words or the same ones, and the text stayed. `sections_changed`: a document section it cites changed.
 */
export type RuleCheckOccasion = "registered" | "stated_again" | "sections_changed";

export interface RuleSourceCheck {
  occasion: RuleCheckOccasion;
  checkedAt: string;
  verdict: DurableInstructionCrossCheckVerdict["verdict"];
  reasonIds: string[];
  comparison: RuleComparison;
}

/** What to keep of a verdict; one without a comparison says so instead of saying nothing. */
export function ruleSourceCheck(
  occasion: RuleCheckOccasion,
  verdict: Pick<DurableInstructionCrossCheckVerdict, "verdict" | "reasonIds" | "comparison">,
  now: Date,
): RuleSourceCheck {
  return {
    occasion,
    checkedAt: now.toISOString(),
    verdict: verdict.verdict,
    reasonIds: [...verdict.reasonIds],
    comparison: verdict.comparison ?? { status: "unknown", reason: "comparison_missing" },
  };
}

/** The kept checks with this one, which takes the place of an older one of the same occasion. */
export function withRuleCheck(
  checks: readonly RuleSourceCheck[] | undefined,
  check: RuleSourceCheck,
): RuleSourceCheck[] {
  return [...(checks ?? []).filter(({ occasion }) => occasion !== check.occasion), check];
}

/** Whether a record can be read back: one past the bound reads as no record at all. */
export function fitsPrivateRecord(record: unknown): boolean {
  return Buffer.byteLength(`${JSON.stringify(record)}\n`) <= MAXIMUM_PRIVATE_RECORD_BYTES;
}

/**
 * The record within the read bound, giving up the oldest comparisons first. The owner's words
 * matter more than why the check agreed, and a comparison given up is kept as unknown.
 */
export function withinRecordBound<T extends { checks?: RuleSourceCheck[] }>(record: T): T {
  let bounded = record;
  for (let index = 0; index < (record.checks?.length ?? 0); index += 1) {
    if (fitsPrivateRecord(bounded)) return bounded;
    bounded = {
      ...bounded,
      checks: bounded.checks!.map((check, at) =>
        at === index
          ? { ...check, comparison: { status: "unknown", reason: "comparison_too_large" } }
          : check,
      ),
    };
  }
  return bounded;
}
