// A turn's whole stretch of the provider's transcript, read forward in bounded chunks of whole
// lines (ADR-0852, section 5). A turn's file steps need every call from its start, and its judgment
// every message, so this reads the whole stretch without holding it in memory at once. The adapter
// reads each line; this only splits the file into lines.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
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
 * What reading a turn's transcript came to. `unreadable`: these bytes can never be read as the
 * turn's words, because the path is relative, names nothing (`ENOENT`, `ENOTDIR`), is a link or
 * no regular file, or ends before `start`. `failed`: the read itself failed, for example a denied
 * permission, no free descriptor, or a file cut while it was read, which can pass, so the same read
 * may succeed later (ADR-0852).
 */
export type TurnTranscriptOutcome<T> =
  ({ status: "read" } & T) | { status: "unreadable" } | { status: "failed"; code: string | null };

/** Errors that say the path names no file to read, so trying again reads nothing either. */
const TRANSCRIPT_GONE = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

/** A whole line of the transcript, with the byte it starts at. */
export interface TurnTranscriptLine {
  readonly text: string;
  readonly start: number;
}

/**
 * Gives `visit` the turn's transcript from `start` to `end`, or to the file's end, whole lines only,
 * in order, at most `TURN_TRANSCRIPT_CHUNK_BYTES` of them at a time. Unless the stretch was `read`,
 * lines already given are not all of it.
 */
export async function visitTurnTranscript(
  path: string,
  start: number,
  end: number | undefined,
  visit: (lines: readonly TurnTranscriptLine[]) => void,
): Promise<TurnTranscriptOutcome<TurnTranscriptStretch>> {
  if (!isAbsolute(path)) return { status: "unreadable" };
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile()) return { status: "unreadable" };
    const until = Math.min(end ?? stats.size, stats.size);
    if (start > until) return { status: "unreadable" };
    const from = Math.max(start, until - TURN_STRETCH_BYTES);
    const lines = new LineSplitter(from, from > start);
    const chunk = Buffer.alloc(Math.min(TURN_TRANSCRIPT_CHUNK_BYTES, Math.max(until - from, 1)));
    for (let at = from; at < until;) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, until - at), at);
      if (bytesRead === 0) return { status: "failed", code: null };
      at += bytesRead;
      const complete = lines.push(chunk.subarray(0, bytesRead));
      if (complete.length > 0) visit(complete);
    }
    const last = lines.finish();
    if (last.length > 0) visit(last);
    return { status: "read", end: until, whole: from === start && !lines.passedOver };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // An error without a code is the visit's own, not the file's.
    if (code === undefined) throw error;
    return TRANSCRIPT_GONE.has(code) ? { status: "unreadable" } : { status: "failed", code };
  } finally {
    await handle?.close();
  }
}

/** {@link visitTurnTranscript} for the lines' text alone; null unless the stretch was read. */
export async function readTurnTranscriptChunks(
  path: string,
  start: number,
  end: number,
  visit: (lines: readonly string[]) => void,
): Promise<TurnTranscriptStretch | null> {
  const read = await visitTurnTranscript(path, start, end, (lines) =>
    visit(lines.map(({ text }) => text)),
  );
  return read.status === "read" ? { end: read.end, whole: read.whole } : null;
}

/** Splits bytes into whole lines across chunks, keeping a line's start until its end arrives. */
class LineSplitter {
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  /** The current line is passed over: it began before the stretch or grew past the bound. */
  private skipping: boolean;
  passedOver = false;

  /** `lineStart`: the byte the current line starts at; with `startsInsideLine`, the stretch's. */
  constructor(
    private lineStart: number,
    startsInsideLine: boolean,
  ) {
    this.skipping = startsInsideLine;
    this.at = lineStart;
  }

  /** The byte the next push starts at. */
  private at: number;

  push(bytes: Buffer): TurnTranscriptLine[] {
    const lines: TurnTranscriptLine[] = [];
    let at = 0;
    for (let newline = bytes.indexOf(10, at); newline !== -1; newline = bytes.indexOf(10, at)) {
      this.take(bytes.subarray(at, newline));
      if (!this.skipping) lines.push(this.line());
      this.reset();
      at = newline + 1;
      this.lineStart = this.at + at;
    }
    this.take(bytes.subarray(at));
    this.at += bytes.length;
    return lines;
  }

  /** The bytes after the last newline, as the transcript's last line, unless passed over. */
  finish(): TurnTranscriptLine[] {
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

  private line(): TurnTranscriptLine {
    const text = Buffer.concat(this.pending, this.pendingBytes).toString("utf8");
    return { text, start: this.lineStart };
  }

  private reset(): void {
    this.pending = [];
    this.pendingBytes = 0;
    this.skipping = false;
  }
}
