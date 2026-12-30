// ADR-0968: a tool call delivers the breaks the check of a checkout's commits confirmed. The call is
// denied once for all of them, naming each rule, the file, and the line as far as the answer has room
// (ADR-1041), so the agent corrects the text while it still works on it; nothing waits for approval, and the same call runs when the agent makes it
// again. A line already gone, or whose rule the owner has ended, denies nothing and is marked so.
// At a turn's end each delivered break is looked at again, which says whether it was corrected; a
// turn's first end is held for one that still stands and of which nothing was said (ADR-1020).
import {
  askWrittenBreaks,
  followedWrittenBreaks,
  leaveOutWrittenBreaks,
  readWrittenRecord,
  returnWrittenBreaks,
  settleWrittenBreaks,
  takeWrittenBreaks,
  unansweredWrittenBreaks,
  untoldWrittenBreaks,
  updateWrittenRecord,
  withOutsideHead,
  type OutsideHead,
  type ToldWrittenBreak,
} from "@lervo/repository-knowledge-runtime";

import { ownerRuleStandings, standingReadsWithin } from "./ended-owner-rules.js";
import { hookWentOn, deliverWithin, type HookDelivery } from "./hook-delivery.js";
import { takeBackUntold } from "./hook-delivery-misses.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { TERMINAL_HOOK_LIMITS, type TerminalHookLimits } from "./terminal-hook-limits.js";
import { uncheckedWrittenBreaks, unansweredBlock, writtenDenial } from "./written-break-words.js";
import { toldLinesNow } from "./written-branch-lines.js";
import { writtenLinesNow } from "./written-checkout.js";

/** The checkout whose record is read, and where the record is kept. */
export interface WrittenCheckout {
  evidenceRoot: string;
  executionRoot: string;
}

/** Git did not say where a break's commit stands, so whether it is told here is unknown. */
class WrittenPlaceUnknownError extends Error {
  constructor() {
    super("Git did not say whether the checkout stands on a written break's commit.");
    this.name = "WrittenPlaceUnknownError";
  }
}

/**
 * Keeps what Git said of HEAD, so the next call does not ask it again. Where it cannot be kept, the
 * next call asks again, and nothing is left untold for it.
 */
const keepSaid = (
  { evidenceRoot, executionRoot }: WrittenCheckout,
  said: OutsideHead,
  waitMs: number,
) =>
  updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      const kept = current && withOutsideHead(current, said);
      return { record: kept === current ? null : kept, result: undefined };
    },
    { waitMs },
  ).catch(() => undefined);

/** Puts back what was told or asked in an answer nobody waits for any more. */
const takeBack = (
  { evidenceRoot, executionRoot }: WrittenCheckout,
  told: readonly ToldWrittenBreak[],
  at: Date,
  limits: TerminalHookLimits,
) =>
  takeBackUntold(
    evidenceRoot,
    "written_send_back",
    (waitMs) =>
      updateWrittenRecord(
        evidenceRoot,
        executionRoot,
        (current) => ({ record: current && returnWrittenBreaks(current, told), result: undefined }),
        { waitMs },
      ),
    { at, limits },
  );

/** How a delivery or a question goes on: its limits, and whether its hook still waits for it. */
interface WrittenRun {
  readonly limits: TerminalHookLimits;
  waiting(): boolean;
}

async function deliver(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  now: Date,
  room: number,
  { limits, waiting }: WrittenRun,
): Promise<string | null> {
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  const undelivered = record === null ? [] : untoldWrittenBreaks(record);
  if (undelivered.length === 0) return null;
  const look = await writtenLinesNow(executionRoot, undelivered, record?.outside);
  const { said } = look;
  const nothingHere = () => {
    if (look.gitSilent) throw new WrittenPlaceUnknownError();
    return null;
  };
  const here = undelivered.filter((item) => look.presence(item) !== "not_looked");
  if (here.length === 0) {
    if (said !== null) await keepSaid({ evidenceRoot, executionRoot }, said, limits.recordLock);
    return nothingHere();
  }
  const standing = await ownerRuleStandings(
    evidenceRoot,
    [...new Set(here.map(({ ruleId }) => ruleId))],
    standingReadsWithin(limits.ruleStanding),
  );
  if (!waiting()) throw hookWentOn();
  const denied = await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      if (!waiting()) throw hookWentOn();
      if (current === null) return { record: null, result: null };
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
    { waitMs: limits.recordLock },
  );
  if (denied === null) return nothingHere();
  if (waiting()) return denied.text;
  await takeBack({ evidenceRoot, executionRoot }, denied.taken, now, limits);
  throw hookWentOn();
}

/**
 * The reason that denies this call, in at most `room` characters where one break fits them, within
 * delivery's share of the tool hook. Past its share, or once the hook stops `answering`, the call
 * runs and what was marked is taken back. Never throws: a delivery that did not finish says why,
 * and the next call delivers what it left.
 */
export function writtenSendBackWithinHook(
  checkout: WrittenCheckout,
  now: Date,
  room: number,
  answering: () => boolean,
  limits: TerminalHookLimits = TERMINAL_HOOK_LIMITS,
): Promise<HookDelivery<string>> {
  return deliverWithin(
    {
      delivery: "written_send_back",
      work: "written_send_back",
      limitMs: limits.writtenSendBack,
    },
    (abandoned) =>
      deliver(checkout, now, room, { limits, waiting: () => !abandoned.aborted && answering() }),
  );
}

async function ask(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  now: Date,
  { limits, waiting }: WrittenRun,
): Promise<string | null> {
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  const open = record === null ? [] : unansweredWrittenBreaks(record);
  if (open.length === 0) return null;
  const look = await toldLinesNow(executionRoot, open, record?.outside);
  const here = open.filter((item) => look.presence(item) === "present");
  if (here.length === 0) return null;
  const standing = await ownerRuleStandings(
    evidenceRoot,
    [...new Set(here.map(({ ruleId }) => ruleId))],
    standingReadsWithin(limits.ruleStanding),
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
      );
      return { record: next === current ? null : next, result };
    },
    { waitMs: limits.recordLock },
  );
  if (asked.length === 0) return null;
  if (!waiting()) {
    await takeBack({ evidenceRoot, executionRoot }, asked, now, limits);
    return null;
  }
  return unansweredBlock(
    asked.map(({ told }) => told),
    more,
    standing,
  );
}

/**
 * Why a turn's first end is held: the told breaks that still stand and of which nothing was said;
 * null for none. A look that did not finish, past its share or on a record it cannot read, holds the
 * end once and says so, and what it marked asked is taken back; the next turn's end looks again,
 * since a break without an answer stays one.
 */
export function unansweredBreaksAtStop(
  checkout: WrittenCheckout,
  now: Date,
  limits: TerminalHookLimits = TERMINAL_HOOK_LIMITS,
): Promise<string | null> {
  return withinTerminalDeadline(
    performance.now() + limits.writtenAsk,
    "written_send_back",
    (abandoned) => ask(checkout, now, { limits, waiting: () => !abandoned.aborted }),
  ).catch(uncheckedWrittenBreaks);
}

/**
 * Looks at a turn's end whether each delivered break's line still stands. `turnGoesOn`: this end was
 * the turn's first, and may be held. Never throws: one that could not be looked at stays as it was,
 * for a later turn's end, and the answer says why.
 */
export function settleWrittenBreaksAtStop(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  turnGoesOn: boolean,
  now: Date,
  limits: TerminalHookLimits = TERMINAL_HOOK_LIMITS,
): Promise<HookDelivery<never>> {
  return deliverWithin<never>(
    { delivery: "written_settle", work: "written_send_back", limitMs: limits.writtenSendBack },
    async () => {
      const record = await readWrittenRecord(evidenceRoot, executionRoot);
      const followed = record === null ? [] : followedWrittenBreaks(record);
      if (followed.length === 0) return null;
      const look = await toldLinesNow(executionRoot, followed, record?.outside);
      await updateWrittenRecord(
        evidenceRoot,
        executionRoot,
        (current) => {
          const settled =
            current &&
            settleWrittenBreaks(withOutsideHead(current, look.said), look, turnGoesOn, now);
          return { record: settled === current ? null : settled, result: undefined };
        },
        { waitMs: limits.recordLock },
      );
      return null;
    },
  );
}
