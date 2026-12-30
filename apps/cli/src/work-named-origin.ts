// Which of the owner's messages new work comes from (ADR-0993): the agent that gives the work names
// it, or says, once it has seen the messages near the work, that it can name none (ADR-1057).
// Nothing is copied from the record the turn or the work is for.
import { sha256, type WorkLedger, type WorkRecord } from "@lervo/repository-knowledge";
import {
  ownerWordsFrom,
  ownerWordsNumbered,
  ownerWordsTo,
  type OwnerWordsReading,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { isMessage, itemOfMessage, messageOfItem } from "./owner-message-ids.js";
import {
  notShownText,
  originNotKeptText,
  originNamedNowText,
  originNeededText,
  originUnreadText,
  originUnseenText,
  type NearbyMessages,
  type OriginChoice,
  type UnknownOrigin,
} from "./work-named-origin-text.js";

/** In `--from`: the agent can name no message of the owner's for the work. */
const NO_ORIGIN = "none";

/** How many hexadecimal digits after `none:` say which list the agent was shown, for which work. */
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

/** What the records near the work lead to. Only those records are read, never the whole ledger. */
const sourcesNear = ({ ledger, near }: NamedOriginRequest): OriginSource[] =>
  [...new Set(near)].flatMap((nearId) => nearestWithOrigin(ledger, nearId) ?? []);

export interface NamedOriginRequest {
  readonly root: string;
  readonly ledger: WorkLedger;
  /** What `--from` says, undefined when the command has none. */
  readonly from: string | undefined;
  /** The new work's title. The `none` shown for one work is not taken for another. */
  readonly title: string;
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
    throw new CommandFailure(
      "work_origin_needed",
      originNeededText(nearby, noneFor(nearby, request.title)),
    );
  }
  if (NO_ORIGIN_FORM.test(from))
    return noOrigin(request.title, from, await nearbyMessages(request));
  const itemId = itemOfMessage(from);
  const named = { origin: itemId, note: "" };
  // Its kept words need not be read when it has the owner's record or a near record leads to it.
  const naming = sourcesNear(request).filter(({ origin }) => origin === itemId);
  if (request.ledger.records.get(itemId)?.requester.kind === "owner" || naming.some(namedForStep))
    return named;
  const read = await ownerWordsFrom(root, { messageId: from, now }).catch(() => null);
  if (read !== null && !("missing" in read)) return named;
  const nearby = await nearbyMessages(request);
  const none = noneFor(nearby, request.title);
  if (read === null || read.unreadable > 0)
    throw new CommandFailure("work_origin_unread", originUnreadText(from, nearby, none));
  // A near record that names it was reached from a step, which may be older than the message.
  const namedNow = naming.flatMap(({ record, step }) =>
    step === null ? [] : [{ record: record.itemId, step: step.itemId }],
  )[0];
  throw new CommandFailure(
    "work_origin_unknown",
    namedNow === undefined
      ? originNotKeptText(from, nearby, none)
      : originNamedNowText(from, namedNow, nearby, none),
  );
}

/**
 * `none` is taken once the agent was shown the messages near the work, and told when kept messages
 * did not read. Only when all read and none is near the work is there nothing to show.
 */
function noOrigin(title: string, from: string, nearby: NearbyMessages): NamedOrigin {
  const none = noneFor(nearby, title);
  if (from !== none && !nothingToShow(nearby))
    throw new CommandFailure("work_origin_unseen", originUnseenText(nearby, none));
  return { origin: null, note: notShownText(nearby) };
}

const nothingToShow = ({ choices, unread }: NearbyMessages): boolean =>
  choices.length === 0 && !unread;

/**
 * The `none` that is taken for these messages and this work. Its digits come from their numbers,
 * from whether all kept messages read, and from the work's title, so Lervo keeps nothing of what it
 * showed, and what changed, or stands near other work, is shown again (ADR-1141).
 */
function noneFor(nearby: NearbyMessages, title: string): string {
  if (nothingToShow(nearby)) return NO_ORIGIN;
  const shown = nearby.choices.map(({ message }) => message);
  if (nearby.unread) shown.push(NOT_ALL_READ);
  shown.push(title);
  const digits = sha256(shown.join("\n")).replace(/^sha256:/u, "");
  return `${NO_ORIGIN}:${digits.slice(0, SHOWN_DIGITS)}`;
}

/** The messages a refusal offers. */
async function nearbyMessages(request: NamedOriginRequest): Promise<NearbyMessages> {
  const { root, agentId, now } = request;
  try {
    const said = await ownerWordsTo(root, { agentId, through: now, now });
    const choices = said.turns
      .flatMap((turn) => choiceOf(turn, { record: null, step: null }))
      .slice(0, OFFERED_NEWEST);
    const unknown: UnknownOrigin[] = [];
    let unread = said.unreadable > 0;
    const isListed = (message: string) => choices.some((choice) => choice.message === message);
    for (const source of sourcesNear(request)) {
      if (namedForStep(source) && isListed(messageOfItem(source.origin))) continue;
      const { found, unreadable } = await messageBehind(request, source);
      unread ||= unreadable > 0;
      if ("message" in found) {
        if (!isListed(found.message)) choices.push(found);
      } else if (!unknown.some(({ step }) => step === found.step)) unknown.push(found);
    }
    return { choices, unknown, unread };
  } catch {
    return { choices: [], unknown: [], unread: true };
  }
}

/**
 * The newest message the source is known to have come from when its step was made, or that it is
 * unknown, and how many kept messages did not read, any of which may be the one looked for.
 */
async function messageBehind(
  { root, ledger, now }: NamedOriginRequest,
  source: OriginSource,
): Promise<{ readonly found: OriginChoice | UnknownOrigin; readonly unreadable: number }> {
  const { record, origin, step } = source;
  if (step === null || namedForStep(source)) {
    const message = messageOfItem(origin);
    const from = { record: record.itemId, step: null };
    const read = await ownerWordsFrom(root, { messageId: message, now });
    const turn = "missing" in read ? undefined : read.turns[0];
    const said = { saidAt: turn?.saidAt ?? null, words: turn?.words ?? null };
    return { found: { message, ...said, ...from }, unreadable: read.unreadable };
  }
  const from = { record: record.itemId, step: step.itemId };
  const joined = (message: string) =>
    isMessage(message) && ledger.messages.get(itemOfMessage(message))?.itemId === record.itemId;
  const { turns, unreadable } = await ownerWordsNumbered(root, { isWanted: joined, now });
  const made = Date.parse(step.createdAt);
  // Newest first, so the first said by then is the newest known. One never kept may be newer.
  const then = turns.find(({ saidAt }) => Date.parse(saidAt) <= made);
  const [choice] = then === undefined ? [] : choiceOf(then, from);
  return { found: choice ?? { ...from, wroteSince: turns.length > 0 }, unreadable };
}

const choiceOf = (
  { messageId, saidAt, words }: OwnerWordsReading["turns"][number],
  from: Pick<OriginChoice, "record" | "step">,
): OriginChoice[] =>
  messageId === null || !isMessage(messageId)
    ? []
    : [{ message: messageId, saidAt, words, ...from }];
