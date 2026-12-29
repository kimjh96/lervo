// Words that come back to an input card, before what was written since (Lervo ADE sessions, "Keeping").

/** Whether `text` is all of `all`, or whole paragraphs of it. */
const says = (all: string, text: string) =>
  `\n\n${all.trim()}\n\n`.includes(`\n\n${text.trim()}\n\n`);

/**
 * `texts` in order. One that holds all before it stands for them, since the app may have ended with
 * the words both where they came from and where they went.
 */
export const joinedWords = (texts: readonly string[]): string =>
  texts
    .filter(Boolean)
    .reduce((all, text) => (all === "" || says(text, all) ? text : `${all}\n\n${text}`), "");
