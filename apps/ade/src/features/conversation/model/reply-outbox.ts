// The replies on their way to the agent (ADE design patterns, "Sending"). A reply leaves the card in
// the press that sends it: its words go from the card into here in one step, so no press can find
// them in the card again. They went out twice while the card kept them until the agent's answer had
// been drawn.
import { createStore, type StoreApi } from "zustand/vanilla";

import type { Drafts, PreparedImage } from "../../../ports";
import { CardRecall, type LeavingNumber } from "./card-recall";
import { HeldQuestion } from "./held-question";
import { HeldReplies } from "./held-replies";
import type { LentImages } from "./kept-images";
import { NOTHING_SENT, type OutboxState } from "./outbox-state";
import { newMessageNumber } from "./message-number";
import {
  cardOf,
  comesBack,
  holders,
  outgoing,
  type OutgoingReply,
  reachedAll,
  replyKey,
  type ReturnCause,
  type TakenBack,
  unsettled,
} from "./outgoing-reply";
import type { Carrier, HandingOver, MessageNumbering } from "./reply-sending";

/** A reply as it leaves the card, and where the card stored its images. */
interface LeavingReply extends Pick<OutgoingReply, "key" | "text" | "marks" | "card"> {
  readonly lent: LentImages;
}

/** What a conversation starts with, and the agent that starts from it. */
interface FirstInstruction {
  readonly text: string;
  readonly images: readonly PreparedImage[];
  readonly lent: LentImages;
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
  private readonly question: HeldQuestion;
  private readonly held: HeldReplies;
  private readonly card: CardRecall;
  /** Reads the images of the replies held when the app ended; null when they had none. */
  private readonly reading: Promise<unknown> | null;

  /** Replies the app held when it ended wait here first, to be asked after. */
  constructor(
    drafts: Drafts,
    draftKey: string | undefined,
    private readonly clock: OutboxClock = CLOCK,
  ) {
    this.held = new HeldReplies(drafts, draftKey);
    this.question = new HeldQuestion(clock.after);
    this.store = createStore<OutboxState>(() => ({
      ...NOTHING_SENT.getState(),
      replies: this.held.read().map((reply) => outgoing(reply)),
    }));
    this.card = new CardRecall(
      {
        ...clock,
        drafts,
        recall: (recall) => this.set(() => ({ recall })),
        unsure: () =>
          this.set(({ returned }) => ({
            returned: { replies: returned?.replies ?? [], cause: { kind: "unsure" } },
          })),
      },
      draftKey,
    );
    const withImages = this.store.getState().replies.filter(({ images }) => images > 0);
    this.reading =
      withImages.length === 0 ? null : Promise.all(withImages.map((reply) => this.reread(reply)));
  }

  /** Takes the open conversation's way to send, each time it changes, and sends what waits. */
  connect(carrier: Carrier): void {
    this.carrier = carrier;
    this.question.connect(carrier.check);
    this.card.connect(carrier.look ?? carrier.check);
    this.next();
  }

  /** The card holds something else than before, or nothing. */
  cardChanged(): void {
    this.card.changed();
  }

  /** Whether the card is to give up what it holds, which `post` then takes. */
  recalls(): boolean {
    return this.card.recalls();
  }

  /**
   * Takes a reply out of the card. Its words, and where the card stored its images, are stored
   * before anything is sent, so an app that ends at once still has both. What the app before this
   * one may have sent is asked after first, or is done with when the agent has it.
   */
  post(reply: LeavingReply): void {
    const leaving = this.card.leave();
    this.add(reply, this.numbered(leaving));
    if (leaving.recall === "written") {
      this.change(reply.key, { stage: "sent", landed: true });
      this.keepNow();
    }
    this.next();
  }

  /** What is known of a reply by the number it leaves the card with. */
  private numbered({ number, kept, recall }: LeavingNumber): Partial<OutgoingReply> {
    if (number === null || !kept) return { messageId: number?.messageId ?? this.newNumber() };
    const { messageId, drawnAtMs: sentAtMs } = number;
    return { messageId, sentAtMs, held: true, goesOn: recall === null };
  }

  /**
   * Takes a first instruction, which the lead has from its start, on to the agents it mentions:
   * `give` hands it over. It is stored before `give` runs, so an app that ends meanwhile still says
   * who may lack it, and it goes on as a reply that reached some of its agents does. The
   * conversation shows the lead's copy of it.
   */
  async handOver(
    { text, images, lent, leadAgentId }: FirstInstruction,
    give: (handing: HandingOver) => Promise<void>,
  ): Promise<void> {
    const key = replyKey();
    const has = [leadAgentId];
    this.add(
      { key, text, marks: [], card: cardOf(text, images), lent },
      { has, stage: "going", landed: true },
    );
    const cause = await give(this.handing({ key, has })).then(
      () => null,
      (failure: unknown) => ({ kind: "failed", failure }) as const,
    );
    this.settle(key, cause);
    this.held.save();
    this.next();
  }

  /** Adds a reply behind the others and stores it. */
  private add({ lent, ...reply }: LeavingReply, known: Partial<OutgoingReply>): void {
    const sentAtMs = Math.max(
      known.sentAtMs ?? this.clock.now(),
      ...this.unsent().map((other) => other.sentAtMs + 1),
    );
    this.set((state) => ({
      replies: [
        ...state.replies,
        {
          ...reply,
          ...lent,
          images: reply.card.images.length,
          unkept: false,
          messageId: undefined,
          to: [],
          has: [],
          held: false,
          goesOn: false,
          stage: "waiting",
          cause: null,
          landed: false,
          ...known,
          sentAtMs,
        },
      ],
    }));
    this.keepNow();
    void lent.stored.then((stored) => {
      if (!stored) this.change(reply.key, { unkept: true });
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

  /** The session's copies that arrived, by row name (`rowOf`), to the key of the reply each one is. */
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
    const lent = this.held.lend(returned.replies);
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
    const outcome = reply.held ? this.askThenGive(carrier, reply) : this.give(carrier, reply);
    void outcome.then((cause) => {
      this.settle(reply.key, cause);
      this.next();
    });
  }

  /** Asks after a held reply, and sends one the person sent again when nobody has it. */
  private async askThenGive(carrier: Carrier, reply: OutgoingReply): Promise<ReturnCause | null> {
    // Whatever the answer brings back to the card, or sends on, has its images by then.
    if (this.reading !== null) await this.reading;
    const { cause, unseen } = await this.question.ask(reply);
    if (!reply.goesOn || cause?.kind !== "not_sent") return cause;
    // A free number stays: the disk may know no later one when this app is killed too.
    const messageId = unseen ? reply.messageId : this.newNumber();
    const again = { messageId, held: false, goesOn: false };
    this.change(reply.key, again);
    this.keepNow();
    return this.give(this.carrier ?? carrier, { ...reply, ...again });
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
  private async reread({ key, card, kept }: OutgoingReply): Promise<void> {
    const read = await this.held.readImages(kept);
    if (read === null) this.change(key, { unread: true });
    else this.change(key, { card: { ...card, images: read.images }, kept: read.kept });
  }
}
