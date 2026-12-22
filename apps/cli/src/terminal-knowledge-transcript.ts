// What a provider's transcript shows the model received after a delivery (delivery, "Observing
// injection and use"): the hook context in its whole lines from one byte on, each with its place.
import { constants } from "node:fs";
import { open } from "node:fs/promises";

/** How much of a transcript is held at a time; a longer stretch is read in several pieces. */
const PIECE_BYTES = 16 * 1024 * 1024;
const NEWLINE = 0x0a;

export interface TranscriptContexts {
  /** Where the last whole line ends; the start when none followed it. */
  end: number;
  /** Each text a hook gave the model, and the byte its line starts at. */
  contexts: { at: number; text: string }[];
}

/**
 * The hook contexts in the transcript's whole lines from `start`; null when there is no file. Any
 * other failure to read it is thrown, since the file may read later. A line still being written is
 * left for the next read.
 */
export async function readTranscriptContexts(
  path: string,
  start: number,
  modelContexts: (transcriptLines: readonly string[]) => string[],
): Promise<TranscriptContexts | null> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (handle === null) return null;
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error("A provider transcript is not a file.");
    const contexts: TranscriptContexts["contexts"] = [];
    let end = start;
    let rest: Buffer = Buffer.alloc(0);
    // The size is taken once, so a transcript that keeps growing cannot keep this read going.
    for (let position = start; position < stats.size;) {
      const piece = Buffer.alloc(Math.min(PIECE_BYTES, stats.size - position));
      const { bytesRead } = await handle.read(piece, 0, piece.length, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      const bytes = Buffer.concat([rest, piece.subarray(0, bytesRead)]);
      let line = 0;
      for (let stop = bytes.indexOf(NEWLINE); stop !== -1; stop = bytes.indexOf(NEWLINE, line)) {
        for (const text of modelContexts([bytes.toString("utf8", line, stop)]))
          contexts.push({ at: end, text });
        end += stop + 1 - line;
        line = stop + 1;
      }
      rest = bytes.subarray(line);
    }
    return { end, contexts };
  } finally {
    await handle.close();
  }
}
