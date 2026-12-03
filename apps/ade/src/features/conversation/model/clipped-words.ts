/** The start of `text` on one line, at most `limit` characters, cut between words with "…". */
export function clippedWords(text: string, limit: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  const characters = [...line];
  if (characters.length <= limit) return line;
  const start = characters.slice(0, limit).join("");
  // A word that ends at the limit stays whole; one with no space before it is cut where it is.
  const space = characters[limit] === " " ? start.length : start.lastIndexOf(" ");
  return `${space <= 0 ? start : start.slice(0, space)}…`;
}
