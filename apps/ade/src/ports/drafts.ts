import type { PreparedImage } from "./images";

/** Images that belong to text the user has not sent, kept as the text is. */
export interface DraftImages {
  /**
   * The images kept under the key, in order, or null when they could not be read, which is not the
   * same as none kept. Never rejects.
   */
  readImages(key: string): Promise<readonly PreparedImage[] | null>;
  /**
   * Stores the images in place of the key's earlier ones; no images forget the key. Answers whether
   * they are kept, and never rejects. Images that could not be kept leave none under the key.
   */
  writeImages(key: string, images: readonly PreparedImage[]): Promise<boolean>;
}

/** What one draft's kept images take, and when they were written. */
export interface KeptImages {
  readonly key: string;
  readonly writtenAt: number;
  /** Base64 characters over all its images. */
  readonly characters: number;
}

/** Chooses the drafts that give up their images once those under `written` are stored. */
export type GivesUpImages = (kept: readonly KeptImages[], written: string) => readonly string[];

/** Text the user typed and has not sent, kept across reloads and restarts by key. */
export interface Drafts extends DraftImages {
  read(key: string): string;
  /** Stores the text; an empty text forgets the key. */
  write(key: string, text: string): void;
  /**
   * Stores everything written so far at once, which otherwise waits for a pause in typing. What is
   * new is stored before anything is forgotten, so words that move between two keys in one save are
   * under one of them whenever the app ends. Answers whether the storage took all of it; when it
   * did not, the save forgets nothing, and the next one tries again.
   */
  save(): boolean;
  /**
   * Whether the last save could not store what is written under the key, so it is lost when the app
   * ends before a later save can.
   */
  unkept(key: string): boolean;
  /** Calls `changed` when what `unkept` answers may have changed, until the returned call. */
  watch(changed: () => void): () => void;
}
