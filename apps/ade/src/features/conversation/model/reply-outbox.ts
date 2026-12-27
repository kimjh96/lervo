// The replies on their way to the agent (ADE design patterns, "Sending"). A reply leaves the card in
// the press that sends it: its words go from the card into here in one step, so no press can find
// them in the card again. They went out twice while the card kept them until the agent's answer had
// been drawn.
import { createStore, type StoreApi } from "zustand/vanilla";

import type { Drafts, PreparedImage } from "../../../ports";
import { HeldReplies } from "./held-replies";
import {
  comesBack,
  holders,
  outgoing,
  type OutgoingReply,
  reachedAll,
  replyKey,
  type ReturnCause,
  type ReturnedReplies,
  type TakenBack,
  unsettled,
} from "./outgoing-reply";
import {
  type HandingOver,
  type MessageNumbering,
  newMessageNumber,
  type ReplyOutcome,
} from "./reply-sending";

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
    numbering: MessageNumbering | undefined,
    handing: HandingOver,
  ) => Promise<void>;
  /** Undefined until the session host and the core are known to answer it. */
  readonly check: ((messageId: string) => Promise<ReplyOutcome>) | undefined;
}

/** A reply as it leaves the card. */
type LeavingReply = Pick<OutgoingReply, "key" | "text" | "marks" | "card">;

/** What a conversation starts with, and the agent that starts from it. */
interface FirstInstruction {
  readonly text: string;
  readonly images: readonly PreparedImage[];
  readonly leadAgentId: string;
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
  private readonly held: HeldReplies;
  /** Reads the images of the replies held when the app ended; null when they had none. */
  private readonly reading: Promise<unknown> | null;

  /** Replies the app held when it ended wait here first, to be asked after. */
  constructor(
    drafts: Drafts,
    draftKey: string | undefined,
    private readonly clock: OutboxClock = CLOCK,
  ) {
    this.held = new HeldReplies(drafts, draftKey);
    this.store = createStore<OutboxState>(() => ({
      replies: this.held.read().map((reply) => outgoing(reply)),
      rows: new Map(),
      returned: null,
    }));
    const withImages = this.store.getState().replies.filter(({ images }) => images > 0);
    this.reading =
      withImages.length === 0 ? null : Promise.all(withImages.map((reply) => this.reread(reply)));
  }

  /** Takes the open conversation's way to send, each time it changes, and sends what waits. */
  connect(carrier: Carrier): void {
    this.carrier = carrier;
    if (carrier.check !== undefined) for (const ask of this.asking.splice(0)) ask();
    this.next();
  }

  /**
   * Takes a reply out of the card. Its words are stored before anything is sent, so an app that ends
   * at once still has them. Its images follow, and sending does not wait for them.
   */
  post(reply: LeavingReply): void {
    this.add(reply, { messageId: this.newNumber() });
    this.next();
  }

  /**
   * Takes a first instruction, which the lead has from its start, on to the agents it mentions:
   * `give` hands it over. It is stored before `give` runs, so an app that ends meanwhile still says
   * who may lack it, and it goes on as a reply that reached some of its agents does. The
   * conversation shows the lead's copy of it.
   */
  async handOver(
    { text, images, leadAgentId }: FirstInstruction,
    give: (handing: HandingOver) => Promise<void>,
  ): Promise<void> {
    const key = replyKey();
    const has = [leadAgentId];
    const card = { words: text, images, files: [] };
    this.add({ key, text, marks: [], card }, { has, stage: "going", landed: true });
    const cause = await give(this.handing({ key, has })).then(
      () => null,
      (failure: unknown) => ({ kind: "failed", failure }) as const,
    );
    this.settle(key, cause);
    this.held.save();
    this.next();
  }

  /** Adds a reply behind the others and stores it, its images after its words. */
  private add(reply: LeavingReply, known: Partial<OutgoingReply>): void {
    const sentAtMs = Math.max(
      this.clock.now(),
      ...this.unsent().map((other) => other.sentAtMs + 1),
    );
    this.set((state) => ({
      replies: [
        ...state.replies,
        {
          ...reply,
          images: reply.card.images.length,
          unread: false,
          unkept: false,
          messageId: undefined,
          sentAtMs,
          to: [],
          has: [],
          held: false,
          stage: "waiting",
          cause: null,
          landed: false,
          ...known,
        },
      ],
    }));
    this.keepNow();
    if (reply.card.images.length > 0)
      void this.held.writeImages(sentAtMs, reply.card.images).then((kept) => {
        if (!kept) this.change(reply.key, { unkept: true });
      });
  }

  /**
   * Sends a reply that reached some of its agents to the others. A second press on a line that is
   * still leaving finds the reply on its way again, and sends nothing.
   */
  retry(key: string): void {
    if (!this.isPartly(key)) return;
    this.change(key, { stage: "waiting", held: false, messageId: this.newNumber() });
    this.keepNow();
    this.next();
  }

  /** Leaves a reply with the agents that have it. */
  letBe(key: string): void {
    if (!this.isPartly(key)) return;
    this.finish(key);
    this.keepNow();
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

  /** Gives the card what came back, which is then the card's to keep, its stored images too. */
  takeReturned(): TakenBack | null {
    const { returned } = this.store.getState();
    if (returned === null) return null;
    this.set(() => ({ returned: null }));
    // Those the app did not keep are not in the card either, so its next start expects none.
    const lent = this.held.lend(
      returned.replies.map((reply) =>
        reply.unread ? reply : { ...reply, images: reply.card.images.length },
      ),
    );
    this.keep();
    return { ...returned, lent };
  }

  private next(): void {
    const { replies } = this.store.getState();
    const carrier = this.carrier;
    if (carrier === undefined || replies.some((reply) => reply.stage === "going")) return;
    const reply = replies.find((candidate) => candidate.stage === "waiting");
    if (reply === undefined) return;
    this.change(reply.key, { stage: "going" });
    const outcome = reply.held ? this.ask(reply) : this.give(carrier, reply);
    void outcome.then((cause) => {
      this.settle(reply.key, cause);
      this.next();
    });
  }

  /** Sends a reply; answers null once the agent has it, or why it comes back. */
  private give(carrier: Carrier, reply: OutgoingReply): Promise<ReturnCause | null> {
    const numbering = reply.messageId === undefined ? undefined : this.numbering(reply);
    return carrier.send(reply.text, reply.card.images, numbering, this.handing(reply)).then(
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
        this.keepNow();
      },
    };
  }

  /** Stores whom the reply goes to before it goes, and each agent as it takes the reply. */
  private handing({ key, has }: Pick<OutgoingReply, "key" | "has">): HandingOver {
    const taken = [...has];
    return {
      has,
      to: (agentIds) => {
        this.change(key, { to: agentIds });
        this.keepNow();
      },
      took: (agentId) => {
        taken.push(agentId);
        this.change(key, { has: [...taken] });
        this.keepNow();
      },
    };
  }

  /**
   * Asks what became of a reply the app held when it ended, so it is never sent twice. Its number
   * reaches the lead alone, so of one that went to others first, a number the session host never saw
   * says nothing.
   */
  private async ask({ messageId, to }: OutgoingReply): Promise<ReturnCause | null> {
    // Whatever the answer brings back to the card, or sends on, has its images by then.
    if (this.reading !== null) await this.reading;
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
    const unsure = outcome === "unknown" || (outcome === "absent" && to.length > 0);
    return { kind: unsure ? "unsure" : "not_sent" };
  }

  /**
   * Settles the reply on its way. One whose copy arrived reached its agent, whatever the answer was.
   * One that no agent has comes back, and brings those behind it, so the person's words keep their
   * order. One that some of its agents have stays where they have it, to go to the others.
   */
  private settle(key: string, cause: ReturnCause | null): void {
    const { replies, returned } = this.store.getState();
    const reply = replies.find((candidate) => candidate.key === key);
    if (reply === undefined) return;
    const has = holders(reply);
    if (cause === null || reachedAll(reply)) {
      this.finish(key);
    } else {
      const partly = has.length > 0;
      if (partly) {
        this.change(key, { stage: "partly", has, cause });
        this.clock.after(() => this.change(key, { landed: true }), LANDS_WITHIN_MS);
      }
      const back = replies.filter((other) =>
        other === reply ? !partly : comesBack(other, partly),
      );
      if (back.length > 0)
        this.set((state) => ({
          replies: state.replies.filter((other) => !back.some(({ key }) => key === other.key)),
          returned: {
            replies: [...(returned?.replies ?? []), ...back],
            cause: partly ? { kind: "behind" } : cause,
          },
        }));
    }
    this.keep();
  }

  /** The reply is done with, and its row waits for the session's copy a while longer. */
  private finish(key: string): void {
    this.change(key, { stage: "sent" });
    this.clock.after(() => this.forget(key), LANDS_WITHIN_MS);
  }

  private isPartly(key: string): boolean {
    const { replies } = this.store.getState();
    return replies.some((reply) => reply.key === key && reply.stage === "partly");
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

  /** A number for a reply, where the session host takes one. */
  private newNumber(): string | undefined {
    return this.carrier?.check === undefined ? undefined : newMessageNumber();
  }

  /** Stores the replies at once, so an app that ends now still has them. */
  private keepNow(): void {
    this.keep();
    this.held.save();
  }

  /** Stores the words not every agent has yet. */
  private keep(): void {
    this.held.write(this.unsent());
  }

  /** The replies not every agent has yet, those that came back first until the card takes them. */
  private unsent(): readonly OutgoingReply[] {
    const { replies, returned } = this.store.getState();
    return [...(returned?.replies ?? []), ...replies.filter((reply) => reply.stage !== "sent")];
  }

  /** Gives a reply held when the app ended the images stored for it. */
  private async reread({ key, card, sentAtMs }: OutgoingReply): Promise<void> {
    const images = await this.held.readImages(sentAtMs);
    this.change(key, { card: { ...card, images: images ?? [] }, unread: images === null });
  }
}
