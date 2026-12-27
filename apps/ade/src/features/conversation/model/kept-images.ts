// Where the images of an input card are stored (Lervo ADE sessions, "Keeping"). Each is stored once,
// in a place of its own, and a record names them: the card's, then that of the reply or start they
// leave with. Records are stored at once and images never move, so an app that ends at any moment
// finds each image under whichever held it.
import type { Drafts, PreparedImage } from "../../../ports";

/** One stored image as a line of a record: its index among those of a place, and the place. */
export type Kept = string;

/**
 * Stored images as one holder hands them to another, which is then the one that forgets them. They
 * stay where they are.
 */
export interface LentImages {
  readonly kept: readonly Kept[];
  /** Whether all of them are stored, once the Mac has answered. */
  readonly stored: Promise<boolean>;
  /** Whether they could not be read, so whoever takes them has only their names. */
  readonly unread: boolean;
}

interface CardImage {
  readonly id: number;
  readonly image?: PreparedImage;
}

/** Where the record of `key`'s images is stored, beside the card's words. */
export const imagesRecord = (key: string) => `${key}\u0000images`;

const placeOf = (kept: Kept) => kept.slice(kept.indexOf(" ") + 1);

/** The images recorded under `key`, in order. */
export const recordedImages = (drafts: Drafts, key: string): Kept[] =>
  drafts
    .read(imagesRecord(key))
    .split("\n")
    .filter((line) => line !== "");

/** Records `kept` as the images under `key`, and no others. */
export const recordImages = (drafts: Drafts, key: string, kept: readonly Kept[]): void =>
  drafts.write(imagesRecord(key), kept.join("\n"));

/** One stored image: null when it is gone, undefined when it could not be read. */
export async function readKept(
  drafts: Drafts,
  kept: Kept,
): Promise<PreparedImage | null | undefined> {
  const images = await drafts.readImages(placeOf(kept));
  return images === null ? undefined : (images[Number.parseInt(kept, 10)] ?? null);
}

/** Forgets the images `kept` names, except in a place that `named` still names. */
export function forgetImages(
  drafts: Drafts,
  kept: readonly Kept[],
  named: readonly Kept[] = [],
): void {
  const held = new Set(named.map(placeOf));
  for (const place of new Set(kept.map(placeOf)))
    if (!held.has(place)) void drafts.writeImages(place, []);
}

export class KeptImages {
  /** The place of each of the card's images, by its ID. */
  private readonly places = new Map<number, Kept>();
  /** Whether each image that was given to the Mac is stored, once it has answered. */
  private readonly stored = new Map<number, Promise<boolean>>();
  /** What left with a message, which the card no longer forgets. */
  private readonly lent = new Set<Kept>();

  /** `next` numbers the card's images; `name` names a place as no other is, also after a restart. */
  constructor(
    private readonly drafts: Drafts,
    private readonly next: () => number,
    private readonly name: () => string,
  ) {}

  /** Gives each image recorded under `key` an ID, in order. */
  recorded(key: string): number[] {
    return recordedImages(this.drafts, key).map((kept) => {
      const id = this.next();
      this.know(id, kept, Promise.resolve(true));
      return id;
    });
  }

  /** The images `ids` name, without those that are gone; null when some could not be read. */
  async read(ids: readonly number[]): Promise<ReadonlyMap<number, PreparedImage | null> | null> {
    const found = new Map<number, PreparedImage | null>();
    await Promise.all(
      ids.map(async (id) => {
        const image = await readKept(this.drafts, this.places.get(id) ?? "");
        if (image !== undefined) found.set(id, image);
      }),
    );
    return found.size < ids.length ? null : found;
  }

  /** Hands the stored images of `images` to the message they leave with. */
  lend(key: string | undefined, images: readonly CardImage[]): LentImages {
    if (key === undefined) return { kept: [], stored: Promise.resolve(true), unread: false };
    const kept = images.map(({ id }) => this.keptAs(key, id));
    for (const line of kept) this.lent.add(line);
    const stored = Promise.all(images.map((image) => this.store(key, image)));
    return { kept, stored: stored.then((all) => all.every(Boolean)), unread: false };
  }

  /**
   * `images` are those that `lent` says were read, in order. One the Mac refused is stored again.
   * Answers an ID for each that `lent` names after them, which is still to be read.
   */
  take(images: readonly CardImage[], lent: readonly LentImages[]): number[] {
    const read = lent
      .filter(({ unread }) => !unread)
      .flatMap(({ kept, stored }) => kept.map((line) => ({ line, stored })));
    for (const [at, { id, image }] of images.entries()) {
      const from = read[at];
      if (from === undefined || image === undefined) continue;
      const { line, stored } = from;
      this.know(
        id,
        line,
        stored.then((kept) => kept || this.drafts.writeImages(placeOf(line), [image])),
      );
    }
    return read.slice(images.length).map(({ line, stored }) => {
      const id = this.next();
      this.know(id, line, stored);
      return id;
    });
  }

  /** Those of `held` stored elsewhere than `images` are: the app may have ended with both naming one. */
  others<Held extends CardImage>(held: readonly Held[], images: readonly CardImage[]): Held[] {
    const taken = new Set(images.map(({ id }) => this.places.get(id)));
    return held.filter(({ id }) => {
      const place = this.places.get(id);
      return place === undefined || !taken.has(place);
    });
  }

  /**
   * Records `images` as those under `key`, stores the ones that are not yet, and forgets the places
   * no longer named. With `unread`, what the record names stays in it, and so do those of `unread`
   * that could not be read. Answers the IDs of the images that could not be stored.
   */
  async keep(
    key: string,
    images: readonly CardImage[],
    unread?: readonly LentImages[],
  ): Promise<readonly number[]> {
    const before = recordedImages(this.drafts, key);
    const held = images.map(({ id }) => this.keptAs(key, id));
    const back = (unread ?? []).filter((lent) => lent.unread).flatMap(({ kept }) => kept);
    const now = [...new Set([...held, ...(unread === undefined ? [] : before), ...back])];
    recordImages(this.drafts, key, now);
    this.drafts.save();
    const storing = images.map((image) => this.store(key, image));
    forgetImages(this.drafts, before, [...now, ...this.lent]);
    const stored = await Promise.all(storing);
    return images.flatMap(({ id }, at) => (stored[at] === true ? [] : [id]));
  }

  /** Stores an image once it is prepared, and answers whether it is kept. */
  private async store(key: string, { id, image }: CardImage): Promise<boolean> {
    let storing = this.stored.get(id);
    if (storing === undefined) {
      if (image === undefined) return true;
      storing = this.drafts.writeImages(placeOf(this.keptAs(key, id)), [image]);
      this.stored.set(id, storing);
    }
    if (await storing) return true;
    this.stored.delete(id); // The card's next change tries again.
    return false;
  }

  private know(id: number, kept: Kept, stored: Promise<boolean>): void {
    this.places.set(id, kept);
    this.stored.set(id, stored);
    this.lent.delete(kept);
  }

  /** Where the image is stored, or will be. */
  private keptAs(key: string, id: number): Kept {
    const kept = this.places.get(id) ?? `0 ${imagesRecord(key)}\u0000${this.name()}`;
    this.places.set(id, kept);
    return kept;
  }
}
