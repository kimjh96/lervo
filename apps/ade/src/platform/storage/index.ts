import type { Drafts } from "../../ports/drafts";
import type { DraftImageStore } from "./draft-images";

const PREFIX = "lervo.draft.";
/** Drafts kept at most; storing another forgets the one written longest ago. */
const MAX_DRAFTS = 64;
/** The longest draft kept, in UTF-16 code units; longer text keeps its first part. */
const MAX_DRAFT_LENGTH = 64 * 1024;
/** How long typing pauses before its draft is stored, so keystrokes do not each write. */
const SAVE_AFTER_MS = 400;

interface Entry {
  readonly text: string;
  readonly writtenAt: number;
}

function parse(value: string | null): Entry | null {
  if (value === null) return null;
  try {
    const entry: unknown = JSON.parse(value);
    if (entry === null || typeof entry !== "object") return null;
    const { text, writtenAt } = entry as Record<string, unknown>;
    return typeof text === "string" && typeof writtenAt === "number" ? { text, writtenAt } : null;
  } catch {
    return null;
  }
}

/**
 * Drafts in the webview's local storage, which persists with the app's data (ADE quality, "No
 * user input is lost"). Writes are coalesced: a draft is stored once typing pauses, and every
 * unsaved draft is stored when the page hides or unloads, or when `save` asks for it. At most 64
 * drafts of at most 64 Ki code units each are kept. The storage takes one draft at a time and the
 * app may end between two, so a save stores what is new before it forgets anything: words that move
 * from one key to another are always under one of them. A full storage refuses some of that; what is
 * forgotten then makes room, and when even that is too little nothing is forgotten, and the next
 * save tries again. Images are kept apart, by the part that `loadImages` brings with the first one
 * read or written; why one could not be read or kept goes to the webview's log. Returns the drafts
 * and the function that stops saving.
 */
export function localDrafts(
  loadImages: () => Promise<DraftImageStore>,
  storage: Storage = localStorage,
  options: {
    readonly now?: () => number;
    readonly schedule?: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
    readonly cancel?: (timer: ReturnType<typeof setTimeout>) => void;
    readonly page?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
  } = {},
): Drafts & { dispose(): void } {
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? setTimeout;
  const cancel = options.cancel ?? clearTimeout;
  const page = options.page === undefined ? globalThis : options.page;
  let images: Promise<DraftImageStore> | null = null;
  // A load that fails is tried again by the next call.
  const loaded = () =>
    (images ??= loadImages().catch((failure: unknown) => {
      images = null;
      throw failure;
    }));
  /** What was written since the last save, and what is left of the saves the storage refused. */
  let unsaved = new Map<string, string>();
  let refused: Map<string, string>[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether a draft was stored that was not before, so there may be too many. */
  let fresh = false;

  const trim = () => {
    const stored: { key: string; writtenAt: number }[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(PREFIX) === true)
        stored.push({ key, writtenAt: parse(storage.getItem(key))?.writtenAt ?? 0 });
    }
    stored.sort((left, right) => left.writtenAt - right.writtenAt);
    for (const { key } of stored.slice(0, Math.max(0, stored.length - MAX_DRAFTS)))
      storage.removeItem(key);
  };
  /** Stores each entry, or forgets those without one; answers those the storage refused. */
  const put = (entries: readonly (readonly [key: string, entry: string | null])[]) =>
    entries.filter(([key, entry]) => {
      try {
        if (entry === null) storage.removeItem(PREFIX + key);
        else {
          fresh ||= storage.getItem(PREFIX + key) === null;
          storage.setItem(PREFIX + key, entry);
        }
        return false;
      } catch {
        return true;
      }
    });
  const entryOf = (text: string): string =>
    JSON.stringify({ text: text.slice(0, MAX_DRAFT_LENGTH), writtenAt: now() } satisfies Entry);
  /** Stores one save; answers what is left of it when the storage has no room for all of it. */
  const store = (save: ReadonlyMap<string, string>): Map<string, string> | null => {
    const texts = [...save].filter(([, text]) => text !== "");
    const forgotten = [...save.keys()].filter((key) => save.get(key) === "");
    const late = put(texts.map(([key, text]) => [key, entryOf(text)]));
    const rest = [...forgotten.map((key) => [key, null] as const), ...late];
    const before = rest.map(([key]) => [key, storage.getItem(PREFIX + key)] as const);
    if (put(rest).length === 0) return null;
    // What the second try stored goes first, so what it forgot has its room again.
    put(before.reverse());
    return new Map(rest.map(([key]) => [key, save.get(key) ?? ""]));
  };
  /** Answers whether the storage took all that was written since the last save. */
  const flush = (): boolean => {
    if (timer !== undefined) cancel(timer);
    timer = undefined;
    refused = refused.flatMap((save) => store(save) ?? []);
    const left = store(unsaved);
    unsaved = new Map();
    if (left !== null) refused.push(left);
    if (fresh) trim();
    fresh = false;
    return left === null;
  };
  page?.addEventListener("pagehide", flush);
  page?.addEventListener("visibilitychange", flush);

  return {
    read: (key) =>
      [unsaved, ...refused].find((save) => save.has(key))?.get(key) ??
      parse(storage.getItem(PREFIX + key))?.text ??
      "",
    write(key, text) {
      // A refused save goes on with what is new under one of its keys, so it still forgets nothing
      // before the storage has all of it.
      const again = refused.filter((save) => save.has(key));
      refused = refused.filter((save) => !again.includes(save));
      unsaved = new Map([...again.flatMap((save) => [...save]), ...unsaved]);
      unsaved.delete(key); // Stored, or forgotten, in the order written last.
      unsaved.set(key, text);
      if (timer !== undefined) cancel(timer);
      timer = schedule(flush, SAVE_AFTER_MS);
    },
    save: flush,
    async readImages(key) {
      try {
        return await (await loaded()).read(key);
      } catch (failure) {
        console.warn("draft_images_unreadable", failure);
        return null;
      }
    },
    async writeImages(key, next) {
      try {
        await (await loaded()).write(key, next);
        return true;
      } catch (failure) {
        console.warn("draft_images_unkept", failure);
        return false;
      }
    },
    dispose() {
      flush();
      page?.removeEventListener("pagehide", flush);
      page?.removeEventListener("visibilitychange", flush);
    },
  };
}

export { localLists } from "./lists";
export { localProjects } from "./projects";
