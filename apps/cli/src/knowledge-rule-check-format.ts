// ADR-0959: how the independent check judged a rule, as `lervo knowledge rules show` prints it.
import type { RuleCheckOccasion, RuleSourceCheck } from "@lervo/repository-knowledge-runtime";
import type {
  ComparedPair,
  ComparedWordsSource,
  RuleComparisonUnknownReason,
} from "@lervo/repository-knowledge";

const HEADING = "--- What the check compared (kept on this Mac only) ---";

const OCCASION: Record<RuleCheckOccasion, string> = {
  registered: "When this text was stored",
  stated_again: "When the owner said it again",
  sections_changed: "When a section it cites changed",
};

const SOURCE: Record<ComparedWordsSource, string> = {
  owner_words: "the owner's words",
  earlier_owner_words: "the owner's earlier words",
  answered_reply: "the reply the owner answered",
  cited_section: "the cited section",
  earlier_rule: "the earlier rule",
};

const UNKNOWN: Record<RuleComparisonUnknownReason, string> = {
  comparison_missing: "the check's answer carried no comparison",
  comparison_invalid: "the check's comparison could not be read",
  comparison_unverified: "the check quoted no text that it was given",
  comparison_too_large: "the comparison did not fit this rule's private record",
};

function pairLine({ words, ruleText, judgment }: ComparedPair): string {
  const said = words === null ? "no words" : `${SOURCE[words.source]} "${words.text}"`;
  const rule = ruleText === null ? "not in the rule" : `the rule "${ruleText}"`;
  return `- ${judgment}: ${said} / ${rule}`;
}

function checkLines(check: RuleSourceCheck): string[] {
  const reasons = check.reasonIds.length === 0 ? "" : ` (${check.reasonIds.join(", ")})`;
  const head = `${OCCASION[check.occasion]}, ${check.checkedAt.slice(0, 16).replace("T", " ")}Z: ${check.verdict}${reasons}`;
  const { comparison } = check;
  if (comparison.status === "unknown")
    return [head, `- unknown: ${UNKNOWN[comparison.reason]} (${comparison.reason})`];
  return [
    head,
    ...comparison.pairs.map(pairLine),
    ...comparison.uncomparedRuleText.map(
      (sentence) => `- unknown: the check compared nothing with the rule "${sentence}"`,
    ),
    ...(comparison.unverifiedPairs === 0
      ? []
      : [
          `- unknown: ${comparison.unverifiedPairs} of its comparisons quoted text that it was not given, or named no judgment, and are left out`,
        ]),
  ];
}

/** Each kept check with what it compared; a source kept before checks were says that is unknown. */
export function formatRuleChecks(checks: readonly RuleSourceCheck[] | undefined): string {
  const lines =
    checks === undefined || checks.length === 0
      ? ["Unknown: this rule was checked before Lervo kept what the check compared."]
      : checks.flatMap(checkLines);
  return `${[HEADING, ...lines].join("\n")}\n`;
}
