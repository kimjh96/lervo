// ADR-0854: the agent's new words a tool call's line check reads. A check reads the transcript
// from where the session's last check stopped to its size now, whole lines only, and at most
// `LINE_CHECK_BYTES`. Words before the last prompt it finds ended an earlier turn, whose `Stop`
// judges them; the words after it are the running turn's.
import { open } from "node:fs/promises";

import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";

/** The most one check reads; words before that in a longer stretch are unchecked. */
export const LINE_CHECK_BYTES = 512 * 1024;
const NEWLINE = 0x0a;

/** The running turn's new lines, where they are, and what of the stretch no check reads. */
export interface LineWords {
  /** Where the new words start: the stretch's start, or the line after its last prompt. */
  start: number;
  /** Where the whole lines read end; the session's next check starts there. */
  end: number;
  lines: string[];
  /** Where each of `lines` starts in the transcript. */
  starts: number[];
  /** Bytes of the running turn's words this check does not read: the stretch was too long. */
  skipped: number;
}

async function readRange(path: string, start: number, end: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(end - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * The words of `path` from `from` to `size`. A read that starts inside a line drops that part
 * line; a last line not yet ended is left for the next check. When the stretch was longer than one
 * read and no prompt was found in what was read, the running turn's words before the read are
 * counted as skipped; when a prompt was found, those earlier bytes were an earlier turn's.
 */
export async function lineWordsSince(
  path: string,
  from: number,
  size: number,
  reading: Pick<KnowledgeDeliveryReading, "turnPrompt">,
): Promise<LineWords> {
  const readFrom = Math.max(from, size - LINE_CHECK_BYTES);
  const bytes = await readRange(path, readFrom, size);
  const whole = bytes.lastIndexOf(NEWLINE) + 1;
  const offsets: number[] = [];
  for (let at = 0; at < whole; at = bytes.indexOf(NEWLINE, at) + 1) offsets.push(at);
  // A read that starts inside a line drops that part line.
  const first = readFrom === from ? 0 : 1;
  const lines = offsets.slice(first).map((at, position) => ({
    at,
    text: bytes.subarray(at, (offsets[first + position + 1] ?? whole) - 1).toString("utf8"),
  }));
  const prompt =
    reading.turnPrompt === undefined
      ? -1
      : lines.findLastIndex((line) => reading.turnPrompt!(line.text) !== null);
  const turn = lines.slice(prompt + 1);
  const start = readFrom + (turn[0]?.at ?? whole);
  return {
    start: prompt >= 0 || first === 0 ? start : from,
    end: readFrom + whole,
    lines: turn.map((line) => line.text),
    starts: turn.map((line) => readFrom + line.at),
    skipped: prompt >= 0 || first === 0 ? 0 : start - from,
  };
}
