// Where a read of Claude Code's transcript from a time starts. The transcript only grows, and a
// long session's reaches gigabytes: read from its first line, each read cost the whole session, and
// the resident core read one back for every call it made, so turn ends waited behind it for hours
// (pli_0ca8cf61). Read back from the end to the last line recorded before the time, a read costs
// what came after it (rule_e340d7b8).
import { open } from "node:fs/promises";

/** How much of the transcript one step back reads. */
const STEP_BYTES = 256 * 1024;
/**
 * Lines are appended as they are recorded, but a line's own time may run behind the one before it,
 * so the start goes back this much further than the time asked for.
 */
const ORDER_LEEWAY_MS = 60_000;
const NEWLINE = 0x0a;

/** When a transcript line was recorded, or null when it says no time or is no whole line. */
function recordedAt(line: Buffer): number | null {
  try {
    const value: unknown = JSON.parse(line.toString("utf8"));
    if (typeof value !== "object" || value === null) return null;
    const { timestamp } = value as { timestamp?: unknown };
    if (typeof timestamp !== "string") return null;
    const at = Date.parse(timestamp);
    return Number.isNaN(at) ? null : at;
  } catch {
    return null;
  }
}

/**
 * The byte offset of the last line recorded before `sinceMs`, less the leeway, so that every line
 * from there on holds what was recorded since; 0 when no such line is found, or the file cannot be
 * read, so the reader then reads it all or finds it missing itself. A line longer than
 * `maxLineBytes` is passed over and never held whole.
 */
export async function transcriptStartSince(
  path: string,
  sinceMs: number,
  maxLineBytes: number,
): Promise<number> {
  const before = sinceMs - ORDER_LEEWAY_MS;
  const handle = await open(path, "r").catch(() => null);
  if (handle === null) return 0;
  try {
    let end = (await handle.stat()).size;
    // The end of a line whose start lies in an earlier step; null once it is too long to hold.
    let rest: Buffer | null = Buffer.alloc(0);
    while (end > 0) {
      const start = Math.max(0, end - STEP_BYTES);
      const step = Buffer.alloc(end - start);
      await handle.read(step, 0, step.length, start);
      let lineEnd = step.length;
      for (let index = step.length - 1; index >= 0; index -= 1) {
        if (step[index] !== NEWLINE) continue;
        const piece = step.subarray(index + 1, lineEnd);
        const line = rest === null ? null : Buffer.concat([piece, rest]);
        const at = line === null || line.length > maxLineBytes ? null : recordedAt(line);
        if (at !== null && at < before) return start + index + 1;
        rest = Buffer.alloc(0);
        lineEnd = index;
      }
      const head = step.subarray(0, lineEnd);
      rest =
        rest === null || head.length + rest.length > maxLineBytes
          ? null
          : Buffer.concat([head, rest]);
      end = start;
    }
    return 0;
  } finally {
    await handle.close();
  }
}
