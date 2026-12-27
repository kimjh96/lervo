import type { PreparedImage } from "./images";

/** Images that belong to text the user has not sent, kept as the text is. */
export interface DraftImages {
  /**
   * The images kept under the key, in order. It answers none when they cannot be read, and never
   * rejects: whoever counted them says how many are gone.
   */
  readImages(key: string): Promise<readonly PreparedImage[]>;
  /** Stores the images in place of the key's earlier ones; no images forget the key. */
  writeImages(key: string, images: readonly PreparedImage[]): void;
}

/** Text the user typed and has not sent, kept across reloads and restarts by key. */
export interface Drafts extends DraftImages {
  read(key: string): string;
  /** Stores the text; an empty text forgets the key. */
  write(key: string, text: string): void;
  /** Stores everything written so far at once, which otherwise waits for a pause in typing. */
  save(): void;
}
