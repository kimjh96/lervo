// Whether what a reply card held when the app ended was sent already (Lervo ADE sessions, "Between
// two places"). The webview says that a draft is stored before the disk has it, and the session host
// is another program, so an app killed right after a press can leave the words in the card although
// the agent has them. The card's content therefore has its number from its first save on, and the
// next app asks after that number before the content can go out again.
import type { Drafts } from "../../../ports";
import {
  type CardNumber,
  type CardRecord,
  cardRecord,
  drawNumber,
  storedNumber,
  storeNumber,
} from "./card-number";
import type { Check, ReplyOutcome } from "./reply-sending";

/**
 * Why the card gives up what it held: the agent has it, or the session host still waits to learn
 * whether it does, which it only does for a message it was given.
 */
export type Recall = "written" | "pending";

/** The number of what leaves the card. */
export interface LeavingNumber {
  readonly number: CardNumber | null;
  /** Whether the app before this one may have sent it, so it is asked after first. */
  readonly kept: boolean;
  readonly recall: Recall | null;
}

/** How long the session host may take to know what became of a message before it counts as pending. */
const KNOWS_WITHIN_MS = 1_000;

export interface RecallPorts {
  readonly drafts: Drafts;
  readonly now: () => number;
  readonly after: (run: () => void, ms: number) => void;
  /** Hears why the card gives up its content, or null once it no longer does. */
  readonly recall: (recall: Recall | null) => void;
  /** Hears that nobody can tell whether the agent has what the card holds. */
  readonly unsure: () => void;
}

export class CardRecall {
  /** The number of the card's content, once it has one. */
  private number: CardNumber | null = null;
  /** The content the app before this one left in the card, until its number is answered for. */
  private kept: { readonly number: CardNumber; readonly record: CardRecord } | null = null;
  private recall: Recall | null = null;
  private asking = false;
  private numbers = false;
  /** The images and files stored with the number, whose records are stored at once. */
  private attached = "";

  constructor(
    private readonly ports: RecallPorts,
    private readonly key: string | undefined,
  ) {
    if (key === undefined) return;
    const number = storedNumber(ports.drafts, key);
    const record = cardRecord(ports.drafts, key);
    if (number !== null && record !== null) this.kept = { number, record };
    this.attached = attachedTo(record);
  }

  /**
   * Asks after what the card held, with `look`, as soon as the session host can be asked. From then
   * on what the card holds has a number. One that got no answer is asked after again.
   */
  connect(look: Check): void {
    if (look === undefined) return;
    if (!this.numbers) {
      this.numbers = true;
      this.changed();
    }
    const { kept } = this;
    if (kept === null || this.asking) return;
    this.asking = true;
    let waiting = true;
    const settle = (outcome: ReplyOutcome | "pending") => {
      if (waiting && this.kept === kept) this.settle(kept.number, outcome);
      waiting = false;
    };
    look(kept.number.messageId).then(settle, () => {
      waiting = false;
      this.asking = false;
    });
    this.ports.after(() => settle("pending"), KNOWS_WITHIN_MS);
  }

  /** The card may hold something else now: content that changed is another message. */
  changed(): void {
    const { key, kept } = this;
    if (key === undefined) return;
    const { drafts } = this.ports;
    const record = cardRecord(drafts, key);
    if (kept !== null && record !== null && isStill(kept.record, record)) return;
    this.kept = null;
    this.tell(null);
    if (record === null) this.number = null;
    else if (this.numbers) this.number ??= drawNumber(this.ports.now());
    storeNumber(drafts, key, this.number);
    const attached = attachedTo(record);
    if (attached !== this.attached) drafts.save();
    this.attached = attached;
  }

  /** Whether the card is to give up exactly what it holds now. */
  recalls(): boolean {
    if (this.key === undefined || this.recall === null || this.kept === null) return false;
    const record = cardRecord(this.ports.drafts, this.key);
    return record !== null && isStill(this.kept.record, record);
  }

  /** The card's content left with this number, and what the card holds next takes another. */
  leave(): LeavingNumber {
    const { kept, recall } = this;
    const number = kept?.number ?? this.number;
    this.kept = null;
    this.number = null;
    this.tell(null);
    if (this.key !== undefined) storeNumber(this.ports.drafts, this.key, null);
    return { number, kept: kept !== null, recall };
  }

  private settle(number: CardNumber, outcome: ReplyOutcome | "pending"): void {
    if (outcome === "written" || outcome === "pending") return this.tell(outcome);
    this.kept = null;
    // One the session host never saw is still free; it knows any other one already.
    this.number = outcome === "absent" ? number : null;
    this.changed();
    if (outcome === "unknown") this.ports.unsure();
  }

  private tell(recall: Recall | null): void {
    if (recall === this.recall) return;
    this.recall = recall;
    this.ports.recall(recall);
  }
}

const attachedTo = (record: CardRecord | null): string =>
  JSON.stringify([record?.images ?? [], record?.files ?? []]);

/** Whether `now` is still `kept`, also when the app could not bring back all of its images. */
const isStill = (kept: CardRecord, now: CardRecord): boolean =>
  now.words === kept.words &&
  now.files.join("\n") === kept.files.join("\n") &&
  now.images.every((image) => kept.images.includes(image));
