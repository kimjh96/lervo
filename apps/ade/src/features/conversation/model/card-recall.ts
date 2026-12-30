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
  /**
   * The content the app before this one left in the card, until the card has acted on what became of
   * it or was emptied. The person may change it and change it back meanwhile.
   */
  private kept: { readonly number: CardNumber; readonly record: CardRecord } | null = null;
  /** Whether the card held `kept` when it last changed. */
  private holdsKept = false;
  /**
   * Whether the person wrote in the card since. New words can begin with the ones it held, so from
   * then on nothing leaves by itself: `leave` tells whether what it held is sent again.
   */
  private touched = false;
  /** What became of `kept`, once that is known. */
  private answer: ReplyOutcome | "pending" | null = null;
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
    this.holdsKept = this.kept !== null;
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
      if (waiting && this.kept === kept) {
        this.answer = outcome;
        this.act();
      }
      waiting = false;
    };
    look(kept.number.messageId).then(settle, () => {
      waiting = false;
      this.asking = false;
    });
    this.ports.after(() => settle("pending"), KNOWS_WITHIN_MS);
  }

  /**
   * The card may hold something else now: content that changed is another message, until it is again
   * what the card held. Once emptied, the same words written anew are a message of their own.
   */
  changed(): void {
    const { key, kept } = this;
    if (key === undefined) return;
    const { drafts } = this.ports;
    const record = cardRecord(drafts, key);
    this.holdsKept = kept !== null && record !== null && isStill(kept.record, record);
    if (kept !== null && this.holdsKept) {
      storeNumber(drafts, key, kept.number);
      return;
    }
    this.touched = true;
    if (record === null) this.kept = null;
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
    // The card is empty by now, so what it held is known from its last change.
    const kept = this.holdsKept ? this.kept : null;
    const known = this.touched && this.answer === "written" ? this.answer : this.recall;
    const recall = kept === null ? null : known;
    const number = kept?.number ?? this.number;
    this.kept = null;
    this.holdsKept = false;
    this.number = null;
    this.tell(null);
    if (this.key !== undefined) storeNumber(this.ports.drafts, this.key, null);
    return { number, kept: kept !== null, recall };
  }

  /** Does what the answer asks for, unless the person wrote in the card since. */
  private act(): void {
    const { kept, answer } = this;
    if (kept === null || this.touched || answer === null) return;
    if (answer === "written" || answer === "pending") return this.tell(answer);
    this.kept = null;
    // One the session host never saw is still free; it knows any other one already.
    this.number = answer === "absent" ? kept.number : null;
    this.changed();
    if (answer === "unknown") this.ports.unsure();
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
