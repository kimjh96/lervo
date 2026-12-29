/**
 * The line that starts the list of attached paths at the end of a message's text (Lervo ADE
 * sessions, "Files in a message"). The agent reads the paths with its own tools; the bubble shows
 * them as files.
 */
const FILES_HEADING = "Attached files:";

/** A message's text with its attached paths listed at the end, as the agent receives it. */
export function withAttachedFiles(text: string, paths: readonly string[]): string {
  if (paths.length === 0) return text;
  const list = [FILES_HEADING, ...paths.map((path) => `- ${path}`)].join("\n");
  return text.length === 0 ? list : `${text}\n\n${list}`;
}

const LISTED = /(?:^|\n\n)Attached files:\n((?:- \/[^\n]*(?:\n|$))+)$/;

/**
 * A message's text and the paths listed at its end by `withAttachedFiles`; text without the list
 * comes back whole.
 */
export function attachedFiles(text: string): { text: string; paths: string[] } {
  const match = LISTED.exec(text);
  if (match?.[1] === undefined) return { text, paths: [] };
  const paths = match[1]
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.slice(2));
  return { text: text.slice(0, match.index), paths };
}
