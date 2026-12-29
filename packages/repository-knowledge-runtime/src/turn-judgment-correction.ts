// ADR-0738, "The second `Stop`": whether a held turn's correction was judged. A turn its first
// `Stop` sent back is shown put right only when a judgment of what it wrote after says so. When no
// judgment reached that text, the turn is named with the reason, never read as put right or as
// not put right (owner rule rule_71ba2fb394f82b0827829cd2).
import {
  TURN_JUDGMENT_PENDING_MS,
  type TurnJudgmentAfterHold,
  type TurnJudgmentUncheckedReason,
} from "./owner-rule-turn-judgment-entry.js";
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgments.js";

/**
 * Why no judgment reached a held turn's correction: the reason its second `Stop` recorded, or
 * `after_hold_missed` when a later `Stop` of the session ended without recording any, or `unknown`
 * for an `afterHold` written without a reason, as the attention report reads an unchecked entry.
 */
export type UncheckedCorrectionReason =
  TurnJudgmentUncheckedReason | "after_hold_missed" | "unknown";

/**
 * The `afterHold` that says whether a held entry's violations were put right, or undefined while
 * none does. It is the entry's own, unless a later turn held the entry after its own turn had
 * recorded one (ADR-0753): that `afterHold` was written before the hold, marked held by the same
 * turn, and the holding turn's own `afterHold` speaks for it. A holding turn the record no longer
 * holds leaves none.
 */
export function heldCorrection(
  entry: TurnJudgmentEntry,
  byTurn: ReadonlyMap<string, TurnJudgmentEntry>,
): TurnJudgmentAfterHold | undefined {
  return entry.heldBy !== undefined && entry.afterHold?.heldBy === entry.heldBy
    ? byTurn.get(entry.heldBy)?.afterHold
    : entry.afterHold;
}

/**
 * Whether `correction` says the rule was broken in what the turn wrote after the hold. A judgment
 * that did not finish keeps the breaks it confirmed, so it says this too.
 */
export const brokenAgainRule = (correction: TurnJudgmentAfterHold | undefined, ruleId: string) =>
  correction?.violations.some((violation) => violation.ruleId === ruleId) === true;

/** Whether `correction` says the rule was kept in what the turn wrote after the hold. */
export const correctedRule = (correction: TurnJudgmentAfterHold | undefined, ruleId: string) =>
  correction?.status === "judged" && !brokenAgainRule(correction, ruleId);

/**
 * The rules the turn of `entry` was sent back for (ADR-0945): those its hold named in it, or, when
 * the hold named only what earlier turns broke, those it named in their entries. An entry written
 * before holds recorded their rules names every rule it broke.
 */
export function sentBackRuleIds(
  entry: TurnJudgmentEntry,
  entries: readonly TurnJudgmentEntry[],
): string[] {
  const own = entry.heldFor ?? entry.violations.map((violation) => violation.ruleId);
  const named =
    own.length > 0
      ? own
      : entries.flatMap((other) => [
          ...(other.heldBy === entry.turnKey ? (other.heldFor ?? []) : []),
          ...(other.afterHold?.heldBy === entry.turnKey ? (other.afterHold.heldFor ?? []) : []),
        ]);
  return [...new Set(named)].sort();
}

/**
 * Each held entry whose correction no judgment reached, with its reason. An entry's `afterHold` is
 * written by the second `Stop` of the turn that held it: the turn its `heldBy` names, or its own.
 * Without one, it counts only once that `Stop` is over: a later turn of the session than the
 * holding turn first ended more than a handler's life ago, or the holding turn recorded its own
 * `afterHold` without this one. Nothing else judges what the holding turn wrote after. A holding
 * turn the record no longer holds leaves the entry's own end to go by.
 */
export function uncheckedCorrections(
  entries: readonly TurnJudgmentEntry[],
  now: Date,
): Map<TurnJudgmentEntry, UncheckedCorrectionReason> {
  const settledBefore = now.getTime() - TURN_JUDGMENT_PENDING_MS;
  const latestEnded = new Map<string, number>();
  for (const entry of entries) {
    const at = Date.parse(entry.at);
    if (at <= settledBefore && at > (latestEnded.get(entry.sessionDigest) ?? -Infinity))
      latestEnded.set(entry.sessionDigest, at);
  }
  const byTurn = new Map(entries.map((entry) => [entry.turnKey, entry]));
  const found = new Map<TurnJudgmentEntry, UncheckedCorrectionReason>();
  for (const entry of entries) {
    if (entry.held !== true) continue;
    const correction = heldCorrection(entry, byTurn);
    if (correction?.status === "unchecked") {
      found.set(entry, correction.reason ?? "unknown");
      continue;
    }
    if (correction !== undefined) continue;
    const holder = (entry.heldBy === undefined ? undefined : byTurn.get(entry.heldBy)) ?? entry;
    if (
      holder.afterHold !== undefined ||
      (latestEnded.get(holder.sessionDigest) ?? -Infinity) > Date.parse(holder.at)
    )
      found.set(entry, "after_hold_missed");
  }
  return found;
}

/**
 * Each other entry whose turn wrote on after its hold and whose words no judgment reached, with the
 * reason its second `Stop` or the resident left (ADR-1016). The judgment sent no such turn back:
 * another check held it, or its own hold named nothing of these words. So they are counted apart
 * from corrections, which would name rules the turn was never held for. An `afterHold` written with
 * its holder's (`by`) speaks for the holder's words, counted there.
 */
export function uncheckedLaterWords(
  entries: readonly TurnJudgmentEntry[],
  corrections: ReadonlyMap<TurnJudgmentEntry, UncheckedCorrectionReason>,
): Map<TurnJudgmentEntry, TurnJudgmentUncheckedReason | "unknown"> {
  return new Map(
    entries.flatMap((entry) => {
      const after = entry.afterHold;
      return after?.status === "unchecked" && after.by === undefined && !corrections.has(entry)
        ? [[entry, after.reason ?? "unknown"] as const]
        : [];
    }),
  );
}
