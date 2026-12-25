// ADR-0968: a tool call delivers the breaks the check of a checkout's commits confirmed. The call is
// denied once, naming each rule, the file, and the line, so the agent corrects the text while it
// still works on it; nothing waits for approval, and the same call runs when the agent makes it
// again. A line already gone, or whose rule the owner has ended, denies nothing and is marked so.
// At a turn's end each delivered break is looked at again, which says whether it was corrected.
import {
  followedWrittenBreaks,
  readWrittenRecord,
  returnWrittenBreaks,
  settleWrittenBreaks,
  takeWrittenBreaks,
  undeliveredWrittenBreaks,
  updateWrittenRecord,
  type WrittenBreak,
} from "@lervo/repository-knowledge-runtime";

import {
  OWNER_RULE_MAY_HAVE_ENDED,
  ownerRuleStandings,
  standingReadsWithin,
  type OwnerRuleStanding,
} from "./ended-owner-rules.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { brokenCount, sentenceStart, subjectName } from "./turn-subject-words.js";
import { checkedOutBranch, writtenLinesNow } from "./written-checkout.js";

/** How long delivery, or a turn end's look, may take of its hook. */
const WRITTEN_SEND_BACK_BUDGET_MS = 500;
const LOCK_WAIT_MS = 200;
/** What delivery waits for the rules' state; with the lock's wait it stays within the budget. */
const RULE_STANDING_WAIT_MS = 200;
/** How much of a commit's hash names it to a reader. */
const SHORT_HASH = 9;

/** The checkout whose record is read, and where the record is kept. */
export interface WrittenCheckout {
  evidenceRoot: string;
  executionRoot: string;
}

/** Why the call is denied: what to correct, and that a wrong finding is left with the reason said. */
function writtenDenial(
  breaks: readonly WrittenBreak[],
  standing: (ruleId: string) => OwnerRuleStanding,
): string {
  const items = breaks.map(
    (item) =>
      `${sentenceStart(subjectName(item.ruleId))}: "${item.rule}"${standing(item.ruleId) === "unknown" ? ` ${OWNER_RULE_MAY_HAVE_ENDED}` : ""} In ${item.path}, commit ${item.commit.slice(0, SHORT_HASH)}: "${item.quote}". Why: ${item.reason}`,
  );
  return `Lervo (ADR-0968) denied this one call: text committed in this checkout breaks ${brokenCount(breaks.map((item) => item.ruleId))}. ${items.join(" ")} Correct it now, in this turn, wherever the same text stands, and commit the correction. If a line does not break its rule, leave it and say why in your answer. Then make this call as you meant to; it is not denied again for the same lines.`;
}

async function deliver(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  now: Date,
  waiting: () => boolean,
): Promise<string | null> {
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  const undelivered = record === null ? [] : undeliveredWrittenBreaks(record);
  if (undelivered.length === 0) return null;
  const branch = await checkedOutBranch(executionRoot);
  const here = undelivered.filter((item) => item.branch === branch);
  if (here.length === 0) return null;
  const ruleIds = [...new Set(here.map(({ ruleId }) => ruleId))];
  const [presence, standing] = await Promise.all([
    writtenLinesNow(executionRoot, branch, here),
    ownerRuleStandings(evidenceRoot, ruleIds, standingReadsWithin(RULE_STANDING_WAIT_MS)),
  ]);
  if (!waiting()) return null;
  const looked = new Set(here.map(({ id }) => id));
  const taken = await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      if (current === null || !waiting()) return { record: null, result: [] };
      // A break recorded since the look waits for the next call, which looks at its line first.
      const known = {
        ...current,
        breaks: current.breaks.filter(({ id }) => looked.has(id)),
      };
      const marked = takeWrittenBreaks(
        known,
        { branch, presence, ended: (ruleId) => standing(ruleId) === "ended" },
        now,
      );
      if (marked.record === known) return { record: null, result: [] };
      const byId = new Map(marked.record.breaks.map((item) => [item.id, item]));
      return {
        record: {
          ...marked.record,
          breaks: current.breaks.map((item) => byId.get(item.id) ?? item),
        },
        result: marked.taken,
      };
    },
    { waitMs: LOCK_WAIT_MS },
  );
  if (taken.length === 0) return null;
  if (waiting()) return writtenDenial(taken, standing);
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

/**
 * Looks at a turn's end whether each delivered break's line still stands. Never throws: one that
 * could not be looked at stays as it was, for a later turn's end.
 */
export function settleWrittenBreaksAtStop(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  now: Date,
): Promise<void> {
  return withinTerminalDeadline(
    performance.now() + WRITTEN_SEND_BACK_BUDGET_MS,
    "written_send_back",
    async () => {
      const record = await readWrittenRecord(evidenceRoot, executionRoot);
      const followed = record === null ? [] : followedWrittenBreaks(record);
      if (followed.length === 0) return;
      const branch = await checkedOutBranch(executionRoot);
      const presence = await writtenLinesNow(executionRoot, branch, followed);
      await updateWrittenRecord(
        evidenceRoot,
        executionRoot,
        (current) => {
          const settled = current && settleWrittenBreaks(current, presence, now);
          return { record: settled === current ? null : settled, result: undefined };
        },
        { waitMs: LOCK_WAIT_MS },
      );
    },
  ).catch(() => undefined);
}
