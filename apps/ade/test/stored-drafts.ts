import type { LentImages } from "../src/features/conversation/model/kept-images";
import { localDrafts } from "../src/platform/storage";
import type { Drafts, PreparedImage } from "../src/ports";

/** What was stored, which is all a restart finds. */
export interface Stored {
  readonly words: Map<string, string>;
  readonly images: Map<string, readonly PreparedImage[]>;
}

/** The words stored, without the empty room that the names of starts keep for themselves. */
export const wordsIn = ({ words }: Stored) =>
  [...words.values()].filter((text) => text.trim() !== "");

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
      return true;
    },
    unkept: () => false,
    watch: () => () => undefined,
    readImages: async (key) => stored.images.get(key) ?? [],
    writeImages: async (key, images) => {
      if (images.length === 0) stored.images.delete(key);
      else stored.images.set(key, images);
      return true;
    },
  };
}

/**
 * The app's own storage of drafts over `from`, and `cuts`: what a restart finds when the app ends
 * after each single place it wrote. It refuses what would take it over `room` characters.
 */
export function storageCutAtEachPlace(from?: Stored, room = Infinity) {
  const words = new Map(from?.words);
  const images = new Map(from?.images);
  const cuts: Stored[] = [];
  const wrote = () => void cuts.push({ words: new Map(words), images: new Map(images) });
  const storage: Storage = {
    get length() {
      return words.size;
    },
    key: (index) => [...words.keys()][index] ?? null,
    getItem: (key) => words.get(key) ?? null,
    setItem: (key, value) => {
      const others = [...words].filter(([other]) => other !== key).flat();
      if ([...others, key, value].join("").length > room) throw new Error("QuotaExceededError");
      words.set(key, value);
      wrote();
    },
    removeItem: (key) => {
      if (words.delete(key)) wrote();
    },
    clear: () => words.clear(),
  };
  const imageStore = {
    read: async (key: string) => images.get(key) ?? [],
    write: async (key: string, next: readonly PreparedImage[]) => {
      if (next.length === 0) images.delete(key);
      else images.set(key, next);
      wrote();
    },
  };
  return { drafts: localDrafts(async () => imageStore, storage, { page: null }), cuts };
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
