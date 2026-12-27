// ADR-0968 and ADR-1020: how a confirmed break is told to the agent and followed after. A tool call
// is denied for a new one, and for one to be told once more; a turn's end is held for a told one
// that still stands and that nothing was said of; every turn's end looks where each of them stands.
import {
  writtenBreakState,
  type WrittenBreak,
  type WrittenBreakState,
  type WrittenLinePresence,
} from "./owner-rule-written-break.js";
import type { WrittenRecord } from "./owner-rule-written-record.js";

/** The most breaks one denial carries; the rest go with the next call. */
const BREAKS_PER_DENIAL = 3;
/** The most breaks one turn's end asks about; the rest are asked about at a later one. */
const BREAKS_PER_ASK = 10;

const TOLD_BY_DENIAL: readonly WrittenBreakState[] = ["undelivered", "reopened"];
const ASKED_ABOUT: readonly WrittenBreakState[] = ["delivered", "unseen", "unanswered"];
const FOLLOWED: readonly WrittenBreakState[] = [
  ...ASKED_ABOUT,
  "postponed",
  "disputed",
  "reopened",
];

/** How the places of some breaks stand in the checkout now. */
export interface WrittenPlaces {
  presence(item: WrittenBreak): WrittenLinePresence;
  /** The whole lines that hold the quote, each as often as it stands; null when not read. */
  lines(item: WrittenBreak): string[] | null;
}

type Ended = (ruleId: string) => boolean;

/** A break as one denial told it, and as it was before. */
export interface ToldWrittenBreak {
  told: WrittenBreak;
  before: WrittenBreak;
}

const inState = (states: readonly WrittenBreakState[]) => (item: WrittenBreak) =>
  states.includes(writtenBreakState(item));

/** The breaks a tool call may still be denied for. */
export function untoldWrittenBreaks(record: WrittenRecord): WrittenBreak[] {
  return record.breaks.filter(inState(TOLD_BY_DENIAL));
}

/** The told breaks that nothing was said of. */
export function unansweredWrittenBreaks(record: WrittenRecord): WrittenBreak[] {
  return record.breaks.filter(inState(ASKED_ABOUT));
}

/** The told breaks whose end is not known yet. */
export function followedWrittenBreaks(record: WrittenRecord): WrittenBreak[] {
  return record.breaks.filter(inState(FOLLOWED));
}

/** The break as told now: what followed an earlier telling starts over. */
function toldNow(item: WrittenBreak, lines: string[] | null, at: string): WrittenBreak {
  const {
    lines: _lines,
    askedAt: _asked,
    turnEndedAt: _ended,
    unseenAt: _unseen,
    tellAgain: _again,
    ...rest
  } = item;
  return {
    ...rest,
    ...(item.deliveredAt === undefined ? { deliveredAt: at } : { toldAgainAt: at }),
    ...(lines === null ? {} : { lines }),
  };
}

/**
 * Takes the breaks one denial carries, oldest first. One whose line is already gone, or whose rule
 * the owner ended, is marked so and not told; one not looked at waits for a call that can look.
 */
export function takeWrittenBreaks(
  record: WrittenRecord,
  look: WrittenPlaces & { ended: Ended },
  now: Date,
): { record: WrittenRecord; taken: ToldWrittenBreak[] } {
  const at = now.toISOString();
  const taken: ToldWrittenBreak[] = [];
  let changed = false;
  const untold = new Set(untoldWrittenBreaks(record));
  const breaks = record.breaks.map((item) => {
    const found = untold.has(item) ? look.presence(item) : "not_looked";
    if (found === "not_looked") return item;
    let next: WrittenBreak | null = null;
    if (look.ended(item.ruleId)) next = { ...item, endedAt: at };
    else if (found === "gone") next = { ...item, goneAt: at };
    else if (taken.length < BREAKS_PER_DENIAL) {
      next = toldNow(item, look.lines(item), at);
      taken.push({ told: next, before: item });
    }
    changed ||= next !== null;
    return next ?? item;
  });
  return { record: changed ? { ...record, breaks, updatedAt: at } : record, taken };
}

/** Marks `taken` untold again: the hook that took them stopped waiting before its answer. */
export function returnWrittenBreaks(
  record: WrittenRecord,
  taken: readonly ToldWrittenBreak[],
): WrittenRecord {
  const ours = new Map(taken.map((item) => [item.told.id, item]));
  const breaks = record.breaks.map((item) => {
    const mine = ours.get(item.id);
    const untouched =
      mine !== undefined &&
      item.deliveredAt === mine.told.deliveredAt &&
      item.toldAgainAt === mine.told.toldAgainAt &&
      [item.turnEndedAt, item.goneAt, item.answer].every((value) => value === undefined);
    return untouched ? mine.before : item;
  });
  return { ...record, breaks };
}

/** Whether a line the agent was told of no longer reads as it did, or stands less often. */
function toldLineChanged(item: WrittenBreak, lines: readonly string[] | null): boolean {
  if (item.lines === undefined || lines === null) return false;
  const left = [...lines];
  return item.lines.some((line) => {
    const at = left.indexOf(line);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

/**
 * The told breaks a turn's end is held for: their lines stand as they were told, and nothing was
 * said of them. `more` counts those past what one turn's end asks about.
 */
export function askWrittenBreaks(
  record: WrittenRecord,
  look: WrittenPlaces & { ended: Ended },
  now: Date,
): { record: WrittenRecord; asked: WrittenBreak[]; more: number } {
  const at = now.toISOString();
  const asked: WrittenBreak[] = [];
  let more = 0;
  let changed = false;
  const open = new Set(unansweredWrittenBreaks(record));
  const breaks = record.breaks.map((item) => {
    if (!open.has(item) || look.presence(item) !== "present") return item;
    if (look.ended(item.ruleId)) {
      changed = true;
      return { ...item, endedAt: at };
    }
    if (toldLineChanged(item, look.lines(item))) return item;
    if (asked.length === BREAKS_PER_ASK) {
      more += 1;
      return item;
    }
    asked.push(item);
    if (item.askedAt !== undefined || item.turnEndedAt !== undefined) return item;
    changed = true;
    return { ...item, askedAt: at };
  });
  return { record: changed ? { ...record, breaks, updatedAt: at } : record, asked, more };
}

/** One followed break after a turn's end looked at its place. */
function settled(
  item: WrittenBreak,
  look: WrittenPlaces,
  turnGoesOn: boolean,
  at: string,
): WrittenBreak {
  const found = look.presence(item);
  if (found === "gone") {
    const { review: _review, tellAgain: _again, ...rest } = item;
    return { ...rest, turnEndedAt: item.turnEndedAt ?? at, goneAt: at };
  }
  if (found !== "present")
    return item.turnEndedAt === undefined && item.unseenAt === undefined
      ? { ...item, unseenAt: at }
      : item;
  if (inState(ASKED_ABOUT)(item) && toldLineChanged(item, look.lines(item)))
    return {
      ...item,
      turnEndedAt: item.turnEndedAt ?? at,
      answer: { kind: "changed", at },
      review: { state: "waiting", attempts: 0 },
    };
  // A turn held to ask about the break goes on; its next end says what became of it.
  return item.turnEndedAt !== undefined || (turnGoesOn && item.askedAt !== undefined)
    ? item
    : { ...item, turnEndedAt: at };
}

/**
 * What a turn's end finds of the told breaks. `turnGoesOn`: this end was the turn's first, so one
 * that was held for a break is not the end of the turn it was told in.
 */
export function settleWrittenBreaks(
  record: WrittenRecord,
  look: WrittenPlaces,
  turnGoesOn: boolean,
  now: Date,
): WrittenRecord {
  const at = now.toISOString();
  const followed = new Set(followedWrittenBreaks(record));
  const breaks = record.breaks.map((item) =>
    followed.has(item) ? settled(item, look, turnGoesOn, at) : item,
  );
  return breaks.some((item, index) => item !== record.breaks[index])
    ? { ...record, breaks, updatedAt: at }
    : record;
}
