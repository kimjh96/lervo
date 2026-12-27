// ADR-0738, "A violation is sent back in the same turn": the reason the first `Stop` gives when
// it keeps a turn open for confirmed violations. It names each broken rule by ID, gives its full
// text as delivered, and quotes what broke it. ADR-0770: it asks only for actions the turn left
// undone; the message it quotes is already shown, and `joinStopBlocks` says so once.
import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import type { TurnJudgmentViolation } from "@lervo/repository-knowledge-runtime";

import { OWNER_RULE_MAY_HAVE_ENDED, type OwnerRuleStanding } from "./ended-owner-rules.js";
import { sentenceStart, subjectKinds, subjectName } from "./turn-subject-words.js";

/** One turn's confirmed violations, with the full text of each rule they break. */
export interface HeldTurnViolations {
  /** Null for the turn this `Stop` ends; the time an earlier turn of the session ended otherwise. */
  earlierTurnEndedAt: string | null;
  /** The violations are in what the earlier turn wrote after it was held (ADR-0753). */
  afterHold?: true;
  violations: readonly TurnJudgmentViolation[];
  ruleText: ReadonlyMap<string, { readonly text: string }>;
  /** How each rule stands as the hold is written; one that could not be read is held and says so. */
  standing: (ruleId: string) => OwnerRuleStanding;
}

/** What the agent reads each kind of judged item called. */
const ITEM_NAMES: Record<TurnJudgmentViolation["kind"], string> = {
  message: "message",
  action: "action",
  record: "written work record",
};

function where(violation: TurnJudgmentViolation, turn: HeldTurnViolations): string {
  const item = `your ${ITEM_NAMES[violation.kind]} ${violation.index + 1}`;
  if (turn.earlierTurnEndedAt === null) return `${item} of this turn`;
  return turn.afterHold === true
    ? `${item} after the hold of an earlier turn that ended at ${turn.earlierTurnEndedAt}`
    : `${item} of an earlier turn that ended at ${turn.earlierTurnEndedAt}`;
}

export function turnJudgmentHoldText(turns: readonly HeldTurnViolations[]): string | null {
  const parts: string[] = [];
  for (const turn of turns) {
    const byRule = new Map<string, TurnJudgmentViolation[]>();
    for (const violation of turn.violations)
      byRule.set(violation.ruleId, [...(byRule.get(violation.ruleId) ?? []), violation]);
    for (const [ruleId, violations] of byRule) {
      const quotes = violations.map(
        (violation) => `- In ${where(violation, turn)}: "${violation.quote}"`,
      );
      parts.push(
        [
          turn.ruleText.get(ruleId)?.text ?? sentenceStart(subjectName(ruleId)),
          ...(turn.standing(ruleId) === "unknown" ? [OWNER_RULE_MAY_HAVE_ENDED] : []),
          "What broke it:",
          ...quotes,
        ].join("\n"),
      );
    }
  }
  if (parts.length === 0) return null;
  const promised = turns.some((turn) =>
    turn.violations.some((violation) => violation.ruleId === TURN_PROMISE_REQUIREMENT_ID),
  );
  const broke = subjectKinds(
    turns.flatMap((turn) => turn.violations.map((violation) => violation.ruleId)),
  );
  return [
    `Lervo kept this turn open once: an independent check confirmed that it broke ${broke} it was given.`,
    ...parts,
    ...(promised
      ? [
          "For each promise with no record: give the work a record with `lervo work assign --to <agent ID> --title <text> --done-when <text> --from <message-id>|none` (your own agent ID for your own work; another agent's also takes `--message <text>`, which it reads with the work) and name it with `lervo work next <item-id>`.",
        ]
      : []),
    "Put it right before you end by acting: do what the rule asks that the turn left undone, or give that work a record. Then end the turn; the next Stop lets it end.",
  ].join("\n\n");
}
