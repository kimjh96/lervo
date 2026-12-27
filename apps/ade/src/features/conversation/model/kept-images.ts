// Where the images of an input card are stored (Lervo ADE sessions, "Keeping"). Each is stored once,
// in a place of its own, and the card's record names them. A change to the card changes the record,
// which is stored at once, so an app that ends at any moment finds what the card held.
import type { Drafts, PreparedImage } from "../../../ports";

/**
 * Where the images of a reply that came back are stored, how many they are, and whether they could
 * not be read. They are the card's from then on, and stay where they are.
 */
export interface LentImages {
  readonly place: string;
  readonly images: number;
  readonly unread: boolean;
}

/** One stored image as a line of a card's record: its index among those of a place, and the place. */
type Kept = string;

interface CardImage {
  readonly id: number;
  readonly image?: PreparedImage;
}

/** The record is stored beside the card's words. */
const recordPlace = (key: string) => `${key}\u0000images`;

const placeOf = (kept: Kept) => kept.slice(kept.indexOf(" ") + 1);

const imagesOf = ({ place, images }: LentImages): Kept[] =>
  Array.from({ length: images }, (_, index) => `${index} ${place}`);

export class KeptImages {
  /** The place of each of the card's images, by its ID. */
  private readonly places = new Map<number, Kept>();
  /** The images that are stored, or on their way there. */
  private readonly stored = new Set<number>();

  constructor(
    private readonly drafts: Drafts,
    private readonly next: () => number,
  ) {}

  /** Gives each image recorded under `key` an ID, in order. */
  recorded(key: string): number[] {
    return this.record(key).map((kept) => this.know(this.next(), kept));
  }

  /** The images `ids` name, without those that are gone; null when some could not be read. */
  async read(ids: readonly number[]): Promise<ReadonlyMap<number, PreparedImage | null> | null> {
    const found = new Map<number, PreparedImage | null>();
    let unread = false;
    await Promise.all(
      ids.map(async (id) => {
        const kept = this.places.get(id) ?? "";
        const images = await this.drafts.readImages(placeOf(kept));
        unread ||= images === null;
        found.set(id, images?.[Number.parseInt(kept, 10)] ?? null);
      }),
    );
    return unread ? null : found;
  }

  /** The images `ids` are those that `lent` says were read, in order. */
  take(ids: readonly number[], lent: readonly LentImages[]): void {
    const read = lent.filter(({ unread }) => !unread).flatMap(imagesOf);
    for (const [at, id] of ids.entries()) {
      const kept = read[at];
      if (kept !== undefined) this.know(id, kept);
    }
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
    const before = this.record(key);
    const held = images.map(({ id }) => this.keptAs(key, id, before));
    const left = unread === undefined ? [] : [...before, ...unread.flatMap(imagesOf)];
    const now = [...new Set([...held, ...left])];
    this.drafts.write(recordPlace(key), now.join("\n"));
    this.drafts.save();
    const refused = images.map(async ({ id, image }, at) => {
      const kept = held[at];
      if (image === undefined || kept === undefined || this.stored.has(id)) return [];
      this.stored.add(id);
      if (await this.drafts.writeImages(placeOf(kept), [image])) return [];
      this.stored.delete(id); // The card's next change tries again.
      return [id];
    });
    const named = new Set(now.map(placeOf));
    for (const place of new Set(before.map(placeOf)))
      if (!named.has(place)) void this.drafts.writeImages(place, []);
    return (await Promise.all(refused)).flat();
  }

  private record(key: string): Kept[] {
    return this.drafts
      .read(recordPlace(key))
      .split("\n")
      .filter((line) => line !== "");
  }

  private know(id: number, kept: Kept): number {
    this.places.set(id, kept);
    this.stored.add(id);
    return id;
  }

  /** Where the image is stored, or will be: a place that the record does not name yet. */
  private keptAs(key: string, id: number, before: readonly Kept[]): Kept {
    let kept = this.places.get(id);
    while (kept === undefined) {
      const free = `0 ${recordPlace(key)}\u0000${this.next()}`;
      if (!before.includes(free)) kept = free;
    }
    this.places.set(id, kept);
    return kept;
  }
}
