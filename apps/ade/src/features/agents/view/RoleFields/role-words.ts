/** A role's words as a sheet edits them. */
export interface RoleWords {
  readonly name: string;
  readonly description: string;
}

/** Whether a role's words are filled in. */
export const wordsReady = (words: RoleWords): boolean =>
  words.name.trim() !== "" && words.description.trim() !== "";
