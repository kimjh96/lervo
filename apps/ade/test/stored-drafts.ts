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
