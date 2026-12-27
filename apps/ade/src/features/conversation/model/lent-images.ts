// Which replies' stored images are a card's own, from when the reply comes back until the card has
// stored them itself (Lervo ADE sessions, "Images in a message"). Only a conversation's card takes
// replies back, so the start screen loads without this.
import type { Drafts } from "../../../ports";

/**
 * Where the images of a reply that came back are stored, how many they are, and whether they could
 * not be read. They are the card's from then on, to store as its own or to read with the next start.
 */
export interface LentImages {
  readonly place: string;
  readonly images: number;
  readonly unread: boolean;
}

type Lent = Pick<LentImages, "place" | "images">;

/** The record a card keeps of the images lent to it. */
export interface LentRecord {
  readonly read: (drafts: Drafts, key: string) => readonly Lent[];
  readonly write: (drafts: Drafts, key: string, lent: readonly Lent[]) => void;
}

const recordPlace = (key: string) => `${key}\u0000lent`;

/** One line for each reply: how many images it has, and where they are. */
const LINE = /^(\d+) (.+)$/gm;

export const lentRecord: LentRecord = {
  read: (drafts, key) =>
    Array.from(drafts.read(recordPlace(key)).matchAll(LINE), ([, images, place = ""]) => ({
      images: Number(images),
      place,
    })),
  write: (drafts, key, lent) =>
    drafts.write(
      recordPlace(key),
      lent.map(({ place, images }) => `${images} ${place}`).join("\n"),
    ),
};
