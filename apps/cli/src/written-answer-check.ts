// ADR-1020: reviews what agents answered for breaks of written text, in a call that did not write
// it, and tells once more the breaks that no open work record holds any more. It starts after a hook has answered,
// beside the check of new commits, and calls a model only when an answer waits.
import type { OwnerRuleWrittenAnswerSubject } from "@lervo/repository-knowledge";
import {
  claimWrittenReviews,
  finishWrittenReview,
  postponedItemsDue,
  readWrittenRecord,
  reopenPostponed,
  reviewWrittenAnswer,
  SEND_BACK_LOCK_WAIT_MS,
  updateWrittenRecord,
  waitingWrittenReviews,
  withPostponedUnread,
  type ClaimedWrittenAnswer,
  type WrittenRecord,
} from "@lervo/repository-knowledge-runtime";

import { ownerRuleStandings, standingReadsWithin } from "./ended-owner-rules.js";
import { answerSources, checkoutText, placeSource, textAround } from "./written-answer-sources.js";
import { reviewedLinesNow, type ReviewedLinesLook } from "./written-branch-lines.js";
import {
  WRITTEN_CLAIM_EXPIRES_MS,
  WRITTEN_CLAIM_LOCK_WAIT_MS,
  writtenCheckAsk,
  type WrittenAskPorts,
  type WrittenCheckInput,
} from "./written-check-ask.js";
import { answeredRules, type AnsweredRule } from "./written-check-rules.js";
import { holdingRecords, type HoldingRecord } from "./written-work-records.js";

/** How long a review waits for the rules' state; no agent waits for it. */
const RULE_STANDING_WAIT_MS = 5_000;

export interface WrittenAnswerPorts extends WrittenAskPorts {
  lines: typeof reviewedLinesNow;
  rules: typeof answeredRules;
  standings(
    root: string,
    ruleIds: readonly string[],
  ): Promise<Awaited<ReturnType<typeof ownerRuleStandings>>>;
  records: typeof holdingRecords;
}

/** Every port but the provider call, which the hook entries pass in. */
export const writtenAnswerPorts: Omit<WrittenAnswerPorts, "openAsk"> = {
  lines: reviewedLinesNow,
  rules: answeredRules,
  standings: (root, ruleIds) =>
    ownerRuleStandings(root, ruleIds, standingReadsWithin(RULE_STANDING_WAIT_MS)),
  records: holdingRecords,
  now: () => new Date(),
  clock: () => performance.now(),
};

/** What an answer is reviewed against; null when its rule or its file cannot be read. */
async function subjectOf(
  item: ClaimedWrittenAnswer,
  rules: ReadonlyMap<string, AnsweredRule> | null,
  look: ReviewedLinesLook,
): Promise<OwnerRuleWrittenAnswerSubject | null> {
  const { root } = look;
  const rule = rules?.get(item.ruleId);
  const text =
    rule === undefined ? null : (look.revisionText(item) ?? (await checkoutText(root, item.path)));
  if (rules === null || rule === undefined || text === null) return null;
  const { path, quote, ruleWords, reason, lines, answer } = item;
  const sources = await answerSources(root, rule.documents, answer.see ?? []);
  const named = answer.rules ?? [];
  const written = look.writtenText(item);
  const { correctedIn } = answer;
  return {
    rule: rule.text,
    ...sources,
    otherRules: named.flatMap((ruleId) => {
      const other = rules.get(ruleId);
      return other === undefined ? [] : [{ ruleId, text: other.text }];
    }),
    notRead: [...sources.notRead, ...named.filter((ruleId) => !rules.has(ruleId))],
    place: {
      ...{ path, quote, ruleWords, reason },
      ...(lines === undefined ? {} : { linesThen: lines }),
      ...(correctedIn === undefined || written === null
        ? {}
        : { written: textAround(written, quote) }),
    },
    file: {
      ...placeSource(path, text, quote, written),
      ...(correctedIn === undefined
        ? {}
        : { inCommit: correctedIn, lineHistory: look.lineHistory(item) }),
      ...(correctedIn !== undefined && text === "" ? { absent: true } : {}),
    },
    answer: {
      kind: answer.kind,
      ...(answer.words === undefined ? {} : { words: answer.words }),
      ...(correctedIn === undefined ? {} : { correctedIn }),
    },
  };
}

/**
 * Tells once more the breaks whose work record is no longer open, or no longer there. Records that
 * cannot be read leave their breaks postponed and due, and the checkout's record says since when,
 * which the report counts until they were read or none of them is due.
 */
async function lookAtPostponed(
  { evidenceRoot, executionRoot }: WrittenCheckInput,
  ports: WrittenAnswerPorts,
  record: WrittenRecord,
): Promise<void> {
  const items = postponedItemsDue(record, ports.now());
  if (items.length === 0 && record.postponedUnreadSince === undefined) return;
  const states =
    items.length === 0
      ? new Map<string, HoldingRecord>()
      : await ports.records(evidenceRoot, items).catch(() => null);
  const open = new Set(items.filter((item) => states?.get(item) === "open"));
  await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      if (current === null) return { record: null, result: undefined };
      const next =
        states === null
          ? withPostponedUnread(current, ports.now())
          : reopenPostponed(current, { items, open }, ports.now());
      return { record: next === current ? null : next, result: undefined };
    },
    { waitMs: WRITTEN_CLAIM_LOCK_WAIT_MS },
  );
}

/** Reviews the answers that wait in `record`. */
async function reviewWaiting(
  input: WrittenCheckInput,
  ports: WrittenAnswerPorts,
  record: WrittenRecord,
): Promise<"nothing_waits" | "finished"> {
  const { evidenceRoot, executionRoot } = input;
  const waiting = waitingWrittenReviews(record, ports.now(), WRITTEN_CLAIM_EXPIRES_MS);
  if (waiting.length === 0) return "nothing_waits";
  const look = await ports.lines({ evidenceRoot, executionRoot }, waiting, record.outside);
  const claimed = await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      if (current === null) return { record: null, result: [] };
      const next = claimWrittenReviews(current, ports.now(), {
        expiresMs: WRITTEN_CLAIM_EXPIRES_MS,
        readable: (item) => ["present", "gone"].includes(look.presence(item)),
      });
      return { record: next.record, result: next.claimed };
    },
    { waitMs: WRITTEN_CLAIM_LOCK_WAIT_MS },
  );
  const standing = claimed.filter((item) => look.presence(item) === "present");
  const ruleIds = [...new Set(standing.map(({ ruleId }) => ruleId))];
  const [rules, stands] =
    standing.length === 0
      ? [null, null]
      : await Promise.all([
          ports.rules({ evidenceRoot, executionRoot: look.root }).catch(() => null),
          ports.standings(evidenceRoot, ruleIds).catch(() => null),
        ]);
  const subjects = await Promise.all(
    claimed.map(async (item) => ({
      item,
      ended: stands?.(item.ruleId) === "ended",
      subject: look.presence(item) === "present" ? await subjectOf(item, rules, look) : null,
    })),
  );
  const ask = subjects.some(({ subject, ended }) => subject !== null && !ended)
    ? writtenCheckAsk(input, ports)
    : null;
  await Promise.all(
    subjects.map(async ({ item, ended, subject }) => {
      let decision: Parameters<typeof finishWrittenReview>[2] = null;
      if (look.presence(item) === "gone") decision = "line_gone";
      else if (ended) decision = "rule_ended";
      else if (subject !== null && ask !== null)
        decision = await reviewWrittenAnswer(subject, ask).catch(() => null);
      await updateWrittenRecord(
        evidenceRoot,
        executionRoot,
        (current) => ({
          record: current && finishWrittenReview(current, item, decision, ports.now()),
          result: undefined,
        }),
        { waitMs: SEND_BACK_LOCK_WAIT_MS },
      );
    }),
  );
  return "finished";
}

/**
 * Looks at the checkout's postponed breaks and reviews its waiting answers. It throws when the
 * record cannot be read or stays locked; the next check then takes what is left. An answer whose
 * file cannot be read, here or on its branch, waits.
 */
export async function reviewWrittenAnswers(
  input: WrittenCheckInput,
  ports: WrittenAnswerPorts,
): Promise<"nothing_waits" | "finished"> {
  const record = await readWrittenRecord(input.evidenceRoot, input.executionRoot);
  if (record === null) return "nothing_waits";
  // A look whose result could not be kept fails the check, but only after the reviews ran.
  const [looked] = await Promise.allSettled([lookAtPostponed(input, ports, record)]);
  const reviewed = await reviewWaiting(input, ports, record);
  if (looked.status === "rejected") throw looked.reason;
  return reviewed;
}
