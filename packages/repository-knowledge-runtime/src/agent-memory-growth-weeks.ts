/**
 * ADR-0726 decision 4, as amended: the weeks of an agent's live memory, and how growth and level
 * are judged on them. Nothing here reads or writes; `agent-memory-growth` keeps the weeks in
 * `growth.json` and acts on the judgment.
 */
import { inOneOrder } from "@lervo/name-order-contract";

export const GROWING_WEEKS = 4;
/** The weeks a growing run is judged on: the run, and the week before it. */
const RUN = GROWING_WEEKS + 1;
/**
 * Weeks kept per agent: a run, and the week now under way beside it, so the run of the weeks that
 * ended can still be judged while the new week has barely begun.
 */
const WEEKS_KEPT = RUN + 1;
const DAY_MS = 86_400_000;

export interface WeekSize {
  /** The Monday the week starts on, UTC, as `YYYY-MM-DD`. */
  readonly week: string;
  readonly entries: number;
  readonly bytes: number;
}

/** An agent's kept weeks, and the most bytes of any earlier week, which have since been dropped. */
export interface WeekHistory {
  readonly weeks: readonly WeekSize[];
  readonly peak: number;
}

/** The Monday that starts `at`'s week, UTC. */
export function weekOf(at: Date): string {
  const day = (at.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()) - day * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * Whether the kept weeks, oldest first, end in `GROWING_WEEKS` back-to-back weeks that each held
 * more bytes than every week before it. A level memory goes up and down as texts are rewritten, and
 * by chance rises some weeks running, but stays under its own earlier peak; a way out that stopped
 * working makes every week a new peak. The run is judged only once a week before it held bytes, a
 * kept week or one in the peak: an agent's memory starts empty, and the weeks it first fills in
 * rise without being growth.
 */
export function grewEveryWeek({ weeks, peak }: WeekHistory): boolean {
  if (weeks.length < RUN) return false;
  const before = Math.max(peak, ...weeks.slice(0, -RUN).map((week) => week.bytes));
  if (before <= 0) return false;
  const run = weeks.slice(-RUN);
  if (run[1]!.bytes <= Math.max(before, run[0]!.bytes)) return false;
  return run.every(
    (week, at) =>
      at === 0 ||
      (Date.parse(week.week) - Date.parse(run[at - 1]!.week) === 7 * DAY_MS &&
        week.bytes > run[at - 1]!.bytes),
  );
}

/**
 * Whether the memory is level in `week`, the week now under way and the last one kept. A week just
 * begun holds about what the last one ended with, so it has not grown yet: while the weeks that
 * ended grew, up to the week right before it, the memory is not level. A run that ended before a
 * week no check sampled says nothing of the weeks since, so it does not hold the memory open.
 */
export function levelIn({ weeks, peak }: WeekHistory, week: string): boolean {
  if (grewEveryWeek({ weeks, peak })) return false;
  const ended = weeks.filter((kept) => kept.week < week);
  const last = ended.at(-1);
  return (
    last === undefined ||
    Date.parse(week) - Date.parse(last.week) !== 7 * DAY_MS ||
    !grewEveryWeek({ weeks: ended, peak })
  );
}

/**
 * Adds this week's size, replacing an earlier sample of the same week. A week that falls out of the
 * kept run leaves its bytes in the peak.
 */
export function withWeek(history: WeekHistory, size: WeekSize): WeekHistory {
  const all = [...history.weeks.filter((week) => week.week !== size.week), size].sort(
    (left, right) => inOneOrder(left.week, right.week),
  );
  return {
    weeks: all.slice(-WEEKS_KEPT),
    peak: Math.max(history.peak, ...all.slice(0, -WEEKS_KEPT).map((week) => week.bytes)),
  };
}
