import type { LentImages } from "../src/features/conversation/model/kept-images";
import type { Drafts, PreparedImage } from "../src/ports";

/** What was stored, which is all a restart finds. */
export interface Stored {
  readonly words: Map<string, string>;
  readonly images: Map<string, readonly PreparedImage[]>;
}

/** The app's drafts. Give another the same `stored` to start the app again. */
export function storedDrafts(
  stored: Stored = { words: new Map(), images: new Map() },
): Drafts & { readonly stored: Stored } {
  const live = new Map(stored.words);
  return {
    stored,
    read: (key) => live.get(key) ?? "",
    write: (key, text) => void (text === "" ? live.delete(key) : live.set(key, text)),
    save: () => {
      stored.words.clear();
      for (const [key, text] of live) stored.words.set(key, text);
    },
    readImages: async (key) => stored.images.get(key) ?? [],
    writeImages: async (key, images) => {
      if (images.length === 0) stored.images.delete(key);
      else stored.images.set(key, images);
      return true;
    },
  };
}

let places = 0;

/** `images` as a card stored them in `drafts`, for the message they leave with. */
export function lentImages(drafts: Drafts, images: readonly PreparedImage[]): LentImages {
  const at = images.map(() => `card\u0000images\u0000${(places += 1)}`);
  const stored = Promise.all(images.map((image, index) => drafts.writeImages(at[index]!, [image])));
  return {
    kept: at.map((place) => `0 ${place}`),
    stored: stored.then((all) => all.every(Boolean)),
    unread: false,
  };
}

/** What a message without images hands on. */
export const noImages: LentImages = { kept: [], stored: Promise.resolve(true), unread: false };
