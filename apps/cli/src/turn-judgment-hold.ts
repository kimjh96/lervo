// ADR-0738, "A violation is sent back in the same turn", and ADR-0753: what a first `Stop` holds
// its turn for. It holds for what it confirmed in its own turn, and for the session's violations
// no hold has reached: those a judgment recorded after their turn's `Stop` returned, such as the
// resident's of an earlier turn (ADR-0796), and those a turn wrote after it was held. The
// hold and its marks come from one write. ADR-0770: a break of the conversation language is
// counted and never held, since the message that broke it is already shown and a hold could only
// ask for it again; ADR-0852 treats a message that broke an agent's own instruction alike.
// ADR-0854: a break the session's send-back record already carries is never held either; it goes
// back once, at the session's next tool call. ADR-0955: a break of a rule the owner has ended is
// never held, and one whose rule's state could not be read is held and says so.
import { instructionBrokenByMessage } from "@lervo/repository-knowledge";
import type { RuleSendBackTurnPart, TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";

import type { OwnerRuleStanding } from "./ended-owner-rules.js";
import { turnJudgmentHoldText, type HeldTurnViolations } from "./turn-judgment-hold-text.js";

/** The session's turns whose violations no hold reached, taken by one hold, oldest first. */
const UNHELD_TURNS = 2;
/** An unheld violation whose turn is older than this is left as recorded. */
export const UNHELD_WITHIN_MS = 86_400_000;

type Violation = TurnJudgmentEntry["violations"][number];

/**
 * Where a violation was recorded: its turn's entry, the part of it, and the transcript it read.
 * A violation's own `at` says where in that transcript its words are.
 */
export interface ViolationPlace {
  turn: { key: string; part: RuleSendBackTurnPart };
  path: string | null;
}

/**
 * Whether a violation recorded at `place` is never held: a rule placed in `every_reply` that fixes
 * the conversation language (ADR-0770), a message that broke the agent's own instruction
 * (ADR-0852), a break the send-back record carries (ADR-0854), or a rule the owner has ended
 * (ADR-0955).
 */
export type CountedOnly = (
  violation: Pick<Violation, "ruleId" | "kind" | "at">,
  place: ViolationPlace,
) => boolean;

/**
 * A break by words already shown, which a hold could only ask for again: of a rule of `rules` that
 * fixes the conversation language, or of an agent's own instruction by a message (ADR-0852).
 */
export function neverHeld(
  rules: ReadonlyMap<string, { fixedLanguage?: string | undefined }>,
): CountedOnly {
  return (violation) =>
    rules.get(violation.ruleId)?.fixedLanguage !== undefined ||
    instructionBrokenByMessage(violation);
}

/** A violation either check names is never held. */
export const eitherOf =
  (one: CountedOnly, other: CountedOnly): CountedOnly =>
  (violation, place) =>
    one(violation, place) || other(violation, place);

/** The rules the owner has ended, as `CountedOnly`; one whose state is unknown is still held. */
export function endedRules(standing: (ruleId: string) => OwnerRuleStanding): CountedOnly {
  return ({ ruleId }) => standing(ruleId) === "ended";
}

const holdable = (violations: readonly Violation[], countedOnly: CountedOnly, at: ViolationPlace) =>
  violations.filter((violation) => !countedOnly(violation, at));

const ruleIdsOf = (violations: readonly Violation[]): string[] => [
  ...new Set(violations.map((violation) => violation.ruleId)),
];

/** Where an entry's own violations, or those after its hold, were recorded. */
export function violationPlace(
  entry: TurnJudgmentEntry,
  part: RuleSendBackTurnPart,
): ViolationPlace {
  const stretch = part === "turn" ? entry.transcript : (entry.afterHold?.transcript ?? null);
  return { turn: { key: entry.turnKey, part }, path: stretch?.path ?? null };
}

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
    turn:
      entry.held === true
        ? []
        : holdable(entry.violations, countedOnly, violationPlace(entry, "turn")),
    afterHold:
      entry.heldBy !== undefined || after === undefined || after.heldBy !== undefined
        ? []
        : holdable(after.violations, countedOnly, violationPlace(entry, "after_hold")),
  };
}

const hasUnheld = (entry: TurnJudgmentEntry, countedOnly: CountedOnly) => {
  const unheld = unheldViolations(entry, countedOnly);
  return unheld.turn.length > 0 || unheld.afterHold.length > 0;
};

/** Every owner rule `entries` record a violation of, before a hold and after one. */
export const violatedRuleIds = (entries: readonly TurnJudgmentEntry[]): string[] =>
  ruleIdsOf(entries.flatMap((item) => [...item.violations, ...(item.afterHold?.violations ?? [])]));

/**
 * The session's entries of the last day with a violation no hold reached, oldest first. The own
 * turn is not a candidate. Which of their rules are counted only is known once the rules are read,
 * so `unheldTurns` takes from these.
 */
export function unheldCandidates(
  record: readonly TurnJudgmentEntry[],
  turn: { turnKey: string; sessionDigest: string },
  now: Date,
): TurnJudgmentEntry[] {
  return record
    .filter(
      (item) =>
        item.sessionDigest === turn.sessionDigest &&
        item.turnKey !== turn.turnKey &&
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
 * both. An `afterHold` already there was the entry's own turn's, written before this hold; one still
 * `pending` is left to the `Stop` that judges it, whose result takes its place. Each mark says which rules the hold named (ADR-0945).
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
    ...(turn ? { held: true as const, heldBy: holder, heldFor: ruleIdsOf(unheld.turn) } : {}),
    ...(entry.afterHold !== undefined &&
    entry.afterHold.status !== "pending" &&
    entry.afterHold.heldBy === undefined &&
    (turn || unheld.afterHold.length > 0)
      ? {
          afterHold: {
            ...entry.afterHold,
            heldBy: holder,
            heldFor: ruleIdsOf(unheld.afterHold),
          },
        }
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
 * Records a first `Stop`'s judgment, with the unheld entries as read, in one write and returns its
 * hold, or null. An unheld entry is written only while the record holds the copy read before the
 * calls, so a judgment recorded meanwhile stays; the hold names and marks only what is written,
 * with the own entry.
 */
export async function recordAndHold(
  write: TurnJudgmentWrite,
  judged: {
    own: TurnJudgmentEntry;
    unheld: readonly TurnJudgmentEntry[];
    ruleText: HeldTurnViolations["ruleText"];
    standing: HeldTurnViolations["standing"];
    countedOnly: CountedOnly;
    hold: boolean;
  },
): Promise<string | null> {
  const { own, unheld, countedOnly, hold } = judged;
  const about = { ruleText: judged.ruleText, standing: judged.standing };
  // A counted violation is never held: a turn that broke only those is recorded with no hold.
  const ownNamed = (item: TurnJudgmentEntry) =>
    holdable(item.violations, countedOnly, violationPlace(item, "turn"));
  const named = (item: TurnJudgmentEntry): HeldTurnViolations[] => {
    if (item.turnKey === own.turnKey)
      return [{ earlierTurnEndedAt: null, violations: ownNamed(item), ...about }];
    const { turn, afterHold } = unheldViolations(item, countedOnly);
    return [
      { earlierTurnEndedAt: item.at, violations: turn, ...about },
      { earlierTurnEndedAt: item.at, afterHold: true, violations: afterHold, ...about },
    ];
  };
  const given: { reason: string | null } = { reason: null };
  const written = await write([...unheld, own], {
    readAs: unheld,
    shape: (taken) => {
      if (!hold) return taken;
      given.reason = turnJudgmentHoldText(taken.flatMap(named));
      if (given.reason === null) return taken;
      // The held turn's own entry is marked even when only earlier turns broke a rule, so its
      // second `Stop` finds it; each earlier entry the hold names records the turn that held it.
      return taken.map((item) =>
        item.turnKey === own.turnKey
          ? { ...item, held: true as const, heldFor: ruleIdsOf(ownNamed(item)) }
          : markUnheld(item, own.turnKey, countedOnly),
      );
    },
  });
  return written?.includes(own.turnKey) === true ? given.reason : null;
}
