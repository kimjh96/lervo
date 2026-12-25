// ADR-0738, "The second `Stop`", as ADR-0764 changed it: what a judgment of what a held turn wrote
// after its hold says, on the holding turn's entry and on each earlier entry its hold named. The
// second `Stop` records it first; the knowledge resident judges it again while it is `unchecked`.
import type { TurnRangeJudgment } from "./owner-rule-turn-judge.js";
import {
  writeTurnJudgments,
  type TurnJudgmentAfterHold,
  type TurnJudgmentEntry,
  type TurnJudgmentViolation,
} from "./owner-rule-turn-judgments.js";

/** The rules `entry` was confirmed to break. */
export const violatedRuleIds = (entry: TurnJudgmentEntry): Set<string> =>
  new Set(entry.violations.map((violation) => violation.ruleId));

/**
 * The rules of what the hold of `holder` named in `entries`: an entry's violations when the hold
 * marked it, and those of its `afterHold` when the hold marked that (ADR-0753). The holding turn's
 * own `afterHold` speaks for an entry that already had one, so these are judged with its rules.
 */
export const heldRuleIds = (entries: readonly TurnJudgmentEntry[], holder: string): string[] => [
  ...new Set(
    entries.flatMap((entry) => [
      ...(entry.heldBy === holder ? violatedRuleIds(entry) : []),
      ...(entry.afterHold?.heldBy === holder
        ? entry.afterHold.violations.map((violation) => violation.ruleId)
        : []),
    ]),
  ),
];

/**
 * What a judgment of the stretch after the first `Stop` says about the rules `of` names, or every
 * rule it judged. As for a turn's own entry (`judgedTurnEntry`), a rule whose check did not finish
 * leaves the correction `unchecked` (`check_unfinished`) with the violations that were confirmed:
 * an unfinished check of a held rule never reads as the turn putting it right.
 */
export function afterHoldOf(
  result: TurnRangeJudgment,
  of?: ReadonlySet<string>,
): TurnJudgmentAfterHold {
  const { judgment } = result;
  if (judgment.status !== "judged")
    return { status: "unchecked", reason: judgment.reason, violations: [] };
  const named = (ruleId: string) => of === undefined || of.has(ruleId);
  const violations = judgment.violations.filter((violation) => named(violation.ruleId));
  return judgment.rules.some((rule) => rule.result === "unchecked" && named(rule.ruleId))
    ? { status: "unchecked", reason: "check_unfinished", violations }
    : { status: "judged", violations };
}

/**
 * The holding turn's own `afterHold` the knowledge resident can judge again: `unchecked`, with the
 * stretch its second `Stop` read and when that `Stop` ran. An `afterHold` written onto an entry
 * the hold named (`by`) records no stretch, and is judged with its holder's.
 */
export function correctionToJudge(
  entry: TurnJudgmentEntry,
): (TurnJudgmentAfterHold & Required<Pick<TurnJudgmentAfterHold, "transcript" | "at">>) | null {
  const after = entry.afterHold;
  return after?.status === "unchecked" && after.transcript !== undefined && after.at !== undefined
    ? { ...after, transcript: after.transcript, at: after.at }
    : null;
}

/** The entries the hold of `holder` named whose `afterHold` its second `Stop` wrote, still unchecked. */
export const namedCorrections = (
  entries: readonly TurnJudgmentEntry[],
  holder: string,
): TurnJudgmentEntry[] =>
  entries.filter(
    (entry) => entry.afterHold?.by === holder && entry.afterHold.status === "unchecked",
  );

const violationKey = (violation: TurnJudgmentViolation) =>
  `${violation.ruleId}\0${violation.kind}\0${violation.index}`;

/**
 * `previous` judged again into `next`. As for a turn judged again (`judgedTurnEntry`), a violation
 * an earlier judgment confirmed stays, and what `next` confirms is added once for each message or
 * action: every judgment of a correction reads the same stretch. What else `previous` records,
 * its stretch, its `heldBy`, and its `by`, stays.
 */
export function rejudgedAfterHold(
  previous: TurnJudgmentAfterHold,
  next: TurnJudgmentAfterHold,
): TurnJudgmentAfterHold {
  const { reason: _reason, ...base } = previous;
  const kept = new Set(previous.violations.map(violationKey));
  return {
    ...base,
    status: next.status,
    ...(next.reason === undefined ? {} : { reason: next.reason }),
    violations: [
      ...previous.violations,
      ...next.violations.filter((violation) => !kept.has(violationKey(violation))),
    ],
  };
}

/**
 * A correction the knowledge resident judged again, written onto the held turn's entry and every
 * entry whose `afterHold` its second `Stop` wrote, or onto none: each only as the resident read
 * it, so a `Stop` that changed one meanwhile leaves them all for a later cycle, and no entry reads
 * put right while another the same words speak for stays unchecked. Calls are counted on the held
 * turn's `afterHold`, as on a turn's entry: `deferred` when the host held a check back, so only a
 * judgment that ran (`judgeCalls` counts it) is recorded.
 */
export async function writeJudgedCorrection(
  root: string,
  run: {
    holder: TurnJudgmentEntry;
    named: readonly TurnJudgmentEntry[];
    result: TurnRangeJudgment;
    deferred: boolean;
    attempts: number;
    judgeCalls: number;
    finished: Date;
  },
): Promise<{
  status: "judged" | "deferred";
  turnKey: string;
  /** The held turn's entry as written, or null when nothing was written. */
  written: TurnJudgmentEntry | null;
}> {
  const { holder, named, finished } = run;
  const previous = holder.afterHold!;
  const updatedAt = finished.toISOString();
  const turnKey = holder.turnKey;
  const write = (written: readonly TurnJudgmentEntry[]) =>
    writeTurnJudgments(root, written, {
      now: finished,
      waitMs: 2_000,
      readAs: [holder, ...named],
      shape: (taken) => (taken.length === written.length ? taken : []),
    });
  if (run.deferred) {
    if (run.judgeCalls > (previous.residentJudgeCalls ?? 0))
      await write([
        { ...holder, updatedAt, afterHold: { ...previous, residentJudgeCalls: run.judgeCalls } },
      ]);
    return { status: "deferred", turnKey, written: null };
  }
  const own = rejudgedAfterHold(previous, afterHoldOf(run.result));
  const corrected: TurnJudgmentEntry = {
    ...holder,
    updatedAt,
    afterHold:
      own.status === "judged"
        ? own
        : { ...own, residentAttempts: run.attempts + 1, residentJudgeCalls: run.judgeCalls },
  };
  const written = await write([
    corrected,
    ...named.map((item) => ({
      ...item,
      updatedAt,
      afterHold: rejudgedAfterHold(item.afterHold!, afterHoldOf(run.result, violatedRuleIds(item))),
    })),
  ]);
  const recorded = written.length > 0 ? corrected : null;
  return written.length > 0 && own.status === "judged"
    ? { status: "judged", turnKey, written: recorded }
    : { status: "deferred", turnKey, written: recorded };
}
