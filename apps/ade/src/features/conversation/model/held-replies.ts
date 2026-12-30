// The replies on their way as the app stores them, so one that ends at once still has their words.
import type { Drafts, PreparedImage } from "../../../ports";
import { storedNumber, storeNumber } from "./card-number";
import { attachedFiles } from "./message-files";
import { recordedFiles, recordFiles } from "./kept-files";
import {
  forgetImages,
  type Kept,
  type LentImages,
  readKept,
  recordedImages,
  recordImages,
} from "./kept-images";

/** A stored reply: its number, when it left the card, its message, and whom it goes to. */
export interface HeldReply {
  readonly messageId: string | undefined;
  readonly sentAtMs: number;
  readonly text: string;
  /** Everyone a reply that mentions agents goes to, in order, once that is known. */
  readonly to: readonly string[];
  /** Those of them that have it. */
  readonly has: readonly string[];
  /** How many images it left the card with, so the app can say when some are gone. */
  readonly images: number;
  /** Where they are stored: the places the card kept them in, which are the reply's from then on. */
  readonly kept: readonly Kept[];
}

/**
 * A stored reply's first line: its number, or `-` without one, when it left the card, whom it goes
 * to, who has it, and how many images it has. Its form stays as it is, since a version that cannot
 * read the line finds no reply there and stores its next one over the words.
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

/** Where an older version stored the images of a reply that left the card at `sentAtMs`. */
const keptBefore = (draftKey: string, sentAtMs: string | undefined, images: string | undefined) =>
  Array.from(
    { length: Number(images) },
    (_, index): Kept => `${index} ${draftKey}\u0000sending\u0000${sentAtMs}`,
  );

/**
 * Where the images of the reply at `place` are, recorded beside it after when it left the card. An
 * older version stores replies without that record, also over one that has it.
 */
function keptAt(drafts: Drafts, place: string, sentAt: string | undefined): Kept[] | undefined {
  const [of, ...kept] = recordedImages(drafts, place);
  return of === sentAt ? kept : undefined;
}

/** The stored replies, in the order they were sent. */
function readHeld(drafts: Drafts, draftKey: string): HeldReply[] {
  const held: HeldReply[] = [];
  for (let index = 0; ; index += 1) {
    const place = placeOf(draftKey, index);
    const stored = drafts.read(place);
    const [line, messageId, sentAt, to, has, images] = FIRST_LINE.exec(stored) ?? [];
    if (line === undefined) return held;
    held.push({
      messageId: messageId === "-" ? undefined : messageId,
      sentAtMs: Number(sentAt),
      text: stored.slice(line.length),
      to: agentsIn(to),
      has: agentsIn(has),
      images: Number(images),
      kept: keptAt(drafts, place, sentAt) ?? keptBefore(draftKey, sentAt, images),
    });
  }
}

/** Stores `replies` in place of the ones stored before. */
function writeHeld(drafts: Drafts, draftKey: string, replies: readonly HeldReply[]): void {
  replies.forEach((reply, index) => {
    const place = placeOf(draftKey, index);
    const { kept, sentAtMs } = reply;
    recordImages(drafts, place, kept.length === 0 ? [] : [String(sentAtMs), ...kept]);
    drafts.write(place, `${firstLine(reply)}\n${reply.text}`);
  });
  for (
    let index = replies.length;
    FIRST_LINE.test(drafts.read(placeOf(draftKey, index)));
    index += 1
  ) {
    drafts.write(placeOf(draftKey, index), "");
    recordImages(drafts, placeOf(draftKey, index), []);
  }
}

/**
 * Whether the card's draft is `reply`, or what the app had not yet cleared of it. The number says so
 * too when the disk kept the draft as it was before its last words.
 */
function stillInCard(drafts: Drafts, draftKey: string, reply: HeldReply): boolean {
  const number = storedNumber(drafts, draftKey);
  if (number !== null && number.messageId === reply.messageId) return true;
  const { text, paths } = attachedFiles(reply.text);
  return (
    drafts.read(draftKey).trim() === text &&
    recordedImages(drafts, draftKey).every((image) => reply.kept.includes(image)) &&
    recordedFiles(drafts, draftKey).every(({ path }) => paths.includes(path))
  );
}

/** One conversation's replies on their way, as stored. Without a draft key nothing is. */
export class HeldReplies {
  /** The images the stored replies name, which this forgets once none does. */
  private kept: readonly Kept[] = [];

  constructor(
    private readonly drafts: Drafts,
    private readonly draftKey: string | undefined,
  ) {}

  /**
   * The replies the app held when it ended, in the order they were sent. When it ended before the
   * card had let go of one, the card lets go now, so no one finds there what is already on its way.
   */
  read(): readonly HeldReply[] {
    if (this.draftKey === undefined) return [];
    const held = readHeld(this.drafts, this.draftKey);
    if (held.some((reply) => stillInCard(this.drafts, this.draftKey ?? "", reply))) {
      recordImages(this.drafts, this.draftKey, []);
      recordFiles(this.drafts, this.draftKey, []);
      this.drafts.write(this.draftKey, "");
      storeNumber(this.drafts, this.draftKey, null);
    }
    this.kept = held.flatMap(({ kept }) => kept);
    return held;
  }

  /** Stores `replies` in place of the ones before, and forgets the images of every other. */
  write(replies: readonly HeldReply[]): void {
    if (this.draftKey === undefined) return;
    writeHeld(this.drafts, this.draftKey, replies);
    const named = replies.flatMap(({ kept }) => kept);
    // Nothing stored names an image that is forgotten, whenever the app ends.
    if (this.kept.some((line) => !named.includes(line))) this.drafts.save();
    forgetImages(this.drafts, this.kept, named);
    this.kept = named;
  }

  /** Hands the stored images of `replies` over, which this then no longer forgets. */
  lend(replies: readonly LentImages[]): readonly LentImages[] {
    const lent = replies.filter(({ kept }) => kept.length > 0);
    const names = new Set(lent.flatMap(({ kept }) => kept));
    this.kept = this.kept.filter((line) => !names.has(line));
    return lent.map(({ kept, stored, unread }) => ({ kept, stored, unread }));
  }

  /** Puts what was written on disk now. */
  save(): void {
    this.drafts.save();
  }

  /** Those of `kept` that are still stored, with their images; null when some are unreadable. */
  async readImages(
    kept: readonly Kept[],
  ): Promise<{ readonly images: PreparedImage[]; readonly kept: Kept[] } | null> {
    const read = await Promise.all(kept.map((line) => readKept(this.drafts, line)));
    if (read.includes(undefined)) return null;
    return {
      images: read.flatMap((image) => image ?? []),
      kept: kept.filter((_, at) => read[at] !== null),
    };
  }
}
