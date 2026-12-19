// A turn's whole stretch of the provider's transcript, read forward in bounded chunks of whole
// lines (ADR-0852, section 5). A judgment reads only the last `TURN_TRANSCRIPT_BYTES` of a turn,
// which is enough for its words; a turn's file steps need every call from its start, so this reads
// the whole stretch without holding it in memory at once. The adapter reads each line; this only
// splits the file into lines.
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { isAbsolute } from "node:path";

/** How much of the transcript one read takes and one visit is given, at most. */
export const TURN_TRANSCRIPT_CHUNK_BYTES = 1024 * 1024;
/**
 * The most of a turn's stretch that is read: its last 64 MiB. Seven days of real Claude Code
 * transcripts had no turn longer than 55 MiB (ADR-0852, section 5).
 */
export const TURN_STRETCH_BYTES = 64 * 1024 * 1024;
/** The longest line that is kept; a longer one is passed over and the stretch is not whole. */
export const TURN_LINE_BYTES = 16 * 1024 * 1024;

export interface TurnTranscriptStretch {
  /** The transcript's size when read: where the turn's stretch ends. */
  readonly end: number;
  /**
   * Every line from `start` to the end was given to the visit. False when the stretch was longer
   * than `TURN_STRETCH_BYTES`, so its earliest lines were not read, or a line was longer than
   * `TURN_LINE_BYTES` and was passed over.
   */
  readonly whole: boolean;
}

/**
 * Gives `visit` the turn's transcript from `start` to `end`, whole lines only, in order, at most
 * `TURN_TRANSCRIPT_CHUNK_BYTES` of them at a time. Null when the transcript cannot be read safely
 * or `start` lies past its end; then lines already given are not the whole stretch.
 */
export async function readTurnTranscriptChunks(
  path: string,
  start: number,
  end: number,
  visit: (lines: readonly string[]) => void,
): Promise<TurnTranscriptStretch | null> {
  if (!isAbsolute(path)) return null;
  const handle = await openTranscript(path);
  if (handle === null) return null;
  try {
    const size = await fileSize(handle);
    if (size === null) return null;
    const until = Math.min(end, size);
    if (start > until) return null;
    const from = Math.max(start, until - TURN_STRETCH_BYTES);
    const lines = new LineSplitter(from > start);
    const chunk = Buffer.alloc(Math.min(TURN_TRANSCRIPT_CHUNK_BYTES, Math.max(until - from, 1)));
    for (let at = from; at < until;) {
      const read = await readAt(handle, chunk, Math.min(chunk.length, until - at), at);
      if (read === null || read === 0) return null;
      at += read;
      const complete = lines.push(chunk.subarray(0, read));
      if (complete.length > 0) visit(complete);
    }
    const last = lines.finish();
    if (last.length > 0) visit(last);
    return { end: until, whole: from === start && !lines.passedOver };
  } finally {
    await handle.close();
  }
}

/** Splits bytes into whole lines across chunks, keeping a line's start until its end arrives. */
class LineSplitter {
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  /** The current line is passed over: it began before the stretch or grew past the bound. */
  private skipping: boolean;
  passedOver = false;

  constructor(startsInsideLine: boolean) {
    this.skipping = startsInsideLine;
  }

  push(bytes: Buffer): string[] {
    const lines: string[] = [];
    let at = 0;
    for (let newline = bytes.indexOf(10, at); newline !== -1; newline = bytes.indexOf(10, at)) {
      this.take(bytes.subarray(at, newline));
      if (!this.skipping) lines.push(this.line());
      this.reset();
      at = newline + 1;
    }
    this.take(bytes.subarray(at));
    return lines;
  }

  /** The bytes after the last newline, as the transcript's last line, unless passed over. */
  finish(): string[] {
    const last = this.skipping ? [] : [this.line()];
    this.reset();
    return last;
  }

  private take(bytes: Buffer): void {
    if (this.skipping || bytes.length === 0) return;
    if (this.pendingBytes + bytes.length > TURN_LINE_BYTES) {
      this.passedOver = true;
      this.skipping = true;
      this.pending = [];
      this.pendingBytes = 0;
      return;
    }
    // The chunk buffer is reused for the next read, so a line's start is copied.
    this.pending.push(Buffer.from(bytes));
    this.pendingBytes += bytes.length;
  }

  private line(): string {
    return Buffer.concat(this.pending, this.pendingBytes).toString("utf8");
  }

  private reset(): void {
    this.pending = [];
    this.pendingBytes = 0;
    this.skipping = false;
  }
}

async function openTranscript(path: string): Promise<FileHandle | null> {
  try {
    return await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
}

async function fileSize(handle: FileHandle): Promise<number | null> {
  try {
    const stats = await handle.stat();
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

async function readAt(
  handle: FileHandle,
  buffer: Buffer,
  length: number,
  position: number,
): Promise<number | null> {
  try {
    return (await handle.read(buffer, 0, length, position)).bytesRead;
  } catch {
    return null;
  }
}
