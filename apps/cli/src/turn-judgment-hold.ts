// ADR-0738, "A violation is sent back in the same turn", and ADR-0753: what a first `Stop` holds
// its turn for. It holds for what it confirmed in its own turn and in the earlier unchecked turns
// it judged again, and for the session's violations no hold has reached: those a judgment
// recorded after their turn's `Stop` returned, and those a turn wrote after it was held. The
// hold and its marks come from one write. ADR-0770: a break of the conversation language is
// counted and never held, since the message that broke it is already shown and a hold could only
// ask for it again.
import type { TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";

import { turnJudgmentHoldText, type HeldTurnViolations } from "./turn-judgment-hold-text.js";
import type { TurnJudgmentJob } from "./turn-judgment-run.js";

/** The session's turns whose violations no hold reached, taken by one hold, oldest first. */
const UNHELD_TURNS = 2;
/** An unheld violation whose turn is older than this is left as recorded. */
export const UNHELD_WITHIN_MS = 86_400_000;

type Violation = TurnJudgmentEntry["violations"][number];

/**
 * Whether a rule's violations are counted only, never held (ADR-0770): a rule placed in
 * `every_reply` that fixes the conversation language.
 */
export type CountedOnly = (ruleId: string) => boolean;

/** The rules of `rules` that fix the conversation language, as `CountedOnly`. */
export function languageRules(
  rules: ReadonlyMap<string, { fixedLanguage?: string | undefined }>,
): CountedOnly {
  return (ruleId) => rules.get(ruleId)?.fixedLanguage !== undefined;
}

const holdable = (violations: readonly Violation[], countedOnly: CountedOnly) =>
  violations.filter((violation) => !countedOnly(violation.ruleId));

const sameViolation = (left: Violation, right: Violation) =>
  left.ruleId === right.ruleId &&
  left.kind === right.kind &&
  left.index === right.index &&
  left.quote === right.quote;

/**
 * What of an entry no hold reached: its own violations while it is not marked `held`, and what
 * its turn wrote after it was held while no later hold took that. What a holding turn wrote is
 * counted on its own entry, so an entry with `heldBy` has no unheld `afterHold`. A violation
 * `countedOnly` names is never unheld.
 */
export function unheldViolations(
  entry: TurnJudgmentEntry,
  countedOnly: CountedOnly,
): {
  turn: readonly Violation[];
  afterHold: readonly Violation[];
} {
  const after = entry.afterHold;
  return {
    turn: entry.held === true ? [] : holdable(entry.violations, countedOnly),
    afterHold:
      entry.heldBy !== undefined || after === undefined || after.heldBy !== undefined
        ? []
        : holdable(after.violations, countedOnly),
  };
}

const hasUnheld = (entry: TurnJudgmentEntry, countedOnly: CountedOnly) => {
  const unheld = unheldViolations(entry, countedOnly);
  return unheld.turn.length > 0 || unheld.afterHold.length > 0;
};

/**
 * The session's entries of the last day with a violation no hold reached, oldest first. Neither
 * the own turn nor an earlier turn judged again with it is a candidate. Which of their rules are
 * counted only is known once the rules are read, so `unheldTurns` takes from these.
 */
export function unheldCandidates(
  record: readonly TurnJudgmentEntry[],
  turn: { turnKey: string; sessionDigest: string },
  earlier: readonly TurnJudgmentEntry[],
  now: Date,
): TurnJudgmentEntry[] {
  return record
    .filter(
      (item) =>
        item.sessionDigest === turn.sessionDigest &&
        item.turnKey !== turn.turnKey &&
        !earlier.some((judged) => judged.turnKey === item.turnKey) &&
        now.getTime() - Date.parse(item.at) < UNHELD_WITHIN_MS &&
        hasUnheld(item, () => false),
    )
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
}

/** The candidates with a violation a hold may name, at most the two oldest. */
export function unheldTurns(
  candidates: readonly TurnJudgmentEntry[],
  countedOnly: CountedOnly,
): TurnJudgmentEntry[] {
  return candidates
    .filter((item) => hasUnheld(item, countedOnly))
    .slice(0, UNHELD_TURNS)
    .map((item) =>
      // Written back as the record stores it: an unchecked entry with no transcript range reads
      // as `unjudged`, which time alone makes and no writer writes. An entry with a violation
      // was never left `pending`, so `unjudged` here was `unchecked`.
      item.status === "unjudged" ? { ...item, status: "unchecked" as const } : item,
    );
}

/**
 * An unheld entry as a hold that names it writes it: marked `held` by the holding turn for its
 * own violations, and its `afterHold` marked held by it too, so that turn's correction speaks for
 * both. An `afterHold` already there was the entry's own turn's, written before this hold.
 */
function markUnheld(
  entry: TurnJudgmentEntry,
  holder: string,
  countedOnly: CountedOnly,
): TurnJudgmentEntry {
  const unheld = unheldViolations(entry, countedOnly);
  const turn = unheld.turn.length > 0;
  return {
    ...entry,
    ...(turn ? { held: true as const, heldBy: holder } : {}),
    ...(entry.afterHold !== undefined &&
    entry.afterHold.heldBy === undefined &&
    (turn || unheld.afterHold.length > 0)
      ? { afterHold: { ...entry.afterHold, heldBy: holder } }
      : {}),
  };
}

export type TurnJudgmentWrite = (
  entries: readonly TurnJudgmentEntry[],
  options: {
    readAs: readonly TurnJudgmentEntry[];
    shape: (taken: readonly TurnJudgmentEntry[]) => readonly TurnJudgmentEntry[];
  },
) => Promise<readonly string[] | null>;

/**
 * Records a first `Stop`'s judgments, with the unheld entries as read, in one write and returns
 * its hold, or null. An earlier or unheld entry is written only while the record holds the copy
 * read before the calls, so a judgment recorded meanwhile stays; the hold names and marks only
 * what is written, with the own entry.
 */
export async function recordAndHold(
  write: TurnJudgmentWrite,
  judged: {
    jobs: readonly TurnJudgmentJob[];
    entries: readonly TurnJudgmentEntry[];
    earlier: readonly TurnJudgmentEntry[];
    unheld: readonly TurnJudgmentEntry[];
    ruleText: HeldTurnViolations["ruleText"];
    countedOnly: CountedOnly;
    hold: boolean;
  },
): Promise<string | null> {
  const { jobs, entries, earlier, unheld, ruleText, countedOnly, hold } = judged;
  const own = entries.at(-1)!; // The turn this `Stop` ends is the last job.
  // An earlier turn already held for a violation is not held for it again, and a counted one is
  // never held: a turn that broke only those is recorded with no hold and no mark.
  const fresh = new Map(
    entries.map((item, at): [string, readonly Violation[]] => [
      item.turnKey,
      holdable(
        jobs[at]!.entry.held === true
          ? item.violations.filter(
              (violation) =>
                !jobs[at]!.entry.violations.some((held) => sameViolation(held, violation)),
            )
          : item.violations,
        countedOnly,
      ),
    ]),
  );
  const unheldKeys = new Set(unheld.map((item) => item.turnKey));
  const named = (item: TurnJudgmentEntry): HeldTurnViolations[] => {
    const endedAt = item.turnKey === own.turnKey ? null : item.at;
    if (!unheldKeys.has(item.turnKey))
      return [{ earlierTurnEndedAt: endedAt, violations: fresh.get(item.turnKey)!, ruleText }];
    const { turn, afterHold } = unheldViolations(item, countedOnly);
    return [
      { earlierTurnEndedAt: endedAt, violations: turn, ruleText },
      { earlierTurnEndedAt: endedAt, afterHold: true, violations: afterHold, ruleText },
    ];
  };
  const given: { reason: string | null } = { reason: null };
  const written = await write([...unheld, ...entries], {
    readAs: [...earlier, ...unheld],
    shape: (taken) => {
      if (!hold) return taken;
      given.reason = turnJudgmentHoldText(taken.flatMap(named));
      if (given.reason === null) return taken;
      // The held turn's own entry is marked even when only earlier turns broke a rule, so its
      // second `Stop` finds it; each earlier entry the hold names records the turn that held it.
      return taken.map((item) =>
        item.turnKey === own.turnKey
          ? { ...item, held: true as const }
          : unheldKeys.has(item.turnKey)
            ? markUnheld(item, own.turnKey, countedOnly)
            : fresh.get(item.turnKey)!.length > 0
              ? { ...item, held: true as const, heldBy: own.turnKey }
              : item,
      );
    },
  });
  return written?.includes(own.turnKey) === true ? given.reason : null;
}
