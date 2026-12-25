// ADR-0966: the text one commit wrote, as a judgment reads it. A commit's files are unified diffs;
// this module splits them into parts one call can read, and answers whether a quote is in a line
// the commit wrote. It reads the diff's form only, never what a line says.

/** One file a commit wrote, as its unified diff. */
export interface WrittenFile {
  path: string;
  diff: string;
}

/** The parts one judgment reads, and what no call could read. */
export interface WrittenParts {
  parts: WrittenFile[][];
  /** Files with a stretch of the diff left out, because one line of it is longer than a part. */
  notRead: string[];
}

/** The pieces of one diff that each fit `limit` with the diff's own head, cut at hunks, then lines. */
function fileParts(file: WrittenFile, limit: number): { parts: WrittenFile[]; cut: boolean } {
  if (file.diff.length <= limit) return { parts: [file], cut: false };
  const [head = "", ...hunks] = file.diff.split(/^(?=@@ )/mu);
  const room = limit - head.length;
  if (room <= 0) return { parts: [], cut: true };
  const parts: WrittenFile[] = [];
  let cut = false;
  let body = "";
  const close = () => {
    if (body !== "") parts.push({ path: file.path, diff: head + body });
    body = "";
  };
  const add = (text: string) => {
    if (body.length + text.length > room) close();
    body += text;
  };
  for (const hunk of hunks) {
    if (hunk.length <= room) {
      add(hunk);
      continue;
    }
    for (const line of hunk.split(/(?<=\n)/u)) {
      if (line.length > room) cut = true;
      else add(line);
    }
  }
  close();
  return { parts, cut };
}

/** The files in parts of at most `limit` characters, in order; a file shares a part when it fits. */
export function writtenParts(files: readonly WrittenFile[], limit: number): WrittenParts {
  const parts: WrittenFile[][] = [];
  const notRead: string[] = [];
  let size = 0;
  for (const file of files) {
    const split = fileParts(file, limit);
    if (split.cut) notRead.push(file.path);
    for (const piece of split.parts) {
      const last = parts.at(-1);
      if (last === undefined || size + piece.diff.length > limit) {
        parts.push([piece]);
        size = piece.diff.length;
      } else {
        last.push(piece);
        size += piece.diff.length;
      }
    }
  }
  return { parts, notRead };
}

/** The lines a diff added, without their marks. */
function writtenLines(diff: string): string[] {
  return diff
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++ "))
    .map((line) => line.slice(1));
}

/** The quote as it stands in one line the diff added, or null when no added line holds it. */
export function writtenQuote(diff: string, quote: string): string | null {
  const lines = writtenLines(diff);
  // A judgment may copy the line's diff mark with it.
  for (const words of [quote.trim(), quote.trim().replace(/^\+/u, "").trim()])
    if (words !== "" && lines.some((line) => line.includes(words))) return words;
  return null;
}
