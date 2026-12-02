// The text of a delivery of sent work (ADR-0698). One message reads as any message sent from
// another conversation. Several read as the waited batch does, newest first, so every reader of
// delivered turns reads them, and each keeps its own instruction. No message is ever cut.
import { envelopeText, sentGuide } from "./room-envelope.js";
import type { PendingSend, SendEntry } from "./room-send-types.js";
import { waitedWords } from "./room-waited.js";

/** The most characters the core link carries in one delivery. */
export const DELIVERY_CHARACTERS = 65_536;
export const BATCH_MESSAGES = 12;
export const BATCH_BYTES = 32 * 1024;
/** Room for Lervo's own lines beside a part of a split message. */
const PART_CHARACTERS = DELIVERY_CHARACTERS - 4_096;
const MARK = "[Lervo room]";

/** A message as a delivery words it. */
export interface SendMessage {
  readonly send: PendingSend;
  readonly entry: SendEntry;
  readonly from: string;
  readonly role: string;
  /** The text to carry, when it is not the message's own: a file's path, or one part. */
  readonly text?: string;
}

/** What is true of the delivery besides its messages. */
export interface DeliveryNotes {
  /** Newer messages that come in a later delivery. */
  readonly newer: number;
  /** An earlier delivery the provider has not shown it has. */
  readonly unconfirmed: boolean;
}

/** With its date: a message may be held for days, and its time of day alone would look new. */
const time = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 19)}Z`;
const quoted = (title: string): string => JSON.stringify(title);
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** How long a message was held, and what a loop's message says besides. */
function heldNote({ entry, send }: SendMessage): string | null {
  if (entry.heldUntil === undefined) return null;
  const minutes = Math.max(
    1,
    Math.round((Date.parse(entry.heldUntil) - Date.parse(send.preparedAt)) / 60_000),
  );
  const loop =
    entry.heldAs?.reason === "loop"
      ? ` Lervo held this as a loop (hold ${entry.heldAs.holds ?? 1}). If nothing changed, do not send it back.`
      : "";
  return `Held ${minutes} min.${loop}`;
}

function returnedNote({ entry, send }: SendMessage): string | null {
  return entry.returnedFrom === undefined
    ? null
    : `This is your own message. Lervo could not deliver it to ${quoted(send.title)}, which has no agent to receive it now.`;
}

const notesOf = (message: SendMessage): string[] =>
  [returnedNote(message), heldNote(message)].filter((note): note is string => note !== null);

const deliveryNotes = (notes: DeliveryNotes): string[] => [
  ...(notes.newer === 0
    ? []
    : [
        `${plural(notes.newer, "newer message")} to you ${notes.newer === 1 ? "waits" : "wait"} and ${notes.newer === 1 ? "comes" : "come"} next. ${notes.newer === 1 ? "It" : "They"} may change what this one asks, so start nothing that cannot be undone before you read ${notes.newer === 1 ? "it" : "them"}.`,
      ]),
  ...(notes.unconfirmed
    ? ["An earlier message to you was not confirmed, so it may arrive after this one."]
    : []),
];

const bodyOf = (message: SendMessage): string => message.text ?? message.send.text;

function guideOf(message: SendMessage): string {
  const { send, entry, from } = message;
  if (entry.returnedFrom !== undefined) return "Decide here what to do with it.";
  return sentGuide(from, send.from);
}

/** The text of one message's delivery. */
function singleText(message: SendMessage, notes: DeliveryNotes): string {
  const { send, entry, from, role } = message;
  const said = [...notesOf(message), ...deliveryNotes(notes)].join(" ");
  const returned = entry.returnedFrom !== undefined;
  return envelopeText({
    from,
    role,
    message: bodyOf(message),
    // When its sender sent it, however long Lervo held it (GitHub issue 734).
    sentAtMs: Date.parse(send.preparedAt),
    recent: [],
    ...(said.length === 0 ? {} : { notice: said }),
    ...(send.source === undefined ? {} : { source: send.source }),
    ...(returned
      ? { reason: "lervo" as const }
      : send.from === undefined
        ? { reason: "sent" as const }
        : {
            reason: "sent_own" as const,
            fromConversation: { title: send.from.title, relation: send.from.relation },
          }),
  });
}

const placeOf = ({ send }: SendMessage): string =>
  quoted(send.from?.title ?? send.source ?? "another conversation");

/** The text of a delivery of `messages`, oldest first as they were sent. */
export function deliveryText(messages: readonly SendMessage[], notes: DeliveryNotes): string {
  const [newest, ...older] = messages.toReversed();
  if (newest === undefined) throw new Error("A delivery holds at least one message.");
  if (older.length === 0) return singleText(newest, notes);
  const waited = [
    `${MARK} Waited: the message above was sent at ${time(newest.send.preparedAt)} in ${placeOf(newest)}. ${[...notesOf(newest), guideOf(newest)].join(" ")}`,
    `${plural(messages.length, "message")} to you come together. The one above is the newest; older ones follow, newest first. Where two from one sender conflict, the later one holds.`,
    ...deliveryNotes(notes),
  ].join("\n");
  const block = (message: SendMessage, head: string) =>
    `${MARK} From ${message.from} (${message.role})${head}`;
  return [
    `${block(newest, ":")}\n${waitedWords({ message: bodyOf(newest) })}`,
    waited,
    ...older.map((message) =>
      [
        block(message, `, sent ${time(message.send.preparedAt)} in ${placeOf(message)}:`),
        `Marks: ${[...notesOf(message), guideOf(message)].join(" ")}`,
        waitedWords({ message: bodyOf(message) }),
      ].join("\n"),
    ),
    `${MARK} Answer each sender here; mention its name, or send the result back when its message asks for that.`,
  ].join("\n\n");
}

/** Whether one delivery carries `messages` whole. */
export function fitsWhole(messages: readonly SendMessage[]): boolean {
  if (messages.length > BATCH_MESSAGES) return false;
  const bytes = messages.reduce((sum, message) => sum + Buffer.byteLength(bodyOf(message)), 0);
  if (messages.length > 1 && bytes > BATCH_BYTES) return false;
  // The notes are the longest any delivery of these messages can carry.
  const text = deliveryText(messages, { newer: 9_999, unconfirmed: true });
  return text.length <= DELIVERY_CHARACTERS;
}

/** What a delivery says in place of a long message's text: where its file is. */
export function fileText(send: PendingSend, path: string): string {
  return `This message has ${send.text.length} characters, more than one turn carries. Lervo put it in the file ${path}, relative to your worktree. Read the whole file before you act.`;
}

/** A long message as the deliveries of its parts, each measured whole and within the bound. */
export function partTexts(message: SendMessage, notes: DeliveryNotes): string[] {
  const { text } = message.send;
  for (let size = PART_CHARACTERS; ; size = Math.floor(size / 2)) {
    const parts = partsOf(text, size).map((part, index, all) =>
      deliveryText([{ ...message, text: partText(part, index, all.length) }], notes),
    );
    if (parts.every((part) => part.length <= DELIVERY_CHARACTERS) || size < 1_024) return parts;
  }
}

function partsOf(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + size);
    // A part never ends inside a character.
    if (end < text.length && /[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end -= 1;
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

function partText(part: string, index: number, total: number): string {
  const last = index === total - 1;
  return `Part ${index + 1} of ${total}. ${last ? "This is the last part; act now." : "Wait for the last part before you act."}\n\n${part}`;
}
