// ADR-0968: a tool call delivers the breaks the check of a checkout's commits confirmed. The call is
// denied once, naming each rule, the file, and the line, so the agent corrects the text while it
// still works on it; nothing waits for approval, and the same call runs when the agent makes it
// again. A line already gone, or whose rule the owner has ended, denies nothing and is marked so.
// At a turn's end each delivered break is looked at again, which says whether it was corrected; a
// turn's first end is held for one that still stands and of which nothing was said (ADR-1013).
import {
  askWrittenBreaks,
  followedWrittenBreaks,
  readWrittenRecord,
  returnWrittenBreaks,
  settleWrittenBreaks,
  takeWrittenBreaks,
  unansweredWrittenBreaks,
  untoldWrittenBreaks,
  updateWrittenRecord,
  withOutsideHead,
  type OutsideHead,
  type WrittenBreak,
} from "@lervo/repository-knowledge-runtime";

import {
  ownerRuleStandings,
  standingReadsWithin,
  type OwnerRuleStanding,
} from "./ended-owner-rules.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { brokenCount } from "./turn-subject-words.js";
import { WRITTEN_BREAK_WAYS, writtenBreakWords } from "./written-break-words.js";
import { writtenLinesNow } from "./written-checkout.js";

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

/** The checkout whose record is read, and where the record is kept. */
export interface WrittenCheckout {
  evidenceRoot: string;
  executionRoot: string;
}

/** Why the call is denied: what to correct, and how to answer for what is not corrected. */
function writtenDenial(
  breaks: readonly WrittenBreak[],
  standing: (ruleId: string) => OwnerRuleStanding,
): string {
  const items = breaks.map((item) => writtenBreakWords(item, standing(item.ruleId)));
  return `Lervo (ADR-0968) denied this one call: text committed in this checkout breaks ${brokenCount(breaks.map((item) => item.ruleId))}. ${items.join(" ")} ${WRITTEN_BREAK_WAYS} Do it now, in this turn. Then make this call as you meant to; it runs.`;
}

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

async function deliver(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  now: Date,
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
  const taken = await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      if (current === null || !waiting()) return { record: null, result: [] };
      // A break recorded since the look is not looked at, and waits for the next call.
      const marked = takeWrittenBreaks(
        withOutsideHead(current, said),
        { ...look, ended: (ruleId) => standing(ruleId) === "ended" },
        now,
      );
      return { record: marked.record === current ? null : marked.record, result: marked.taken };
    },
    { waitMs: LOCK_WAIT_MS },
  );
  if (taken.length === 0) return null;
  if (waiting())
    return writtenDenial(
      // What was marked no longer says why a break is told once more.
      taken.map(({ before }) => before),
      standing,
    );
  await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => ({
      record: current && returnWrittenBreaks(current, taken),
      result: undefined,
    }),
    { waitMs: LOCK_WAIT_MS },
  );
  return null;
}

/**
 * The reason that denies this call, or null, within delivery's share of the tool hook. Past its
 * share, or once the hook stops `answering`, the call runs and what was marked is taken back. Never
 * throws: a record that cannot be read delivers nothing, and the report counts it as unreadable.
 */
export function writtenSendBackWithinHook(
  checkout: WrittenCheckout,
  now: Date,
  answering: () => boolean,
): Promise<string | null> {
  return withinTerminalDeadline(
    performance.now() + WRITTEN_SEND_BACK_BUDGET_MS,
    "written_send_back",
    (abandoned) => deliver(checkout, now, () => !abandoned.aborted && answering()),
  ).catch(() => null);
}

/** What a held turn end asks: an answer for each told break that still stands. */
function unansweredBlock(
  asked: readonly WrittenBreak[],
  more: number,
  standing: (ruleId: string) => OwnerRuleStanding,
): string {
  const items = asked.map((item) => `- ${writtenBreakWords(item, standing(item.ruleId))}`);
  const rest = more === 0 ? [] : [`${more} more are asked about at a later turn's end.`];
  return [
    "Lervo (ADR-1013): these committed lines were sent back to this checkout as breaks of owner rules. They still stand, and nothing was said of them.",
    ...items,
    ...rest,
    WRITTEN_BREAK_WAYS,
  ].join("\n");
}

async function ask(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  now: Date,
  waiting: () => boolean,
): Promise<string | null> {
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  const open = record === null ? [] : unansweredWrittenBreaks(record);
  if (open.length === 0) return null;
  const look = await writtenLinesNow(executionRoot, open, record?.outside);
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
      );
      return { record: next === current ? null : next, result };
    },
    { waitMs: LOCK_WAIT_MS },
  );
  return asked.length === 0 ? null : unansweredBlock(asked, more, standing);
}

/**
 * Why a turn's first end is held: the told breaks that still stand and of which nothing was said;
 * null for none. Never throws: past its share the turn ends, and the next turn's end asks, since a
 * break without an answer stays one.
 */
export function unansweredBreaksAtStop(
  checkout: WrittenCheckout,
  now: Date,
): Promise<string | null> {
  return withinTerminalDeadline(
    performance.now() + WRITTEN_ASK_BUDGET_MS,
    "written_send_back",
    (abandoned) => ask(checkout, now, () => !abandoned.aborted),
  ).catch(() => null);
}

/**
 * Looks at a turn's end whether each delivered break's line still stands. `turnGoesOn`: this end was
 * the turn's first, and may be held. Never throws: one that could not be looked at stays as it was,
 * for a later turn's end.
 */
export function settleWrittenBreaksAtStop(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  turnGoesOn: boolean,
  now: Date,
): Promise<void> {
  return withinTerminalDeadline(
    performance.now() + WRITTEN_SEND_BACK_BUDGET_MS,
    "written_send_back",
    async () => {
      const record = await readWrittenRecord(evidenceRoot, executionRoot);
      const followed = record === null ? [] : followedWrittenBreaks(record);
      if (followed.length === 0) return;
      const look = await writtenLinesNow(executionRoot, followed, record?.outside);
      await updateWrittenRecord(
        evidenceRoot,
        executionRoot,
        (current) => {
          const settled =
            current &&
            settleWrittenBreaks(withOutsideHead(current, look.said), look, turnGoesOn, now);
          return { record: settled === current ? null : settled, result: undefined };
        },
        { waitMs: LOCK_WAIT_MS },
      );
    },
  ).catch(() => undefined);
}
