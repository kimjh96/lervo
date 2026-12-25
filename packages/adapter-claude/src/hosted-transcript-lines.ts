// Claude Code's transcript as lines with their byte places, so a read can mark where it may resume
// and start there again (ADR-0824). A line reader that decodes text first knows no byte places, and
// counting a decoded line's bytes again would miss a `\r` or an invalid UTF-8 sequence.
import { open } from "node:fs/promises";

/** A line longer than this is skipped, so one bad line cannot grow memory. */
export const MAX_LINE_CHARACTERS = 16 * 1024 * 1024;
/** Bytes a line of {@link MAX_LINE_CHARACTERS} UTF-16 code units takes at most in UTF-8. */
export const MAX_LINE_BYTES = 3 * MAX_LINE_CHARACTERS;
const NEWLINE = 0x0a;
/** Bytes one read of the file takes. */
const CHUNK_BYTES = 1024 * 1024;

/** Where a line lies in the transcript: its first byte, and its length with its newline. */
export interface TranscriptLineSpan {
  readonly start: number;
  readonly length: number;
}

export interface TranscriptLine extends TranscriptLineSpan {
  /** The line's bytes without its newline, or undefined for a line longer than the reader holds. */
  readonly bytes: Buffer | undefined;
  /** Whether a newline ends the line; the last line may still be being written. */
  readonly whole: boolean;
}

/**
 * The transcript's lines from byte `start`, oldest first; none when the file cannot be opened. A
 * line longer than `maxLineBytes` is passed over without being held whole. The file opens when the
 * first line is asked for and closes when the lines end or are left, so lines never asked for hold
 * no file: Node fails the process when it collects a file handle still open.
 */
export async function* transcriptLines(
  path: string,
  start: number,
  maxLineBytes: number,
): AsyncGenerator<TranscriptLine> {
  const handle = await open(path, "r").catch(() => null);
  if (handle === null) return;
  try {
    const chunks = handle.createReadStream({ start, highWaterMark: CHUNK_BYTES, autoClose: false });
    yield* linesOf(chunks, start, maxLineBytes);
  } finally {
    await handle.close();
  }
}

async function* linesOf(
  chunks: AsyncIterable<Buffer>,
  start: number,
  maxLineBytes: number,
): AsyncGenerator<TranscriptLine> {
  // The start of a line whose end lies in a later chunk; null once it is too long to hold.
  let pieces: Buffer[] | null = [];
  let held = 0;
  let lineStart = start;
  for await (const chunk of chunks) {
    let from = 0;
    for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, from)) {
      const piece = chunk.subarray(from, at);
      const size = held + piece.length;
      const bytes =
        pieces === null || size > maxLineBytes
          ? undefined
          : pieces.length === 0
            ? piece
            : Buffer.concat([...pieces, piece]);
      yield { start: lineStart, length: size + 1, bytes, whole: true };
      lineStart += size + 1;
      pieces = [];
      held = 0;
      from = at + 1;
    }
    const rest = chunk.subarray(from);
    held += rest.length;
    if (pieces !== null && held <= maxLineBytes) pieces.push(Buffer.from(rest));
    else pieces = null;
  }
  if (held > 0)
    yield {
      start: lineStart,
      length: held,
      bytes: pieces === null ? undefined : Buffer.concat(pieces),
      whole: false,
    };
}

/** The bytes at each of `spans`, or null when the file no longer holds them all. */
export async function transcriptBytesAt(
  path: string,
  spans: readonly TranscriptLineSpan[],
): Promise<Buffer[] | null> {
  const handle = await open(path, "r").catch(() => null);
  if (handle === null) return null;
  try {
    const read: Buffer[] = [];
    for (const span of spans) {
      const bytes = Buffer.alloc(span.length);
      const { bytesRead } = await handle.read(bytes, 0, span.length, span.start);
      if (bytesRead !== span.length) return null;
      read.push(bytes);
    }
    return read;
  } finally {
    await handle.close();
  }
}
