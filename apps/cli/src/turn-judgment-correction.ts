// ADR-0738, "The second `Stop`": whether a held turn's correction was judged. A turn its first
// `Stop` sent back is shown put right only when a judgment of what it wrote after says so. When no
// judgment reached that text, the turn is named with the reason, never read as put right or as
// not put right (owner rule rule_71ba2fb394f82b0827829cd2).
import {
  TURN_JUDGMENT_PENDING_MS,
  type TurnJudgmentEntry,
  type TurnJudgmentUncheckedReason,
} from "@lervo/repository-knowledge-runtime";

/**
 * Why no judgment reached a held turn's correction: the reason its second `Stop` recorded, or
 * `after_hold_missed` when a later `Stop` of the session ended without recording any, or `unknown`
 * for an `afterHold` written without a reason, as the attention report reads an unchecked entry.
 */
export type UncheckedCorrectionReason =
  TurnJudgmentUncheckedReason | "after_hold_missed" | "unknown";

/**
 * Each held entry whose correction no judgment reached, with its reason. An entry without
 * `afterHold` counts only once a later turn of the same session first ended more than a handler's
 * life ago: that `Stop` is over, and nothing else judges what the held turn wrote after.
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
  const found = new Map<TurnJudgmentEntry, UncheckedCorrectionReason>();
  for (const entry of entries) {
    if (entry.held !== true) continue;
    if (entry.afterHold?.status === "unchecked")
      found.set(entry, entry.afterHold.reason ?? "unknown");
    else if (
      entry.afterHold === undefined &&
      (latestEnded.get(entry.sessionDigest) ?? -Infinity) > Date.parse(entry.at)
    )
      found.set(entry, "after_hold_missed");
  }
  return found;
}
