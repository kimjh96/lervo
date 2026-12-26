// The replies on their way to the agent (ADE design patterns, "Sending"). A reply leaves the card in
// the press that sends it: its words go from the card into here in one step, so no press can find
// them in the card again. They went out twice while the card kept them until the agent's answer had
// been drawn.
import type { ImageMark } from "@lervo/session-host-contract";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { AttachedFile, Drafts, PreparedImage } from "../../../ports";
import { type HeldReply, readHeld, writeHeld } from "./held-replies";
import { type MessageNumbering, newMessageNumber, type ReplyOutcome } from "./reply-sending";

/** What a reply takes out of the card, and what goes back into it when the reply does. */
export interface CardContent {
  readonly words: string;
  readonly images: readonly PreparedImage[];
  readonly files: readonly AttachedFile[];
}

/** A reply that left the card, until the conversation shows the session's own copy of it. */
export interface OutgoingReply {
  /** Names the reply's row, also once the session's copy stands in it. */
  readonly key: string;
  /** Its number, where the session host takes one; a retry gives it another. */
  readonly messageId: string | undefined;
  /** The message as the agent receives it. */
  readonly text: string;
  /** Its images as its row shows them. */
  readonly marks: readonly ImageMark[];
  readonly card: CardContent;
  readonly sentAtMs: number;
  /** Whether the app ended while it was on its way, so it is asked after instead of sent. */
  readonly held: boolean;
  /** Waits behind another, is on its way, or reached the agent. */
  readonly stage: "waiting" | "going" | "sent";
  /** Whether the session's copy of it arrived. */
  readonly landed: boolean;
}

/** Why replies came back: a send that failed, or what the session host said of one held before. */
export type ReturnCause =
  | { readonly kind: "failed"; readonly failure: unknown }
  | { readonly kind: "unsure" }
  | { readonly kind: "not_sent" };

/** Replies that came back, in the order they were sent, until the card takes them. */
export interface ReturnedReplies {
  readonly replies: readonly OutgoingReply[];
  readonly cause: ReturnCause;
}

export interface OutboxState {
  readonly replies: readonly OutgoingReply[];
  /** The session's copies that stand in a sent reply's row, by item ID, to that row's key. */
  readonly rows: ReadonlyMap<string, string>;
  readonly returned: ReturnedReplies | null;
}

/** Nothing on its way, as a conversation without a reply card shows. */
export const NOTHING_SENT = createStore<OutboxState>(() => ({
  replies: [],
  rows: new Map(),
  returned: null,
}));

/** How the open conversation sends a reply and asks after one. */
export interface Carrier {
  readonly send: (
    text: string,
    images: readonly PreparedImage[],
    numbering?: MessageNumbering,
  ) => Promise<void>;
  /** Undefined until the session host and the core are known to answer it. */
  readonly check: ((messageId: string) => Promise<ReplyOutcome>) | undefined;
}

/** Time as the outbox reads it. */
export interface OutboxClock {
  readonly now: () => number;
  readonly after: (run: () => void, ms: number) => void;
}

const CLOCK: OutboxClock = { now: Date.now, after: (run, ms) => void setTimeout(run, ms) };

/**
 * The longest a sent reply's row waits for the session's copy. The copy comes with the answer; a
 * joined agent's comes once the room follows its session.
 */
const LANDS_WITHIN_MS = 30_000;
/** The longest a held reply waits for a session host that can be asked after it. */
const ASKS_WITHIN_MS = 60_000;
/** The rows the session's copies keep standing in, newest last. */
const MAX_ROWS = 64;

/**
 * One conversation's replies on their way, one at a time and in order. It outlives the card, so a
 * reply sent before the person left the conversation still goes, once, and comes back to the card
 * they return to when it fails.
 */
export class ReplyOutbox {
  readonly store: StoreApi<OutboxState>;
  private carrier: Carrier | undefined;
  private readonly asking: (() => void)[] = [];

  /** Replies the app held when it ended wait here first, to be asked after. */
  constructor(
    private readonly drafts: Drafts,
    private readonly draftKey: string | undefined,
    private readonly clock: OutboxClock = CLOCK,
  ) {
    const held = draftKey === undefined ? [] : readHeld(drafts, draftKey);
    this.store = createStore<OutboxState>(() => ({
      replies: held.map((reply) => outgoing(reply)),
      rows: new Map(),
      returned: null,
    }));
  }

  /** Takes the open conversation's way to send, each time it changes, and sends what waits. */
  connect(carrier: Carrier): void {
    this.carrier = carrier;
    if (carrier.check !== undefined) for (const ask of this.asking.splice(0)) ask();
    this.next();
  }

  /**
   * Takes a reply out of the card. Its words are stored before anything is sent, so an app that ends
   * at once still has them.
   */
  post(reply: Pick<OutgoingReply, "key" | "text" | "marks" | "card">): void {
    const messageId = this.carrier?.check === undefined ? undefined : newMessageNumber();
    this.set((state) => ({
      replies: [
        ...state.replies,
        {
          ...reply,
          messageId,
          sentAtMs: this.clock.now(),
          held: false,
          stage: "waiting",
          landed: false,
        },
      ],
    }));
    this.keep();
    this.drafts.save();
    this.next();
  }

  /** The session's copies that arrived, by item ID, to the key of the reply each one is. */
  land(copies: ReadonlyMap<string, string>): void {
    if (copies.size === 0) return;
    const keys = new Set(copies.values());
    this.set((state) => ({
      replies: state.replies
        .map((reply) => (keys.has(reply.key) ? { ...reply, landed: true } : reply))
        .filter(unsettled),
      rows: new Map([...state.rows, ...copies].slice(-MAX_ROWS)),
    }));
  }

  /** Gives the card what came back, which is then the card's to keep. */
  takeReturned(): ReturnedReplies | null {
    const { returned } = this.store.getState();
    if (returned === null) return null;
    this.set(() => ({ returned: null }));
    this.keep();
    return returned;
  }

  private next(): void {
    const { replies } = this.store.getState();
    const carrier = this.carrier;
    if (carrier === undefined || replies.some((reply) => reply.stage === "going")) return;
    const reply = replies.find((candidate) => candidate.stage === "waiting");
    if (reply === undefined) return;
    this.change(reply.key, { stage: "going" });
    const outcome = reply.held ? this.ask(reply.messageId) : this.give(carrier, reply);
    void outcome.then((cause) => {
      this.settle(reply.key, cause);
      this.next();
    });
  }

  /** Sends a reply; answers null once the agent has it, or why it comes back. */
  private give(carrier: Carrier, reply: OutgoingReply): Promise<ReturnCause | null> {
    const numbering = reply.messageId === undefined ? undefined : this.numbering(reply);
    return carrier.send(reply.text, reply.card.images, numbering).then(
      () => null,
      (failure: unknown) => ({ kind: "failed", failure }),
    );
  }

  /** The reply's numbers: each one a retry takes is stored in the first one's place. */
  private numbering(reply: OutgoingReply): MessageNumbering {
    return {
      first: reply.messageId ?? "",
      renumbered: (messageId) => {
        this.change(reply.key, { messageId });
        this.keep();
        this.drafts.save();
      },
    };
  }

  /** Asks what became of a reply the app held when it ended, so it is never sent twice. */
  private async ask(messageId: string | undefined): Promise<ReturnCause | null> {
    if (messageId === undefined) return { kind: "unsure" };
    if (this.carrier?.check === undefined)
      await new Promise<void>((resolve) => {
        this.asking.push(resolve);
        this.clock.after(resolve, ASKS_WITHIN_MS);
      });
    const check = this.carrier?.check;
    const outcome: ReplyOutcome =
      check === undefined ? "unknown" : await check(messageId).catch(() => "unknown" as const);
    if (outcome === "written") return null;
    return { kind: outcome === "unknown" ? "unsure" : "not_sent" };
  }

  /**
   * Settles the reply on its way. One whose copy arrived reached the agent, whatever the answer was.
   * One that comes back brings those behind it, so the person's words keep their order.
   */
  private settle(key: string, cause: ReturnCause | null): void {
    const { replies, returned } = this.store.getState();
    const landed = replies.some((reply) => reply.key === key && reply.landed);
    if (cause === null || landed) {
      this.change(key, { stage: "sent" });
      this.clock.after(() => this.forget(key), LANDS_WITHIN_MS);
    } else {
      const back = replies.filter((reply) => reply.stage !== "sent");
      this.set(() => ({
        replies: replies.filter((reply) => reply.stage === "sent"),
        returned: { replies: [...(returned?.replies ?? []), ...back], cause },
      }));
    }
    this.keep();
  }

  private forget(key: string): void {
    if (!this.store.getState().replies.some((reply) => reply.key === key)) return;
    this.set((state) => ({ replies: state.replies.filter((reply) => reply.key !== key) }));
  }

  private change(key: string, part: Partial<OutgoingReply>): void {
    this.set((state) => ({
      replies: state.replies
        .map((reply) => (reply.key === key ? { ...reply, ...part } : reply))
        .filter(unsettled),
    }));
  }

  private set(change: (state: OutboxState) => Partial<OutboxState>): void {
    this.store.setState(change);
  }

  /** Stores the words no agent has yet, those that came back first until the card takes them. */
  private keep(): void {
    if (this.draftKey === undefined) return;
    const { replies, returned } = this.store.getState();
    const unsent = replies.filter((reply) => reply.stage !== "sent");
    writeHeld(this.drafts, this.draftKey, [...(returned?.replies ?? []), ...unsent]);
  }
}

/** Whether the outbox still has something to do for a reply: hear its answer, or see it land. */
const unsettled = (reply: OutgoingReply): boolean => !(reply.landed && reply.stage === "sent");

/** A reply the app held when it ended, as it waits to be asked after. */
function outgoing(held: HeldReply): OutgoingReply {
  return {
    ...held,
    key: replyKey(),
    marks: [],
    card: { words: held.text, images: [], files: [] },
    held: true,
    stage: "waiting",
    landed: false,
  };
}

/** A new reply's row key. It holds no colon, which names a joined agent's session in an item ID. */
export const replyKey = (): string => `sending_${newMessageNumber()}`;

/** Each conversation's outbox, for as long as the app that keeps its drafts runs. */
const outboxes = new WeakMap<Drafts, Map<string, ReplyOutbox>>();

/** The outbox of the conversation whose card keeps its draft under `draftKey`. */
export function outboxFor(drafts: Drafts, draftKey: string | undefined): ReplyOutbox {
  if (draftKey === undefined) return new ReplyOutbox(drafts, undefined);
  const known = outboxes.get(drafts) ?? new Map<string, ReplyOutbox>();
  outboxes.set(drafts, known);
  const outbox = known.get(draftKey) ?? new ReplyOutbox(drafts, draftKey);
  known.set(draftKey, outbox);
  return outbox;
}
