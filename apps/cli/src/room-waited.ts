// The one turn a busy agent's waiting messages become (Lervo ADE rooms, "Turns that waited, and
// anchors that moved"): the newest message first, under the delivered turn's usual first line, so
// every reader shows it as its sender's; then a `Waited:` block with what is true now; then the
// older messages, newest first, each with when and where it was sent and its marks.
import { recentWithin, type RoomTurn } from "./room-envelope.js";

const MARK = "[Lervo room]";
/**
 * Messages carried in full, and the message text they may hold together. The newest message
 * counts toward the bytes but is never cut. Older messages are taken newest first, so once one is
 * cut, a smaller older one can still be carried whole.
 */
export const WAITED_FULL = 12;
export const WAITED_BYTES = 32 * 1024;
/** Messages shown at all; older ones are only counted. */
export const WAITED_SHOWN = 24;

/** One message that waited for the agent's turn to end. */
export interface WaitedMessage {
  readonly from: string;
  readonly role: string;
  /** An answer to the agent's own mention, or anything else, which reads as `From`. */
  readonly answer: boolean;
  readonly message: string;
  readonly sentAtMs: number;
  /** When it was sent is not known: the time is when it was held, and the batch says so. */
  readonly timeIsHeld?: true;
  /** The title of the conversation it was sent in, or its ID when no title was found. */
  readonly conversation: string;
  /** What moved, closed, or was not checked among the anchors it names. */
  readonly marks: readonly string[];
  /** A later message from the same sender in the same conversation is in the batch. */
  readonly followed?: true;
}

export interface WaitedBatch {
  /** Newest first. */
  readonly messages: readonly WaitedMessage[];
  /** Why checks of anchors no message's marks name did not finish. */
  readonly unchecked: readonly string[];
  /** The current state of each anchor that was checked. */
  readonly state: readonly string[];
  readonly checkedAtMs: number;
  /** The batch went out while the agent's turn may still run: a hold limit or a restart. */
  readonly early?: true;
  /** The target's own conversation since it last spoke, before the oldest message. */
  readonly recent: readonly RoomTurn[];
  /**
   * The exchange held every message (Lervo ADE rooms, "Bounds"), not a running turn: at its
   * window, or while their loop was stopped.
   */
  readonly held?: "window" | "loop";
  /** The older held messages past the recipient's bound, which the batch only counts. */
  readonly counted?: { readonly count: number; readonly senders: readonly string[] };
}

/**
 * A message's words as a batch carries them. A quoted `[Lervo room]` line after a blank line is
 * set off by one space, so no reader takes it for a block of the batch: the newest message would
 * otherwise end there, and a quoted older-message header would credit words to someone who never
 * sent them.
 */
export const waitedWords = (message: Pick<WaitedMessage, "message">): string =>
  message.message.trim().replaceAll(`\n\n${MARK} `, `\n\n ${MARK} `);

const time = (ms: number): string => `${new Date(ms).toISOString().slice(11, 19)}Z`;
const stamp = (message: WaitedMessage): string => (message.timeIsHeld === true ? "held" : "sent");
const quoted = (title: string): string => JSON.stringify(title);

function marksOf(message: WaitedMessage): string[] {
  return [
    ...message.marks,
    ...(message.followed === true
      ? [`${message.from} wrote again later in this conversation (above).`]
      : []),
  ];
}

function senderLine(message: WaitedMessage, provenance: string): string {
  const kind = message.answer ? "Answer from" : "From";
  return `${MARK} ${kind} ${message.from} (${message.role})${provenance}:`;
}

/** The text of a waited batch, within its bounds. */
export function waitedText(batch: WaitedBatch): string {
  const [newest, ...older] = batch.messages;
  if (newest === undefined) throw new Error("A waited batch holds at least one message.");
  const marks = marksOf(newest);
  const waited = [
    `${MARK} Waited: the message above was ${stamp(newest)} at ${time(newest.sentAtMs)} in ${quoted(newest.conversation)}.${
      marks.length === 0 ? "" : ` Marks: ${marks.join(" ")}`
    }`,
    ...batch.unchecked,
    `${batch.messages.length} ${batch.messages.length === 1 ? "message" : "messages"} ${
      batch.held === undefined
        ? "arrived while your last turn ran."
        : `${batch.messages.length === 1 ? "was" : "were"} ${
            batch.held === "window"
              ? "held at the exchange budget"
              : "held while their loop was stopped"
          } and ${batch.messages.length === 1 ? "comes" : "come"} now.`
    }${
      older.length === 0
        ? ""
        : " The one above is the newest; older ones follow, newest first. Where two from one sender in one conversation conflict, the later one holds."
    }`,
    ...(batch.early === true
      ? [
          `Your turn may still be running; the state below was checked at ${time(batch.checkedAtMs)}, before it ended.`,
        ]
      : []),
    ...(batch.state.length === 0
      ? []
      : [
          `Current state, checked ${time(batch.checkedAtMs)}${batch.early === true ? "" : ", after your turn ended"}:`,
          ...batch.state.map((line) => `- ${line}`),
        ]),
  ].join("\n");

  const blocks = [`${senderLine(newest, "")}\n${waitedWords(newest)}`, waited];
  let bytes = Buffer.byteLength(newest.message);
  older.slice(0, WAITED_SHOWN - 1).forEach((message, index) => {
    const head = senderLine(
      message,
      `, ${stamp(message)} ${time(message.sentAtMs)} in ${quoted(message.conversation)}`,
    );
    const lines = [head];
    const shown = marksOf(message);
    if (shown.length > 0) lines.push(`Marks: ${shown.join(" ")}`);
    const size = Buffer.byteLength(message.message);
    if (index + 1 < WAITED_FULL && bytes + size <= WAITED_BYTES) {
      bytes += size;
      lines.push(waitedWords(message));
    } else {
      lines.push(
        `(${message.message.trim().length} characters left out. Ask ${message.from} to repeat it if you need it.)`,
      );
    }
    blocks.push(lines.join("\n"));
  });
  const heldCount = batch.counted;
  if (heldCount !== undefined && heldCount.count > 0)
    blocks.push(
      `${MARK} And ${heldCount.count} older ${heldCount.count === 1 ? "message" : "messages"} from ${heldCount.senders.join(" and ")} ${heldCount.count === 1 ? "was" : "were"} held and only counted. Ask them to repeat what you need.`,
    );
  const counted = older.slice(WAITED_SHOWN - 1);
  if (counted.length > 0) {
    const senders = [...new Set(counted.map((message) => message.from))];
    blocks.push(
      `${MARK} And ${counted.length} older ${counted.length === 1 ? "message" : "messages"} from ${senders.join(" and ")}. Ask them to repeat what you need.`,
    );
  }
  const recent = recentWithin(batch.recent);
  if (recent.length > 0)
    blocks.push(
      `${MARK} Earlier in this conversation:\n${recent
        .map((turn) => `- ${turn.speaker}: ${turn.text.replace(/\s+/gu, " ").trim()}`)
        .join("\n")}`,
    );
  blocks.push(
    `${MARK} Answer each sender here; your answer returns to whoever waits for it. To answer a message from another conversation there, mention its sender. Mention @Name only when your work needs that agent's role or knowledge.`,
  );
  return blocks.join("\n\n");
}

/** One message of a batch as a reader shows it: its sender and its words. */
export interface ReadWaited {
  readonly from: string;
  readonly message: string;
}

const FIRST = /^\[Lervo room\] (?:From|Answer from) (.+) \((.+)\):$/u;
/** Lervo's own blocks after the messages, which end what a reader takes as messages. */
const TRAILERS = [
  `${MARK} And `,
  `${MARK} Earlier in this conversation:`,
  `${MARK} Answer each sender here;`,
];
const OLDER =
  /^\[Lervo room\] (?:From|Answer from) (.+) \((.+)\), (?:sent|held) (?:\d{4}-\d\d-\d\d )?\d\d:\d\d:\d\dZ in .+:$/u;

/**
 * The messages of a waited batch, newest first, or null for text that is no batch. A reader that
 * does not know batches reads only the first message, which is the newest.
 */
export function readWaited(text: string): ReadWaited[] | null {
  const blocks = text
    .split(`\n\n${MARK} `)
    .map((block, index) => (index === 0 ? block : `${MARK} ${block}`));
  const [first, second] = blocks;
  if (first === undefined || second === undefined || !second.startsWith(`${MARK} Waited: `))
    return null;
  const newline = first.indexOf("\n");
  const newest = newline < 0 ? null : FIRST.exec(first.slice(0, newline));
  if (newest === null) return null;
  const read: ReadWaited[] = [{ from: newest[1] as string, message: first.slice(newline + 1) }];
  for (const block of blocks.slice(2)) {
    if (TRAILERS.some((trailer) => block.startsWith(trailer))) break;
    const lines = block.split("\n");
    const head = OLDER.exec(lines[0] ?? "");
    if (head === null) {
      // Words the writer did not set off, as in a batch from before it did: they belong to the
      // message they follow, never to a sender of their own.
      const last = read.pop() as ReadWaited;
      read.push({ from: last.from, message: `${last.message}\n\n${block}` });
      continue;
    }
    const body = lines.slice(1);
    if (body[0]?.startsWith("Marks: ") === true) body.shift();
    read.push({ from: head[1] as string, message: body.join("\n") });
  }
  return read;
}
