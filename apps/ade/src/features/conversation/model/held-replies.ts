// The replies on their way as the app stores them, so one that ends at once still has their words.
import type { Drafts, PreparedImage } from "../../../ports";
import type { LentImages } from "./kept-images";

/** A stored reply: its number, when it left the card, its message, and whom it goes to. */
export interface HeldReply {
  readonly messageId: string | undefined;
  readonly sentAtMs: number;
  readonly text: string;
  /** Everyone a reply that mentions agents goes to, in order, once that is known. */
  readonly to: readonly string[];
  /** Those of them that have it. */
  readonly has: readonly string[];
  /** How many images it has. They are stored apart, so the app can say when some are gone. */
  readonly images: number;
}

/**
 * A stored reply's first line: its number, or `-` without one, when it left the card, whom it goes
 * to, who has it, and how many images it has.
 */
const FIRST_LINE = /^(msg_[0-9a-f]{24}|-) (\d+) to=([\w,]*) has=([\w,]*) images=(\d+)\n/u;

const firstLine = ({ messageId, sentAtMs, to, has, images }: HeldReply) =>
  `${messageId ?? "-"} ${sentAtMs} to=${to.join()} has=${has.join()} images=${images}`;

const agentsIn = (list: string | undefined) => (list ?? "").split(",").filter((id) => id !== "");

/**
 * Where a conversation's `index`th reply is stored. Each has a place of its own, so a message too
 * long to store whole keeps its first part, as a draft does, and never costs another its words.
 */
const placeOf = (draftKey: string, index: number) =>
  `${draftKey}\u0000sending${index === 0 ? "" : `\u0000${index}`}`;

/** Where a conversation's reply that left the card at `sentAtMs` keeps its images. */
const imagesPlace = (draftKey: string, sentAtMs: number) =>
  `${draftKey}\u0000sending\u0000${sentAtMs}`;

/** The stored replies, in the order they were sent. */
function readHeld(drafts: Drafts, draftKey: string): HeldReply[] {
  const held: HeldReply[] = [];
  for (let index = 0; ; index += 1) {
    const stored = drafts.read(placeOf(draftKey, index));
    const [line, messageId, sentAt, to, has, images] = FIRST_LINE.exec(stored) ?? [];
    if (line === undefined) return held;
    held.push({
      messageId: messageId === "-" ? undefined : messageId,
      sentAtMs: Number(sentAt),
      text: stored.slice(line.length),
      to: agentsIn(to),
      has: agentsIn(has),
      images: Number(images),
    });
  }
}

/** Stores `replies` in place of the ones stored before. */
function writeHeld(drafts: Drafts, draftKey: string, replies: readonly HeldReply[]): void {
  replies.forEach((reply, index) =>
    drafts.write(placeOf(draftKey, index), `${firstLine(reply)}\n${reply.text}`),
  );
  for (
    let index = replies.length;
    FIRST_LINE.test(drafts.read(placeOf(draftKey, index)));
    index += 1
  )
    drafts.write(placeOf(draftKey, index), "");
}

/** One conversation's replies on their way, as stored. Without a draft key nothing is. */
export class HeldReplies {
  /** The replies whose images are stored, by when they left the card. */
  private readonly withImages = new Set<number>();

  constructor(
    private readonly drafts: Drafts,
    private readonly draftKey: string | undefined,
  ) {}

  /** The replies the app held when it ended, in the order they were sent. */
  read(): readonly HeldReply[] {
    if (this.draftKey === undefined) return [];
    const held = readHeld(this.drafts, this.draftKey);
    for (const { images, sentAtMs } of held) if (images > 0) this.withImages.add(sentAtMs);
    return held;
  }

  /** Stores `replies` in place of the ones before, and forgets the images of every other. */
  write(replies: readonly HeldReply[]): void {
    if (this.draftKey === undefined) return;
    writeHeld(this.drafts, this.draftKey, replies);
    for (const sentAtMs of this.withImages) {
      if (replies.some((reply) => reply.sentAtMs === sentAtMs)) continue;
      this.withImages.delete(sentAtMs);
      void this.drafts.writeImages(imagesPlace(this.draftKey, sentAtMs), []);
    }
  }

  /** Hands the stored images of `replies` over, which this then neither reads nor forgets. */
  lend(
    replies: readonly (Pick<HeldReply, "sentAtMs" | "images"> & { readonly unread: boolean })[],
  ): readonly LentImages[] {
    return replies.flatMap(({ sentAtMs, images, unread }) =>
      this.draftKey !== undefined && this.withImages.delete(sentAtMs)
        ? [{ place: imagesPlace(this.draftKey, sentAtMs), images, unread }]
        : [],
    );
  }

  /** Puts what was written on disk now. */
  save(): void {
    this.drafts.save();
  }

  /** The images still stored for the reply that left the card at `sentAtMs`; null when unreadable. */
  async readImages(sentAtMs: number): Promise<readonly PreparedImage[] | null> {
    if (this.draftKey === undefined) return [];
    return this.drafts.readImages(imagesPlace(this.draftKey, sentAtMs));
  }

  /**
   * Stores a reply's images, and answers whether they are kept. The reply goes either way: its count
   * of them says what is missing if the app ends before it went.
   */
  async writeImages(sentAtMs: number, images: readonly PreparedImage[]): Promise<boolean> {
    if (this.draftKey === undefined) return true;
    this.withImages.add(sentAtMs);
    const kept = await this.drafts.writeImages(imagesPlace(this.draftKey, sentAtMs), images);
    // Nothing is stored to hand over, so a card that takes the reply back stores them itself.
    if (!kept) this.withImages.delete(sentAtMs);
    return kept;
  }
}
