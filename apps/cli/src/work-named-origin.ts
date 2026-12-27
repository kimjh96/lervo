// Which of the owner's messages new work comes from (ADR-0993): the agent that gives the work names
// it, or says that it can name none. Nothing is copied from the record the turn or the work is for.
import type { WorkLedger } from "@lervo/repository-knowledge";
import {
  ownerWordsFrom,
  ownerWordsTo,
  type OwnerWordsReading,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { isMessage, itemOfMessage, messageOfItem } from "./owner-message-ids.js";
import {
  originNotKeptText,
  originNeededText,
  originUnreadText,
  type OriginChoice,
} from "./work-named-origin-text.js";

/** In `--from`: the agent can name no message of the owner's for the work. */
export const NO_ORIGIN = "none";

/** The most of the owner's newest messages to the agent a refusal offers. */
const OFFERED_NEWEST = 5;

export const isNamedOrigin = (value: string): boolean => value === NO_ORIGIN || isMessage(value);

/**
 * Whether the message has the owner's record, or a record near the work names it, so its kept words
 * need not be read. Only those records are read, never the whole ledger.
 */
const recorded = ({ ledger, near }: NamedOriginRequest, itemId: string): boolean =>
  ledger.records.get(itemId)?.requester.kind === "owner" ||
  near.some((nearId) => ledger.records.get(nearId)?.origin === itemId);

export interface NamedOriginRequest {
  readonly root: string;
  readonly ledger: WorkLedger;
  /** What `--from` says, undefined when the command has none. */
  readonly from: string | undefined;
  /** The agent that gives the work, whose messages from the owner a refusal offers. */
  readonly agentId: string;
  /** The records the command names or its turn is for, whose messages a refusal offers. */
  readonly near: readonly string[];
  readonly now: Date;
}

/**
 * The item ID of the owner's message the work comes from, or null for `none`. Without `--from`, and
 * for a message neither those records nor the kept words know, the command is refused.
 */
export async function namedOrigin(request: NamedOriginRequest): Promise<string | null> {
  const { root, from, now } = request;
  if (from === undefined)
    throw new CommandFailure("work_origin_needed", originNeededText(await choices(request)));
  if (from === NO_ORIGIN) return null;
  const itemId = itemOfMessage(from);
  if (recorded(request, itemId)) return itemId;
  const read = await ownerWordsFrom(root, { messageId: from, now }).catch(() => null);
  if (read !== null && !("missing" in read)) return itemId;
  throw read === null || read.unreadable > 0
    ? new CommandFailure("work_origin_unread", originUnreadText(from))
    : new CommandFailure("work_origin_unknown", originNotKeptText(from));
}

/** The messages a refusal offers, or null when the owner's kept words did not read. */
async function choices(request: NamedOriginRequest): Promise<readonly OriginChoice[] | null> {
  const { root, ledger, agentId, near, now } = request;
  try {
    const said = await ownerWordsTo(root, { agentId, through: now, now });
    const newest = said.turns.flatMap((turn) => choiceOf(turn, null)).slice(0, OFFERED_NEWEST);
    const offered = new Set(newest.map(({ message }) => message));
    const others: OriginChoice[] = [];
    for (const itemId of new Set(near)) {
      const origin = ledger.records.get(itemId)?.origin;
      const message = origin === undefined ? null : messageOfItem(origin);
      if (message === null || offered.has(message)) continue;
      offered.add(message);
      const read = await ownerWordsFrom(root, { messageId: message, now });
      const turn = "missing" in read ? undefined : read.turns[0];
      others.push(
        ...(turn === undefined
          ? [{ message, saidAt: null, words: null, record: itemId }]
          : choiceOf(turn, itemId)),
      );
    }
    return [...newest, ...others];
  } catch {
    return null;
  }
}

const choiceOf = (
  turn: OwnerWordsReading["turns"][number],
  record: string | null,
): OriginChoice[] =>
  turn.messageId === null
    ? []
    : [{ message: turn.messageId, saidAt: turn.saidAt, words: turn.words, record }];
