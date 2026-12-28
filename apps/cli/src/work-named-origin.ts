// Which of the owner's messages new work comes from (ADR-0993): the agent that gives the work names
// it, or says, once it has seen the messages near the work, that it can name none (ADR-1057).
// Nothing is copied from the record the turn or the work is for.
import { sha256, type WorkLedger, type WorkRecord } from "@lervo/repository-knowledge";
import {
  ownerWordsFrom,
  ownerWordsTo,
  type OwnerWordsReading,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { isMessage, itemOfMessage, messageOfItem } from "./owner-message-ids.js";
import {
  notShownText,
  originNotKeptText,
  originNeededText,
  originUnreadText,
  originUnseenText,
  type NearbyMessages,
  type OriginChoice,
  type UnknownOrigin,
} from "./work-named-origin-text.js";

/** In `--from`: the agent can name no message of the owner's for the work. */
const NO_ORIGIN = "none";

/** How many hexadecimal digits after `none:` say which list of messages the agent was shown. */
const SHOWN_DIGITS = 8;

/** `none`, alone or with the digits of the list a refusal showed the agent (ADR-1057). */
const NO_ORIGIN_FORM = new RegExp(`^${NO_ORIGIN}(?::[0-9a-f]{${SHOWN_DIGITS}})?$`, "u");

/** Stands in the digits for the kept messages that did not read, which the refusal said. */
const NOT_ALL_READ = "not all read";

/** The most of the owner's newest messages to the agent a refusal offers. */
const OFFERED_NEWEST = 5;

/** The most records read up from one record near the work to find the message it comes from. */
const CLIMBED_RECORDS = 16;

export const isNamedOrigin = (value: string): boolean =>
  NO_ORIGIN_FORM.test(value) || isMessage(value);

/** A record that names the owner's message it comes from, as read from a record near the work. */
interface OriginSource {
  readonly record: WorkRecord;
  readonly origin: string;
  /** The record straight below that led to it, or null when it is the near record itself. */
  readonly step: WorkRecord | null;
}

/**
 * The record itself, or the nearest one above it by parent and reviewed record, that names the
 * owner's message it comes from; null when none within the bound does.
 */
function nearestWithOrigin(ledger: WorkLedger, nearId: string): OriginSource | null {
  // A map is walked in the order its keys came, also those added on the way.
  const climbed = new Map<string, WorkRecord | null>([[nearId, null]]);
  for (const [itemId, step] of climbed) {
    const record = ledger.records.get(itemId);
    if (record === undefined) continue;
    if (record.origin !== undefined) return { record, origin: record.origin, step };
    for (const above of [record.parentId, record.reviews])
      if (above !== null && !climbed.has(above) && climbed.size < CLIMBED_RECORDS)
        climbed.set(above, record);
  }
  return null;
}

/**
 * Whether the origin the record names now is also the one its step came from. The owner's record
 * names the newest message that joined it, which may have been said after the step was made.
 */
const namedForStep = ({ record, origin, step }: OriginSource): boolean =>
  step === null || record.requester.kind !== "owner" || origin === record.itemId;

/**
 * Whether the message has the owner's record, or a record near the work leads to it, so its kept
 * words need not be read. Only those records are read, never the whole ledger.
 */
const recorded = ({ ledger, near }: NamedOriginRequest, itemId: string): boolean =>
  ledger.records.get(itemId)?.requester.kind === "owner" ||
  near.some((nearId) => {
    const source = nearestWithOrigin(ledger, nearId);
    return source?.origin === itemId && namedForStep(source);
  });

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

export interface NamedOrigin {
  /** The item ID of the owner's message the work comes from, or null for none. */
  readonly origin: string | null;
  /** What the giver is told beside its answer, or "" for nothing. */
  readonly note: string;
}

/**
 * What new work comes from. Without `--from`, for `none` before the messages near the work were
 * shown, and for a message neither those records nor the kept words know, the command is refused.
 */
export async function namedOrigin(request: NamedOriginRequest): Promise<NamedOrigin> {
  const { root, from, now } = request;
  if (from === undefined) {
    const nearby = await nearbyMessages(request);
    throw new CommandFailure("work_origin_needed", originNeededText(nearby, noneFor(nearby)));
  }
  if (NO_ORIGIN_FORM.test(from)) return noOrigin(from, await nearbyMessages(request));
  const itemId = itemOfMessage(from);
  const named = { origin: itemId, note: "" };
  if (recorded(request, itemId)) return named;
  const read = await ownerWordsFrom(root, { messageId: from, now }).catch(() => null);
  if (read !== null && !("missing" in read)) return named;
  const nearby = await nearbyMessages(request);
  throw read === null || read.unreadable > 0
    ? new CommandFailure("work_origin_unread", originUnreadText(from, nearby, noneFor(nearby)))
    : new CommandFailure("work_origin_unknown", originNotKeptText(from, nearby, noneFor(nearby)));
}

/**
 * `none` is taken once the agent was shown the messages near the work, and told when kept messages
 * did not read. Only when all read and none is near the work is there nothing to show.
 */
function noOrigin(from: string, nearby: NearbyMessages): NamedOrigin {
  if (from !== noneFor(nearby) && !nothingToShow(nearby))
    throw new CommandFailure("work_origin_unseen", originUnseenText(nearby, noneFor(nearby)));
  return { origin: null, note: notShownText(nearby) };
}

const nothingToShow = ({ choices, unread }: NearbyMessages): boolean =>
  choices.length === 0 && !unread;

/**
 * The `none` that is taken for these messages. Its digits come from their numbers and from whether
 * all kept messages read, so Lervo keeps nothing of what it showed, and what changed is shown again.
 */
function noneFor(nearby: NearbyMessages): string {
  if (nothingToShow(nearby)) return NO_ORIGIN;
  const shown = nearby.choices.map(({ message }) => message);
  if (nearby.unread) shown.push(NOT_ALL_READ);
  const digits = sha256(shown.join("\n")).replace(/^sha256:/u, "");
  return `${NO_ORIGIN}:${digits.slice(0, SHOWN_DIGITS)}`;
}

/** The messages a refusal offers. */
async function nearbyMessages(request: NamedOriginRequest): Promise<NearbyMessages> {
  const { root, ledger, agentId, near, now } = request;
  try {
    const said = await ownerWordsTo(root, { agentId, through: now, now });
    const choices = said.turns
      .flatMap((turn) => choiceOf(turn, { record: null, step: null }))
      .slice(0, OFFERED_NEWEST);
    const unknown: UnknownOrigin[] = [];
    const isListed = (message: string) => choices.some((choice) => choice.message === message);
    for (const nearId of new Set(near)) {
      const source = nearestWithOrigin(ledger, nearId);
      if (source === null) continue;
      if (namedForStep(source) && isListed(messageOfItem(source.origin))) continue;
      const found = await messageBehind(request, source);
      if ("message" in found) {
        if (!isListed(found.message)) choices.push(found);
      } else if (!unknown.some(({ step }) => step === found.step)) unknown.push(found);
    }
    return { choices, unknown, unread: said.unreadable > 0 };
  } catch {
    return { choices: [], unknown: [], unread: true };
  }
}

/** The owner's message the source came from when its step was made, or that it is unknown. */
async function messageBehind(
  { root, ledger, now }: NamedOriginRequest,
  source: OriginSource,
): Promise<OriginChoice | UnknownOrigin> {
  const { record, origin, step } = source;
  if (step === null || namedForStep(source)) {
    const message = messageOfItem(origin);
    const from = { record: record.itemId, step: null };
    const read = await ownerWordsFrom(root, { messageId: message, now });
    const turn = "missing" in read ? undefined : read.turns[0];
    return { message, saidAt: turn?.saidAt ?? null, words: turn?.words ?? null, ...from };
  }
  const from = { record: record.itemId, step: step.itemId };
  const through = new Date(step.createdAt);
  const said = await ownerWordsTo(root, { agentId: record.worker.agentId, through, now });
  // Newest first, so the first that joined the record is the one it named at that time.
  const [then] = said.turns
    .flatMap((turn) => choiceOf(turn, from))
    .filter(({ message }) => ledger.messages.get(itemOfMessage(message))?.itemId === record.itemId);
  return then ?? from;
}

const choiceOf = (
  { messageId, saidAt, words }: OwnerWordsReading["turns"][number],
  from: Pick<OriginChoice, "record" | "step">,
): OriginChoice[] =>
  messageId === null || !isMessage(messageId)
    ? []
    : [{ message: messageId, saidAt, words, ...from }];
