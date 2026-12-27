import type { TurnQueryRuns } from "./knowledge-query-answered.js";
import type { UntoldCheckout } from "./terminal-turn-changes.js";
import type { CodePathsUnknownReason } from "./turn-governance-edited-canon.js";

const HOUR_MS = 3_600_000;
/** The period the counts are for, and after which an unshown check is dropped. */
export const TURN_GOVERNANCE_WINDOW_MS = 7 * 24 * HOUR_MS;
/** Turns kept one by one; older ones are kept as the sums of their hour. */
const MAXIMUM_TURNS = 500;
/** Hours kept: the 169 the window can touch, and room for those a wrong clock stamped ahead. */
const MAXIMUM_HOURS = 8 * 24;

/**
 * One repository-changing turn: the changed paths canon names, the selected canon that governs them,
 * what it missed, and whether it queried (ADR-0852, section 5). A record without `namedCount` was
 * written by the ADR-0552 check, which counted every naming document as governing; it is kept until
 * newer turns push it out but no longer counted.
 */
export interface TurnGovernanceRecord {
  /** The prepared context event of the turn; a retried Stop for it records nothing new. */
  turnKey?: string;
  at: string;
  changedCount: number;
  namedCount?: number;
  governingCount: number;
  /** Sources proven missed; null when none is and some read is unknown, never 0. */
  missedCount: number | null;
  query?: TurnQueryRuns;
  /** ADR-0862: changed code paths, and those a canonical document names; absent before it. */
  codePathCount?: number;
  namedPathCount?: number;
  /** ADR-1023: why the two counts above are absent although the turn's changes were told. */
  codePathsUnknown?: CodePathsUnknownReason;
  /** Why the turn's changes in some of its checkouts are in none of these counts. */
  untold?: UntoldCheckout["reason"][];
}

/** The counts of the check (ADR-0852, section 5) over some turns, each with its unknowns apart. */
interface TurnGovernanceTally {
  /** Turns that changed a path canon names. */
  namedTurnCount: number;
  /** Of those, turns that ran no knowledge query, and turns whose query runs are unknown. */
  noQueryTurnCount: number;
  queryUnknownTurnCount: number;
  /** Turns whose changes selected canon governs and whose reads were observed, and those that missed it. */
  governedTurnCount: number;
  missedTurnCount: number;
  /** Turns whose changes selected canon governs but whose reads are unknown. */
  missedUnknownTurnCount: number;
  /**
   * ADR-0862: the changed code paths of the turns that counted them, and those canon names; a path
   * changed in two turns counts twice. Without such a turn both stay absent, never zero.
   */
  codePathCount?: number;
  namedPathCount?: number;
  /** ADR-1023: turns whose code paths could not be judged; absent when there is none. */
  codePathsUnknownTurnCount?: number;
  /** Turns with a checkout whose changes could not be told; absent when there is none. */
  untoldTurnCount?: number;
}

/** The sums of the turns that began in one hour and are no longer kept one by one. */
export interface TurnGovernanceHour extends TurnGovernanceTally {
  startedAt: string;
}

/** What the kept state holds of the turns' counts. */
export interface TurnGovernanceCounts {
  turns: TurnGovernanceRecord[];
  hours: TurnGovernanceHour[];
  /** No turn after this moment is missing from the counts; null before the first turn. */
  countedSince: string | null;
}

/** The seven-day counts of the check (ADR-0852, section 5). */
export interface TurnGovernanceSummary extends TurnGovernanceTally {
  /** When the counts began, present only when that is less than seven days ago. */
  countedSince?: string;
}

const NO_TURNS: TurnGovernanceTally = {
  namedTurnCount: 0,
  noQueryTurnCount: 0,
  queryUnknownTurnCount: 0,
  governedTurnCount: 0,
  missedTurnCount: 0,
  missedUnknownTurnCount: 0,
};

/** Counts only turns this check recorded; the ADR-0552 check's records count nothing. */
function tallyOf(turn: TurnGovernanceRecord): TurnGovernanceTally {
  const named = (turn.namedCount ?? 0) > 0;
  const governed = named && turn.governingCount > 0;
  const observed = governed && turn.missedCount !== null;
  return {
    namedTurnCount: Number(named),
    noQueryTurnCount: Number(named && turn.query === "none"),
    queryUnknownTurnCount: Number(named && turn.query === "unknown"),
    governedTurnCount: Number(observed),
    missedTurnCount: Number(observed && (turn.missedCount ?? 0) > 0),
    missedUnknownTurnCount: Number(governed && !observed),
    ...(turn.codePathCount === undefined || turn.namedPathCount === undefined
      ? {}
      : { codePathCount: turn.codePathCount, namedPathCount: turn.namedPathCount }),
    ...(turn.codePathsUnknown === undefined ? {} : { codePathsUnknownTurnCount: 1 }),
    ...((turn.untold ?? []).length === 0 ? {} : { untoldTurnCount: 1 }),
  };
}

function plus(left: TurnGovernanceTally, right: TurnGovernanceTally): TurnGovernanceTally {
  /** Absent on both sides stays absent, so a count nobody made never reads as zero. */
  const optional = (
    key: "codePathCount" | "namedPathCount" | "codePathsUnknownTurnCount" | "untoldTurnCount",
  ) =>
    left[key] === undefined && right[key] === undefined
      ? {}
      : { [key]: (left[key] ?? 0) + (right[key] ?? 0) };
  return {
    namedTurnCount: left.namedTurnCount + right.namedTurnCount,
    noQueryTurnCount: left.noQueryTurnCount + right.noQueryTurnCount,
    queryUnknownTurnCount: left.queryUnknownTurnCount + right.queryUnknownTurnCount,
    governedTurnCount: left.governedTurnCount + right.governedTurnCount,
    missedTurnCount: left.missedTurnCount + right.missedTurnCount,
    missedUnknownTurnCount: left.missedUnknownTurnCount + right.missedUnknownTurnCount,
    ...optional("codePathCount"),
    ...optional("namedPathCount"),
    ...optional("codePathsUnknownTurnCount"),
    ...optional("untoldTurnCount"),
  };
}

/** An hour the window's start falls in still counts whole, so the sums reach back at most an hour more. */
const hourReaches = (hour: TurnGovernanceHour, windowStart: number) =>
  Date.parse(hour.startedAt) + HOUR_MS > windowStart;

/**
 * The counts with one more turn. The turns past the bound are added to the sums of their hour, so a
 * busy week is counted whole while what each Stop reads and writes stays bounded. What is dropped
 * goes by count, not by the new turn's own time: a clock days ahead would drop the whole week.
 */
export function countTurn(
  previous: TurnGovernanceCounts | null,
  turn: TurnGovernanceRecord,
): TurnGovernanceCounts {
  const turns = [...(previous?.turns ?? []), turn];
  const hours = new Map((previous?.hours ?? []).map((hour) => [hour.startedAt, hour]));
  for (const folded of turns.slice(0, -MAXIMUM_TURNS)) {
    const startedAt = new Date(Math.floor(Date.parse(folded.at) / HOUR_MS) * HOUR_MS).toISOString();
    hours.set(startedAt, {
      startedAt,
      ...plus(hours.get(startedAt) ?? NO_TURNS, tallyOf(folded)),
    });
  }
  const inOrder = [...hours.values()].sort(
    (left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt),
  );
  const newestDropped = inOrder.slice(0, -MAXIMUM_HOURS).at(-1);
  const since = previous?.countedSince ?? turn.at;
  return {
    turns: turns.slice(-MAXIMUM_TURNS),
    hours: inOrder.slice(-MAXIMUM_HOURS),
    countedSince:
      newestDropped === undefined
        ? since
        : new Date(
            Math.max(Date.parse(since), Date.parse(newestDropped.startedAt) + HOUR_MS),
          ).toISOString(),
  };
}

/**
 * The moment the counts reach back to, as `now` sees it. One that a clock ahead stamped vouches for
 * nothing yet; the oldest turn or hour already past is then what is known.
 */
function reachesBackTo(counts: TurnGovernanceCounts, now: number): number | null {
  if (counts.countedSince === null) return null;
  const since = Date.parse(counts.countedSince);
  if (since <= now) return since;
  const past = [
    ...counts.hours.map((hour) => Date.parse(hour.startedAt)),
    ...counts.turns.map((turn) => Date.parse(turn.at)),
  ].filter((time) => time <= now);
  return past.length === 0 ? now : Math.min(...past);
}

export function turnGovernanceSummary(
  counts: TurnGovernanceCounts | null,
  now: Date,
): TurnGovernanceSummary | null {
  if (counts === null) return null;
  const windowStart = now.getTime() - TURN_GOVERNANCE_WINDOW_MS;
  const tally = [
    ...counts.hours.filter(
      (hour) => hourReaches(hour, windowStart) && Date.parse(hour.startedAt) <= now.getTime(),
    ),
    ...counts.turns
      .filter((turn) => Date.parse(turn.at) >= windowStart && Date.parse(turn.at) <= now.getTime())
      .map(tallyOf),
  ].reduce(plus, NO_TURNS);
  const since = reachesBackTo(counts, now.getTime());
  return {
    ...tally,
    ...(since !== null && since > windowStart
      ? { countedSince: new Date(since).toISOString() }
      : {}),
  };
}
