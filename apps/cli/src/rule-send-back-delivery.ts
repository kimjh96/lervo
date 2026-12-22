// ADR-0854: a tool call delivers what the session's send-back record holds. Any judgment of the
// session's words, the line check's or a turn judgment's, may have confirmed a break of an owner
// rule after the words were shown. The first tool call after that is denied once, naming each
// rule, quoting it and the words; nothing waits for approval, and the same call runs when the
// agent makes it again. Work the agent gave out that asks for less than the owner's words
// (ADR-0883) goes back the same way, in the same one denial. A delivery marked as the hook stopped waiting is taken back, so the next
// call delivers it.
import { lstat } from "node:fs/promises";

import {
  hasNarrowerUndelivered,
  hasUndelivered,
  readSendBackRecord,
  returnNarrower,
  takeNarrower,
  takeUndelivered,
  updateSendBackRecord,
  type NarrowerAssignment,
  type RuleSendBack,
  type SendBackSession,
} from "@lervo/repository-knowledge-runtime";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";

/** How long delivery may take of the tool hook's budget; it runs beside the knowledge delivery. */
export const SEND_BACK_DELIVERY_BUDGET_MS = 500;
const LOCK_WAIT_MS = 200;

export interface SendBackDeliveryInput extends SendBackSession {
  evidenceRoot: string;
  transcriptPath: string;
  now: Date;
}

/** What one denial carries. */
interface Taken {
  sendBacks: RuleSendBack[];
  assignments: NarrowerAssignment[];
}

const NOTHING_TAKEN: Taken = { sendBacks: [], assignments: [] };

/**
 * Why the call is denied for broken rules. The words are already shown, so they stay as written; the denial asks
 * only that the agent keep each rule from here on, and says the call runs next.
 */
export function sendBackDenial(sendBacks: readonly RuleSendBack[]): string {
  const items = sendBacks.map(
    (item) => `Owner rule ${item.ruleId}: "${item.rule}" Your words: "${item.quote}".`,
  );
  return `Lervo (ADR-0854) denied this one call: words you already wrote break ${sendBacks.length === 1 ? "an owner rule" : `${sendBacks.length} owner rules`}. ${items.join(" ")} Those words are already shown and stay as they are. Keep these rules from here on. Then make this call as you meant to; it is not denied again for the same words.`;
}

/**
 * Why the call is denied for narrower assignments: the owner's words and what each leaves out. The
 * author corrects it or says why the owner's words do not ask for it; neither waits for approval.
 */
function narrowerAssignmentDenial(assignments: readonly NarrowerAssignment[]): string {
  const items = assignments.map(
    (item) =>
      `${item.itemId} "${item.title}": the owner said "${item.quote}" (${item.saidAt}). It leaves out: ${item.leftOut}`,
  );
  return `Lervo (ADR-0883) denied this one call: work you gave out asks for less than the owner's words. ${items.join(" ")} Give out what is left out as work of its own, or drop the assignment with \`lervo work drop <item-id>\` and assign it whole. If the owner's words do not ask for it, say why and go on. Nothing waits for approval: this call runs when you make it again, and is not denied again for the same assignment.`;
}

const denial = ({ sendBacks, assignments }: Taken): string =>
  [
    ...(sendBacks.length === 0 ? [] : [sendBackDenial(sendBacks)]),
    ...(assignments.length === 0 ? [] : [narrowerAssignmentDenial(assignments)]),
  ].join("\n\n");

async function deliver(
  input: SendBackDeliveryInput,
  waiting: () => boolean,
): Promise<string | null> {
  const session = { provider: input.provider, providerSessionId: input.providerSessionId };
  const record = await readSendBackRecord(input.evidenceRoot, session);
  if (!hasUndelivered(record) && !hasNarrowerUndelivered(record?.assignments)) return null;
  const stats = await lstat(input.transcriptPath).catch(() => null);
  if (!stats?.isFile() || !waiting()) return null;
  const taken = await updateSendBackRecord(
    input.evidenceRoot,
    session,
    (current) => {
      if (current === null || !waiting()) return { record: null, result: NOTHING_TAKEN };
      const rules = takeUndelivered(current, input.now, stats.size);
      const narrower =
        current.assignments === undefined ? null : takeNarrower(current.assignments, input.now);
      const result: Taken = { sendBacks: rules.taken, assignments: narrower?.taken ?? [] };
      if (result.sendBacks.length === 0 && result.assignments.length === 0)
        return { record: null, result };
      return {
        record: {
          ...rules.record,
          ...(narrower === null ? {} : { assignments: narrower.scopes }),
          updatedAt: input.now.toISOString(),
        },
        result,
      };
    },
    { waitMs: LOCK_WAIT_MS },
  );
  if (taken.sendBacks.length === 0 && taken.assignments.length === 0) return null;
  if (waiting()) return denial(taken);
  await takeBack(input, session, taken);
  return null;
}

/** Marks `taken` undelivered again where this hook's delivery still stands. */
async function takeBack(
  input: SendBackDeliveryInput,
  session: SendBackSession,
  taken: Taken,
): Promise<void> {
  const ours = new Map(taken.sendBacks.map((item) => [item.id, item.deliveredAt]));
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
      const assignments =
        current.assignments === undefined
          ? {}
          : { assignments: returnNarrower(current.assignments, taken.assignments) };
      return { record: { ...current, sendBacks, ...assignments }, result: undefined };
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
