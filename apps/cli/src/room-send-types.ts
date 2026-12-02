// What the store of sent work holds (ADR-0698): a message with its text, and the index entries
// that say where each message stands. The index never holds text.

/** How the conversation a lead sends from relates to the one it sends to (ADR-0666, ADR-0670). */
export type SendRelation = "sub" | "parent" | "own";
const RELATIONS: readonly unknown[] = ["sub", "parent", "own"] satisfies SendRelation[];

/** One message, as its own file holds it. */
export interface PendingSend {
  readonly sendId: string;
  /** The conversation the work goes to, and its lead when it was sent. */
  readonly workspaceId: string;
  readonly agentId: string;
  /** The lead's session there when it was sent, or null when the core knew none. */
  readonly sessionId: string | null;
  /** The conversation's title, as its line in the sender's conversation names it. */
  readonly title: string;
  readonly sentBy: string;
  readonly text: string;
  readonly preparedAt: string;
  /** The conversation it was sent from; absent from a session that names none. */
  readonly source?: string;
  /**
   * The sender's own conversation, when the sender also leads the one the work goes to: the
   * delivery names it by how the two relate (ADR-0670).
   */
  readonly from?: {
    readonly workspaceId: string;
    readonly title: string;
    /** Where it sits for the receiving conversation: its sub-conversation, its parent, or neither. */
    readonly relation: SendRelation;
  };
}

/** Why a send is held: its sender's hourly limit, or a loop between two of its conversations. */
export type HoldReason = "hour" | "loop";

export interface SendHold {
  readonly reason: HoldReason;
  /** The earliest time it goes out by time alone. */
  readonly notBefore: string;
  /** For a loop: how many times that direction was held. */
  readonly holds?: number;
}

/**
 * Where a message stands: `queued` until its sender's turn ends, `held` by a limit, `ready` for a
 * batch, or `offered` in one.
 */
export type SendState = "queued" | "held" | "ready" | "offered";

/**
 * Why a ready message has no batch yet. `busy`: its recipient's turn runs. `place`: its sender has
 * no place left this hour. `paused` and `unknown`: its recipient cannot receive it now.
 * `undeliverable`: neither its recipient nor its sender's conversation can take it.
 */
export type SendBlock = "busy" | "place" | "paused" | "unknown" | "undeliverable";

export interface SendEntry {
  readonly sendId: string;
  readonly workspaceId: string;
  readonly sentBy: string;
  readonly source?: string;
  readonly selfFrom?: string;
  readonly preparedAt: string;
  /** The size of its file, for the store's bounds. */
  readonly bytes: number;
  readonly state: SendState;
  readonly hold?: SendHold;
  /** Held until then, which its message says when it goes out. */
  readonly heldUntil?: string;
  readonly heldAs?: { readonly reason: HoldReason; readonly holds?: number };
  /** The sender's conversation already shows its line. */
  readonly told?: true;
  /** Why it cannot go out now, when its recipient is the reason. */
  readonly blocked?: SendBlock;
  readonly blockedAt?: string;
  /** Since when Lervo cannot tell whether its file can stand in the recipient's worktree. */
  readonly unsureAt?: string;
  /** It came back: it goes to the sender's conversation, and this names the one it was for. */
  readonly returnedFrom?: string;
}

/** One delivery as it was saved before it was first offered. It never changes after that. */
export interface SendBatch {
  readonly deliveryId: string;
  readonly workspaceId: string;
  readonly members: readonly string[];
  /** A part of one long message, counted from 1. */
  readonly part?: { readonly index: number; readonly total: number };
  /** Messages whose text the delivery names as a file in the recipient's worktree. */
  readonly files?: readonly string[];
  readonly from: string;
  readonly source?: string;
  readonly relation?: SendRelation;
  /** The digest of its text, which finds it when the provider repeats it. */
  readonly digest: string;
  /** The size of its file, for the store's bounds. */
  readonly bytes: number;
  readonly createdAt: string;
  /** When an answer to the session host first and last carried it. */
  readonly firstOfferedAt?: string;
  readonly lastOfferedAt?: string;
  readonly offers: number;
  /** When the session host asked for its bytes, which proves nothing yet. */
  readonly sentAt?: string;
  /** For one that names files: since when its recipient has no worktree. */
  readonly missingAt?: string;
  /** A part that was received, kept until the last part is. */
  readonly received?: true;
}

/** The sends of one agent from one of its conversations to another, for the loop rule. */
export interface SendDirection {
  readonly agentId: string;
  readonly from: string;
  readonly to: string;
  readonly lastAt: string;
  /** The other conversation has sent something since the last send this way. */
  readonly answered: boolean;
  readonly repeats: number;
  readonly holds: number;
}

/** A long message's file in a worktree, kept until it is due for removal. */
export interface LongFile {
  readonly sendId: string;
  readonly path: string;
  readonly removeAt: string;
}

/** A turn of work a sender gave, for the hourly limit. */
export interface SendPlace {
  readonly sentBy: string;
  readonly at: string;
  /** The batch that took it; absent for one an older CLI counted. */
  readonly deliveryId?: string;
}

export interface SendIndex {
  readonly entries: readonly SendEntry[];
  readonly batches: readonly SendBatch[];
  /** When each sender took a place under the hourly limit, within the past hour. */
  readonly places: readonly SendPlace[];
  readonly directions: readonly SendDirection[];
  /** Messages received lately, so a file a crash left behind is never sent again. */
  readonly received: readonly string[];
  readonly longFiles: readonly LongFile[];
}

export const EMPTY_INDEX: SendIndex = {
  entries: [],
  batches: [],
  places: [],
  directions: [],
  received: [],
  longFiles: [],
};

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string";
const optional = (value: unknown): boolean => value === undefined || text(value);

/** The message a file holds, or null. A relation that a later CLI may add reads as `own`. */
export function readSend(value: unknown): PendingSend | null {
  if (!record(value)) return null;
  const { sendId, workspaceId, agentId, sessionId, title, sentBy, preparedAt, from } = value;
  if (![sendId, workspaceId, agentId, title, sentBy, preparedAt, value.text].every(text))
    return null;
  if (sessionId !== null && !text(sessionId)) return null;
  if (!optional(value.source) || !Number.isFinite(Date.parse(preparedAt as string))) return null;
  if (from === undefined) return value as unknown as PendingSend;
  if (!record(from) || !text(from.workspaceId) || !text(from.title)) return null;
  const relation = RELATIONS.includes(from.relation) ? from.relation : "own";
  return { ...value, from: { ...from, relation } } as unknown as PendingSend;
}

const STATES: readonly unknown[] = ["queued", "held", "ready", "offered"] satisfies SendState[];
const isEntry = (value: unknown): value is SendEntry =>
  record(value) &&
  [value.sendId, value.workspaceId, value.sentBy, value.preparedAt].every(text) &&
  STATES.includes(value.state) &&
  typeof value.bytes === "number" &&
  (value.state !== "held" || (record(value.hold) && text(value.hold.notBefore)));
const isBatch = (value: unknown): value is SendBatch =>
  record(value) &&
  [value.deliveryId, value.workspaceId, value.from, value.createdAt, value.digest].every(text) &&
  typeof value.bytes === "number" &&
  Array.isArray(value.members) &&
  value.members.every(text) &&
  typeof value.offers === "number";
const isDirection = (value: unknown): value is SendDirection =>
  record(value) &&
  [value.agentId, value.from, value.to, value.lastAt].every(text) &&
  typeof value.answered === "boolean" &&
  typeof value.repeats === "number" &&
  typeof value.holds === "number";
const isPlace = (value: unknown): value is SendPlace =>
  record(value) && text(value.sentBy) && text(value.at);
const isLongFile = (value: unknown): value is LongFile =>
  record(value) && [value.sendId, value.path, value.removeAt].every(text);

/**
 * The index a file holds, or null when it is no index at all. A malformed entry is left out: its
 * message file adds it again.
 */
export function readIndex(value: unknown): SendIndex | null {
  if (!record(value) || value.schemaVersion !== 2 || !Array.isArray(value.entries)) return null;
  const list = <T>(items: unknown, is: (item: unknown) => item is T): T[] =>
    Array.isArray(items) ? items.filter(is) : [];
  return {
    entries: list(value.entries, isEntry),
    batches: list(value.batches, isBatch),
    places: list(value.places, isPlace),
    directions: list(value.directions, isDirection),
    received: list(value.received, text),
    longFiles: list(value.longFiles, isLongFile),
  };
}
