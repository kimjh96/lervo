// ADR-0968: a tool call delivers the breaks the check of a checkout's commits confirmed. The call is
// denied once for all of them, naming each rule, the file, and the line as far as the answer has room
// (ADR-1041), so the agent corrects the text while it still works on it; nothing waits for approval, and the same call runs when the agent makes it
// again. A line already gone, or whose rule the owner has ended, denies nothing and is marked so.
// At a turn's end each delivered break is looked at again, which says whether it was corrected; a
// turn's first end is held for one that still stands and of which nothing was said (ADR-1020), in
// every checkout where the session has breaks to follow (ADR-1123).
import {
  askWrittenBreaks,
  askableWrittenBreaks,
  followedWrittenBreaks,
  forgetWrittenCheckout,
  leaveOutWrittenBreaks,
  noteWrittenCheckout,
  readWrittenRecord,
  returnWrittenBreaks,
  settleWrittenBreaks,
  takeWrittenBreaks,
  untoldWrittenBreaks,
  updateWrittenRecord,
  withOutsideHead,
  writtenCheckoutsOf,
  WRITTEN_BREAKS_PER_ASK,
  type OutsideHead,
  type SendBackSession,
  type ToldWrittenBreak,
} from "@lervo/repository-knowledge-runtime";

import { ownerRuleStandings, standingReadsWithin } from "./ended-owner-rules.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import {
  uncheckedWrittenBreaks,
  unansweredBlock,
  writtenDenial,
  type AskedCheckout,
} from "./written-break-words.js";
import { toldLinesNow } from "./written-branch-lines.js";
import { writtenLinesNow, type WrittenCheckout } from "./written-checkout.js";

/** How long delivery, or a turn end's look, may take of its hook. */
const WRITTEN_SEND_BACK_BUDGET_MS = 500;
/**
 * How long a turn's first end may take to ask. A session's last turn has no later end to ask at, so
 * a cold process gets the time it needs; a checkout with nothing unanswered spends none of it.
 */
const WRITTEN_ASK_BUDGET_MS = 2_000;
const LOCK_WAIT_MS = 200;
/** What delivery waits for the rules' state; with the lock's wait it stays within the budget. */
const RULE_STANDING_WAIT_MS = 200;

/** Keeps what Git said of HEAD, so the next call does not ask it again. */
const keepSaid = ({ evidenceRoot, executionRoot }: WrittenCheckout, said: OutsideHead) =>
  updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      const kept = current && withOutsideHead(current, said);
      return { record: kept === current ? null : kept, result: undefined };
    },
    { waitMs: LOCK_WAIT_MS },
  );

/** Puts back what was told or asked in an answer nobody waits for any more. */
const takeBack = (
  { evidenceRoot, executionRoot }: WrittenCheckout,
  told: readonly ToldWrittenBreak[],
) =>
  updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => ({ record: current && returnWrittenBreaks(current, told), result: undefined }),
    { waitMs: LOCK_WAIT_MS },
  );

async function deliver(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  session: SendBackSession,
  now: Date,
  room: number,
  waiting: () => boolean,
): Promise<string | null> {
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  const undelivered = record === null ? [] : untoldWrittenBreaks(record);
  if (undelivered.length === 0) return null;
  const look = await writtenLinesNow(executionRoot, undelivered, record?.outside);
  const { said } = look;
  const here = undelivered.filter((item) => look.presence(item) !== "not_looked");
  if (here.length === 0) {
    if (said !== null) await keepSaid({ evidenceRoot, executionRoot }, said);
    return null;
  }
  const standing = await ownerRuleStandings(
    evidenceRoot,
    [...new Set(here.map(({ ruleId }) => ruleId))],
    standingReadsWithin(RULE_STANDING_WAIT_MS),
  );
  if (!waiting()) return null;
  // Noted before it is told, so a turn that ends elsewhere still looks here.
  await noteWrittenCheckout(evidenceRoot, session, executionRoot, { waitMs: LOCK_WAIT_MS });
  if (!waiting()) return null;
  const denied = await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      if (current === null || !waiting()) return { record: null, result: null };
      // A break recorded since the look is not looked at, and waits for the next call.
      const marked = takeWrittenBreaks(
        withOutsideHead(current, said),
        { ...look, ended: (ruleId) => standing(ruleId) === "ended" },
        now,
      );
      const { record: next, taken } = marked;
      if (taken.length === 0) return { record: next === current ? null : next, result: null };
      // What was marked no longer says why a break is told once more.
      const { text, leftOut } = writtenDenial(
        taken.map(({ before }) => before),
        standing,
        room,
      );
      return { record: leaveOutWrittenBreaks(next, leftOut), result: { taken, text } };
    },
    { waitMs: LOCK_WAIT_MS },
  );
  if (denied === null) return null;
  if (waiting()) return denied.text;
  await takeBack({ evidenceRoot, executionRoot }, denied.taken);
  return null;
}

/**
 * The reason that denies this call, in at most `room` characters where one break fits them, or
 * null, within delivery's share of the tool hook. Past its
 * share, or once the hook stops `answering`, the call runs and what was marked is taken back. Never
 * throws: a record that cannot be read delivers nothing, and the report counts it as unreadable.
 */
export function writtenSendBackWithinHook(
  checkout: WrittenCheckout,
  session: SendBackSession,
  now: Date,
  room: number,
  answering: () => boolean,
): Promise<string | null> {
  return withinTerminalDeadline(
    performance.now() + WRITTEN_SEND_BACK_BUDGET_MS,
    "written_send_back",
    (abandoned) => deliver(checkout, session, now, room, () => !abandoned.aborted && answering()),
  ).catch(() => null);
}

/** What a turn's end asks of one checkout, and how many more stand there. */
interface Asked extends AskedCheckout {
  readonly taken: readonly ToldWrittenBreak[];
  readonly more: number;
}

/** Asks about at most `most` breaks of one checkout; null when none of its breaks stands. */
async function askOne(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  now: Date,
  most: number,
  waiting: () => boolean,
): Promise<Asked | null> {
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  const open = record === null ? [] : askableWrittenBreaks(record);
  if (open.length === 0) return null;
  const look = await toldLinesNow({ evidenceRoot, executionRoot }, open, record?.outside);
  const here = open.filter((item) => look.presence(item) === "present");
  if (here.length === 0) return null;
  const standing = await ownerRuleStandings(
    evidenceRoot,
    [...new Set(here.map(({ ruleId }) => ruleId))],
    standingReadsWithin(RULE_STANDING_WAIT_MS),
  );
  if (!waiting()) return null;
  const { asked, more } = await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      if (current === null || !waiting()) return { record: null, result: { asked: [], more: 0 } };
      const { record: next, ...result } = askWrittenBreaks(
        withOutsideHead(current, look.said),
        { ...look, ended: (ruleId) => standing(ruleId) === "ended" },
        now,
        most,
      );
      return { record: next === current ? null : next, result };
    },
    { waitMs: LOCK_WAIT_MS },
  );
  if (asked.length + more === 0) return null;
  const breaks = asked.map(({ before }) => before);
  const { removed } = look;
  return { root: executionRoot, removed, breaks, standing, taken: asked, more };
}

/** The other checkouts in which the session has breaks to follow. */
const otherCheckouts = async (
  { evidenceRoot, executionRoot }: WrittenCheckout,
  session: SendBackSession,
): Promise<WrittenCheckout[]> =>
  (await writtenCheckoutsOf(evidenceRoot, session))
    .filter((root) => root !== executionRoot)
    .map((root) => ({ evidenceRoot, executionRoot: root }));

/** Asks in the turn's own checkout first, then in the others, for as many breaks as one end names. */
async function ask(
  checkout: WrittenCheckout,
  session: SendBackSession,
  now: Date,
  waiting: () => boolean,
): Promise<string | null> {
  const { evidenceRoot } = checkout;
  const asked: Asked[] = [];
  const takeAllBack = async () => {
    for (const { root, taken } of asked)
      await takeBack({ evidenceRoot, executionRoot: root }, taken);
  };
  let room = WRITTEN_BREAKS_PER_ASK;
  try {
    for (const each of [checkout, ...(await otherCheckouts(checkout, session))]) {
      const found = await askOne(each, now, room, waiting);
      if (found === null) continue;
      asked.push(found);
      room -= found.taken.length;
    }
  } catch (error) {
    // The end says that it could not check, and names none of them.
    await takeAllBack();
    throw error;
  }
  if (asked.length === 0) return null;
  if (!waiting()) {
    await takeAllBack();
    return null;
  }
  const more = asked.reduce((count, each) => count + each.more, 0);
  return unansweredBlock(checkout.executionRoot, asked, more);
}

/**
 * Why a turn's first end is held: the breaks that still stand and of which nothing was said, here and
 * in the other checkouts where the session has some; null for none. A look that did not finish, past its share or on a record it cannot read, holds the
 * end once and says so, and what it marked asked is taken back; the next turn's end looks again,
 * since a break without an answer stays one.
 */
export function unansweredBreaksAtStop(
  checkout: WrittenCheckout,
  session: SendBackSession,
  now: Date,
): Promise<string | null> {
  return withinTerminalDeadline(
    performance.now() + WRITTEN_ASK_BUDGET_MS,
    "written_send_back",
    (abandoned) => ask(checkout, session, now, () => !abandoned.aborted),
  ).catch(uncheckedWrittenBreaks);
}

/** Whether a checkout's record, as it reads now, holds no break to follow. */
async function nothingToFollow({ evidenceRoot, executionRoot }: WrittenCheckout): Promise<boolean> {
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  return record === null || followedWrittenBreaks(record).length === 0;
}

/** Settles one checkout's breaks, and says whether any is left to follow there. */
async function settleOne(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  turnGoesOn: boolean,
  now: Date,
): Promise<boolean> {
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  const followed = record === null ? [] : followedWrittenBreaks(record);
  if (followed.length === 0) return false;
  const look = await toldLinesNow({ evidenceRoot, executionRoot }, followed, record?.outside);
  return updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      if (current === null) return { record: null, result: false };
      const settled = settleWrittenBreaks(
        withOutsideHead(current, look.said),
        look,
        turnGoesOn,
        now,
      );
      const left = followedWrittenBreaks(settled).length > 0;
      return { record: settled === current ? null : settled, result: left };
    },
    { waitMs: LOCK_WAIT_MS },
  );
}

/** What a turn's end found of the session's breaks. */
export interface SettledAtStop {
  /** The checkouts besides the turn's own that still hold a break to follow. */
  readonly others: WrittenCheckout[];
  /** Why something was not looked at, or not kept; a later turn's end looks again. */
  readonly failures: unknown[];
}

/**
 * Looks at a turn's end whether the line of each break still stands, here and in the session's other
 * checkouts. `turnGoesOn`: this end was the turn's first, and may be held. Never throws: what could
 * not be looked at stays as it was, and is among the `failures`.
 */
export async function settleWrittenBreaksAtStop(
  checkout: WrittenCheckout,
  session: SendBackSession,
  turnGoesOn: boolean,
  now: Date,
): Promise<SettledAtStop> {
  const failures: unknown[] = [];
  const failed = (error: unknown) => void failures.push(error);
  const others = await otherCheckouts(checkout, session).catch((error: unknown) => {
    failed(error);
    return [];
  });
  const settle = async (each: WrittenCheckout): Promise<boolean> => {
    const left = await settleOne(each, turnGoesOn, now);
    if (!left)
      await forgetWrittenCheckout(each.evidenceRoot, session, each.executionRoot, {
        waitMs: LOCK_WAIT_MS,
        nothingLeft: () => nothingToFollow(each),
      });
    return left;
  };
  const following: WrittenCheckout[] = [];
  // One after another: they share one lock.
  for (const each of [checkout, ...others]) {
    const left = await withinTerminalDeadline(
      performance.now() + WRITTEN_SEND_BACK_BUDGET_MS,
      "written_send_back",
      () => settle(each),
    ).catch((error: unknown) => {
      failed(error);
      return true;
    });
    if (left && each !== checkout) following.push(each);
  }
  return { others: following, failures };
}
