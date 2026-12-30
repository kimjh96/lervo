// ADR-0854: a tool call delivers what the session's send-back record holds. Any judgment of the
// session's words, the line check's or a turn judgment's, may have confirmed a break of an owner
// rule after the words were shown. The first tool call after that is denied once, naming each
// rule, quoting it and the words; nothing waits for approval, and the same call runs when the
// agent makes it again. A break of a rule the owner has ended since denies nothing and is marked so
// (ADR-0955), and a promise whose agent has a new record since waits until it is asked again
// (ADR-1118); a rule whose state could not be read is delivered, and the denial says so. A delivery
// marked as the hook stopped waiting is taken back, so the next call delivers it.
import { lstat } from "node:fs/promises";

import { messageText } from "@lervo/message-catalog";
import {
  awaitsDelivery,
  readSendBackRecord,
  takeUndelivered,
  undeliveredRuleIds,
  updateSendBackRecord,
  type PromiseStanding,
  type RuleSendBack,
  type SendBackSession,
} from "@lervo/repository-knowledge-runtime";

import {
  OWNER_RULE_MAY_HAVE_ENDED,
  ownerRuleStandings,
  standingReadsWithin,
  type OwnerRuleStanding,
} from "./ended-owner-rules.js";
import { promiseStandings } from "./promise-asked-again.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { brokenCount, sentenceStart, subjectName } from "./turn-subject-words.js";

/** How long delivery may take of the tool hook's budget; it runs beside the knowledge delivery. */
export const SEND_BACK_DELIVERY_BUDGET_MS = 500;
const LOCK_WAIT_MS = 200;
/**
 * What delivery waits for the rules' state, and beside it for the work changes a promise is asked
 * again for; with the lock's wait it stays within the budget.
 */
const RULE_STANDING_WAIT_MS = 200;

export interface SendBackDeliveryInput extends SendBackSession {
  evidenceRoot: string;
  transcriptPath: string;
  now: Date;
  /** Whether this call, once answered, starts the check a promise may wait for (ADR-1118). */
  asksPromises: boolean;
}

/**
 * Why the call is denied. The words are already shown, so they stay as written; the denial asks
 * only that the agent keep each rule from here on, and says the call runs next.
 */
export function sendBackDenial(
  sendBacks: readonly RuleSendBack[],
  standing: (ruleId: string) => OwnerRuleStanding,
  promise: (item: RuleSendBack) => PromiseStanding = () => ({ status: "as_judged" }),
): string {
  const items = sendBacks.map((item) => {
    const ended = standing(item.ruleId) === "unknown" ? ` ${OWNER_RULE_MAY_HAVE_ENDED}` : "";
    const asked = promise(item);
    const covered =
      asked.status === "unknown"
        ? ` ${messageText("ownerRules.promiseMayBeCovered", { code: asked.reason })}`
        : "";
    const words = (item.promise?.quotes ?? [item.quote]).map((quote) => `"${quote}"`).join(", ");
    return `${sentenceStart(subjectName(item.ruleId))}: "${item.rule}"${ended}${covered} Your words: ${words}.`;
  });
  return `Lervo (ADR-0854) denied this one call: words you already wrote break ${brokenCount(sendBacks.map((item) => item.ruleId))}. ${items.join(" ")} Those words are already shown and stay as they are. Keep these rules from here on. Then make this call as you meant to; it is not denied again for the same words.`;
}

async function deliver(
  input: SendBackDeliveryInput,
  waiting: () => boolean,
): Promise<string | null> {
  const session = { provider: input.provider, providerSessionId: input.providerSessionId };
  const record = await readSendBackRecord(input.evidenceRoot, session);
  const ruleIds = undeliveredRuleIds(record);
  if (ruleIds.length === 0) return null;
  const waiters = record!.sendBacks.filter(awaitsDelivery);
  const [stats, standing, promise] = await Promise.all([
    lstat(input.transcriptPath).catch(() => null),
    ownerRuleStandings(input.evidenceRoot, ruleIds, standingReadsWithin(RULE_STANDING_WAIT_MS)),
    promiseStandings(input.evidenceRoot, waiters, input.now, {
      withinMs: RULE_STANDING_WAIT_MS,
      canAsk: input.asksPromises,
    }),
  ]);
  if (!stats?.isFile() || !waiting()) return null;
  const taken = await updateSendBackRecord(
    input.evidenceRoot,
    session,
    (current) => {
      if (current === null || !waiting()) return { record: null, result: [] };
      const marked = takeUndelivered(
        current,
        input.now,
        stats.size,
        (ruleId) => standing(ruleId) === "ended",
        (item) => ["ask", "asking"].includes(promise(item).status),
      );
      return { record: marked.record === current ? null : marked.record, result: marked.taken };
    },
    { waitMs: LOCK_WAIT_MS },
  );
  if (taken.length === 0) return null;
  if (waiting()) return sendBackDenial(taken, standing, promise);
  await takeBack(input, session, taken);
  return null;
}

/** Marks `taken` undelivered again where this hook's delivery still stands. */
async function takeBack(
  input: SendBackDeliveryInput,
  session: SendBackSession,
  taken: readonly RuleSendBack[],
): Promise<void> {
  const ours = new Map(taken.map((item) => [item.id, item.deliveredAt]));
  await updateSendBackRecord(
    input.evidenceRoot,
    session,
    (current) => {
      if (current === null) return { record: null, result: undefined };
      const sendBacks = current.sendBacks.map((item) => {
        if (item.outcome !== "pending" || ours.get(item.id) !== item.deliveredAt) return item;
        const { deliveredAt: _at, deliveredOffset: _offset, ...undelivered } = item;
        return undelivered;
      });
      return { record: { ...current, sendBacks }, result: undefined };
    },
    { waitMs: LOCK_WAIT_MS },
  ).catch(() => undefined);
}

/**
 * The reason that denies this call, or null, within delivery's share of the tool hook. Past its
 * share, or once the hook stops `answering`, the call runs and what was marked is taken back; work
 * past it is reported abandoned as `send_back`. Never throws: a record that cannot be read
 * delivers nothing, and the turn's `Stop` still judges its words.
 */
export function sendBackWithinHook(
  input: SendBackDeliveryInput,
  answering: () => boolean,
): Promise<string | null> {
  return withinTerminalDeadline(
    performance.now() + SEND_BACK_DELIVERY_BUDGET_MS,
    "send_back",
    (abandoned) => deliver(input, () => !abandoned.aborted && answering()),
  ).catch(() => null);
}
