// ADR-0968, ADR-1020, ADR-1041, and ADR-1123: how a confirmed break is told to the agent and followed after.
// One tool call is denied for every new one, and for those to be told once more; a turn's end is held
// for one that still stands and that nothing was said of, told or not; every turn's end looks where
// each of them stands.
import {
  writtenBreakState,
  type WrittenBreak,
  type WrittenBreakState,
  type WrittenLinePresence,
} from "./owner-rule-written-break.js";
import type { WrittenRecord } from "./owner-rule-written-record.js";

/** The most breaks one turn's end asks about; the rest are asked about at a later one. */
export const WRITTEN_BREAKS_PER_ASK = 10;

const TOLD_BY_DENIAL: readonly WrittenBreakState[] = ["undelivered", "reopened"];
const ASKED_ABOUT: readonly WrittenBreakState[] = ["delivered", "unseen", "unanswered"];
const FOLLOWED: readonly WrittenBreakState[] = [
  ...TOLD_BY_DENIAL,
  ...ASKED_ABOUT,
  "postponed",
  "disputed",
];

/** How the places of some breaks stand in the checkout now. */
export interface WrittenPlaces {
  presence(item: WrittenBreak): WrittenLinePresence;
  /** The whole lines that hold the quote, each as often as it stands; null when not read. */
  lines(item: WrittenBreak): string[] | null;
}

type Ended = (ruleId: string) => boolean;

/** A break as a denied call or a held turn end told it, and as it was before. */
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

/**
 * The breaks a turn's end asks about: those told, and those no call was denied for yet. No call may
 * come any more in a checkout that stands on their commit.
 */
export function askableWrittenBreaks(record: WrittenRecord): WrittenBreak[] {
  return record.breaks.filter(inState([...TOLD_BY_DENIAL, ...ASKED_ABOUT]));
}

/** The breaks whose end is not known yet. */
export function followedWrittenBreaks(record: WrittenRecord): WrittenBreak[] {
  return record.breaks.filter(inState(FOLLOWED));
}

/** The break as told now: what followed an earlier telling starts over. */
function toldNow(item: WrittenBreak, lines: string[] | null, at: string): WrittenBreak {
  const {
    lines: _lines,
    leftOut: _leftOut,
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
 * Takes every break the checkout holds now for one denial, oldest first, so no later call is denied
 * for one of them. One whose line is already gone, or whose rule the owner ended, is marked so and
 * not told; one not looked at waits for a call that can look.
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
    changed = true;
    if (look.ended(item.ruleId)) return { ...item, endedAt: at };
    if (found === "gone") return { ...item, goneAt: at };
    const told = toldNow(item, look.lines(item), at);
    taken.push({ told, before: item });
    return told;
  });
  return { record: changed ? { ...record, breaks, updatedAt: at } : record, taken };
}

/** Marks the told breaks `ids` as ones the answer that told them only counted. */
export function leaveOutWrittenBreaks(
  record: WrittenRecord,
  ids: ReadonlySet<string>,
): WrittenRecord {
  if (ids.size === 0) return record;
  const breaks = record.breaks.map((item) =>
    ids.has(item.id) ? { ...item, leftOut: true as const } : item,
  );
  return { ...record, breaks };
}

/** Puts `taken` back as they were: the hook that told or asked stopped waiting before its answer. */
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
      item.askedAt === mine.told.askedAt &&
      item.turnEndedAt === mine.told.turnEndedAt &&
      [item.goneAt, item.answer].every((value) => value === undefined);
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
 * The breaks a turn's end is held for: their lines stand, and nothing was said of them. One no call
 * was denied for is told with it. `more` counts those past the `most` it asks about.
 */
export function askWrittenBreaks(
  record: WrittenRecord,
  look: WrittenPlaces & { ended: Ended },
  now: Date,
  most: number,
): { record: WrittenRecord; asked: ToldWrittenBreak[]; more: number } {
  const at = now.toISOString();
  const asked: ToldWrittenBreak[] = [];
  let more = 0;
  let changed = false;
  const open = new Set(askableWrittenBreaks(record));
  const untold = new Set(untoldWrittenBreaks(record));
  const breaks = record.breaks.map((item) => {
    if (!open.has(item) || look.presence(item) !== "present") return item;
    if (look.ended(item.ruleId)) {
      changed = true;
      return { ...item, endedAt: at };
    }
    if (!untold.has(item) && toldLineChanged(item, look.lines(item))) return item;
    if (asked.length === most) {
      more += 1;
      return item;
    }
    if (untold.has(item)) {
      const told = { ...toldNow(item, look.lines(item), at), askedAt: at };
      asked.push({ told, before: item });
      changed = true;
      return told;
    }
    const first = item.askedAt === undefined && item.turnEndedAt === undefined;
    // The question names it, so it is no longer one that was only counted.
    const { leftOut, ...named } = item;
    const told = first ? { ...named, askedAt: at } : leftOut === undefined ? item : named;
    asked.push({ told, before: item });
    changed ||= told !== item;
    return told;
  });
  return { record: changed ? { ...record, breaks, updatedAt: at } : record, asked, more };
}

/** What a checkout still owes an answer or a correction for. */
export interface OpenWrittenBreaks {
  /** Told, not seen gone or reworded, and nothing said of them. */
  open: WrittenBreak[];
  /** Told, and neither this checkout nor their branch says whether the line still stands. */
  elsewhere: number;
  /** Not told yet, here or elsewhere; a tool call tells them. */
  untold: number;
}

/** The breaks an agent can act on now. It marks nothing. */
export function openWrittenBreaks(
  record: WrittenRecord,
  look: WrittenPlaces & { ended: Ended },
): OpenWrittenBreaks {
  const told = unansweredWrittenBreaks(record).filter(({ ruleId }) => !look.ended(ruleId));
  return {
    open: told.filter(
      (item) =>
        ["present", "unknown"].includes(look.presence(item)) &&
        !toldLineChanged(item, look.lines(item)),
    ),
    elsewhere: told.filter((item) => look.presence(item) === "not_looked").length,
    untold: untoldWrittenBreaks(record).length,
  };
}

/** One followed break after a turn's end looked at its place. */
function settled(
  item: WrittenBreak,
  look: WrittenPlaces,
  turnGoesOn: boolean,
  at: string,
): WrittenBreak {
  const found = look.presence(item);
  // Nobody was told of it, so only its line says anything of it.
  if (inState(["undelivered"])(item)) return found === "gone" ? { ...item, goneAt: at } : item;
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
