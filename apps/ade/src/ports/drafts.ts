/** Text the user typed and has not sent, kept across reloads and restarts by key. */
export interface Drafts {
  read(key: string): string;
  /** Stores the text; an empty text forgets the key. */
  write(key: string, text: string): void;
  /** Stores everything written so far at once, which otherwise waits for a pause in typing. */
  save(): void;
}
