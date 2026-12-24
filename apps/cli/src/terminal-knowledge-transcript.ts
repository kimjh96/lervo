// What a provider's transcript shows the model received after a delivery (delivery, "Observing
// injection and use"): the hook context in its whole lines from one byte on, each with its place,
// the calls whose result those lines record, and where the model last replied.
import { constants } from "node:fs";
import { open } from "node:fs/promises";

import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";

/** How much of a transcript is held at a time; a longer stretch is read in several pieces. */
const PIECE_BYTES = 16 * 1024 * 1024;
const NEWLINE = 0x0a;

export interface TranscriptContexts {
  /** Where the last whole line ends; the start when none followed it. */
  end: number;
  /** Each text a hook gave the model, and the byte its line starts at. */
  contexts: { at: number; text: string }[];
  /** Those a prompt's hook gave. */
  promptContexts: { at: number; text: string }[];
  /** The byte the last line the model wrote starts at; null when it wrote none. */
  repliedAt: number | null;
  /** The tool use IDs of the calls whose result was recorded. */
  answered: ReadonlySet<string>;
}

/** How a provider's transcript lines are read for what the model received. */
export type TranscriptContextReading = Required<Pick<KnowledgeDeliveryReading, "modelContexts">> &
  Pick<KnowledgeDeliveryReading, "answeredCalls" | "promptContexts" | "modelReplied">;

/**
 * What the transcript's whole lines from `start` show; null when there is no file. Any other failure
 * to read it is thrown, since the file may read later. A line still being written is left for the
 * next read.
 */
export async function readTranscriptContexts(
  path: string,
  start: number,
  reading: TranscriptContextReading,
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
    const promptContexts: TranscriptContexts["promptContexts"] = [];
    const answered = new Set<string>();
    let repliedAt: number | null = null;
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
        const lines = [bytes.toString("utf8", line, stop)];
        for (const text of reading.modelContexts(lines)) contexts.push({ at: end, text });
        for (const text of reading.promptContexts?.(lines) ?? [])
          promptContexts.push({ at: end, text });
        if (reading.modelReplied?.(lines) === true) repliedAt = end;
        for (const call of reading.answeredCalls?.(lines) ?? []) answered.add(call);
        end += stop + 1 - line;
        line = stop + 1;
      }
      rest = bytes.subarray(line);
    }
    return { end, contexts, promptContexts, repliedAt, answered };
  } finally {
    await handle.close();
  }
}
