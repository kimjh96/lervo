// Keeping what tools can make again within one bound of disk, in the worktrees agents rest in
// (ADR-0888). It decides by the marks tools leave (`conversation-worktree-marks.ts`) and by when
// each directory was last used (ADR-1153), never by a tool's or a directory's name.

import type { OutputKind } from "./conversation-worktree-marks.js";
import type { OutputContents } from "./output-contents.js";

export interface RestingOutputLimits {
  /** The most disk output at rest may take in all places of this host together. */
  readonly boundBytes: number;
  /** How long nothing may have used a directory before it counts as resting. */
  readonly restMs: number;
}

export const RESTING_OUTPUT_LIMITS: RestingOutputLimits = {
  boundBytes: 10 * 1024 ** 3,
  restMs: 6 * 60 * 60 * 1000,
};

/**
 * A worktree Lervo made for an agent, with the worktrees that agent made inside it, or the files a
 * close carried out of one (ADR-1122).
 */
export interface OutputPlace {
  readonly worktree: string;
  /** The place itself and every registered worktree inside it. */
  readonly worktrees: readonly string[];
  /** When a session was last prepared in it, its coordination record last changed, or it closed. */
  readonly usedAt: number;
}

/** The last sign of use of a directory. While a process works in it or has a file of it open, it is in use. */
export interface DirectoryUse {
  readonly directory: string;
  readonly at: number;
}

/** A directory that a tool can make again. */
export interface FoundOutput {
  /** The worktree the directory is ignored in. */
  readonly worktree: string;
  /** Relative to `worktree`. */
  readonly path: string;
  readonly kind: OutputKind;
  /** What tells its own use, as far as it shows without a look inside. */
  readonly use: DirectoryUse;
  /** The use of the worktree around it. */
  readonly worktreeUse: DirectoryUse;
}

export interface RestingOutputPort<Place extends OutputPlace = OutputPlace> {
  /** Every place on this host; `unread` counts what of its places could not be read. */
  places(): Promise<{ readonly places: readonly Place[]; readonly unread: number }>;
  /** Tells whether a process uses a directory, from one reading of the process table. */
  processes(): Promise<(directory: string) => boolean>;
  /** The output of one of the place's worktrees, by the marks of tools or by tags (ADR-0926). */
  look(place: Place, worktree: string): Promise<readonly FoundOutput[]>;
  /** The use of a directory it found, as it is now; null when it no longer is output. */
  lookAgain(place: Place, output: FoundOutput): Promise<DirectoryUse | null>;
  /** What stands in the directory, or null when it may hold more than a tool can make again. */
  contents(output: FoundOutput): Promise<OutputContents | null>;
  /** Removes the directory; throws when it stayed. */
  clear(output: FoundOutput): Promise<void>;
  now(): number;
}

export interface RestingOutputOutcome {
  /** What output at rest took before, and takes now. */
  readonly before: number;
  readonly after: number;
  readonly cleared: number;
  /** Directories left alone: a process uses them, or something did within the rest time. */
  readonly inUse: number;
  readonly recent: number;
  /**
   * What could not be read and was left: worktrees and projects, which are then not in `before` or
   * `after`, and directories whose second look failed, which are in both.
   */
  readonly unread: number;
  /** Directories that were to go and stayed. */
  readonly failed: number;
  /**
   * When the first of the `recent` directories can have rested, in milliseconds since the epoch;
   * null without one. One in use has no such time: it can rest only once its process ended.
   */
  readonly restsAt: number | null;
}

interface RestingOutput<Place extends OutputPlace> {
  readonly place: Place;
  readonly output: FoundOutput;
  readonly usedAt: number;
  readonly bytes: number;
  /** Whether the worktree around it rests too. */
  readonly worktreeRests: boolean;
}

/** What was built is used whenever something in it changes, however deep. */
const lastUse = (kind: OutputKind, { at }: DirectoryUse, { changedAt }: OutputContents) =>
  kind === "built" ? Math.max(at, changedAt) : at;

/**
 * What goes first: output of worktrees that rest themselves, at rest longest first, the largest
 * first of those that rest as long. In a worktree somebody works in, the largest goes first, so that
 * as few directories as possible are missed there.
 */
function clearedBefore<Place extends OutputPlace>(
  left: RestingOutput<Place>,
  right: RestingOutput<Place>,
): number {
  if (left.worktreeRests !== right.worktreeRests) return left.worktreeRests ? -1 : 1;
  const larger = right.bytes - left.bytes;
  return left.worktreeRests ? left.usedAt - right.usedAt || larger : larger;
}

/** What became of one directory that was to go. */
type Became = "cleared" | "failed" | "inUse";

/**
 * Clears one directory, unless something used it since it was found. Rejects when a second look
 * does not read, because nobody knows then whether it is in use.
 */
async function clearOne<Place extends OutputPlace>(
  port: RestingOutputPort<Place>,
  { place, output, usedAt }: RestingOutput<Place>,
): Promise<Became> {
  const again = await port.lookAgain(place, output);
  // Its mark is gone, or something stands in it now that may be the only copy.
  if (again === null) return "failed";
  const contents = await port.contents(output);
  if (contents === null) return "failed";
  // Clearing its neighbours may take signs of use away, so only a later one tells.
  if (lastUse(output.kind, again, contents) > usedAt) return "inUse";
  // Asked last: the looks, and the directories before it, may have taken a while.
  const uses = await port.processes();
  if (uses(again.directory)) return "inUse";
  return port.clear(output).then(
    () => "cleared",
    () => "failed",
  );
}

/**
 * Clears output at rest until what is left of it is within the bound. Each directory is judged by
 * its own use, whatever else goes on in the place around it. What cannot be read is left and
 * counted.
 */
export async function boundRestingOutput<Place extends OutputPlace>(
  port: RestingOutputPort<Place>,
  limits: RestingOutputLimits = RESTING_OUTPUT_LIMITS,
): Promise<RestingOutputOutcome> {
  const { places, unread } = await port.places();
  const count = { cleared: 0, inUse: 0, recent: 0, unread, failed: 0 };
  const resting: RestingOutput<Place>[] = [];
  let restsAt: number | null = null;
  const uses = await port.processes();
  // A time ahead of the clock counts as now, so that none is waited for longer than the rest.
  const restedAt = (usedAt: number) => Math.min(usedAt, port.now()) + limits.restMs;
  const recent = (usedAt: number) => {
    const at = restedAt(usedAt);
    if (at <= port.now()) return false;
    count.recent += 1;
    restsAt = Math.min(at, restsAt ?? at);
    return true;
  };
  const judge = async (place: Place, output: FoundOutput) => {
    if (uses(output.use.directory)) count.inUse += 1;
    else if (!recent(output.use.at)) {
      const contents = await port.contents(output);
      if (contents === null) return;
      const usedAt = lastUse(output.kind, output.use, contents);
      if (recent(usedAt)) return;
      const { directory, at } = output.worktreeUse;
      const worktreeRests = !uses(directory) && restedAt(at) <= port.now();
      resting.push({ place, output, usedAt, bytes: contents.bytes, worktreeRests });
    }
  };
  for (const place of places)
    for (const worktree of place.worktrees)
      try {
        for (const output of await port.look(place, worktree)) await judge(place, output);
      } catch {
        count.unread += 1;
      }
  const before = resting.reduce((total, { bytes }) => total + bytes, 0);
  let after = before;
  for (const one of resting.toSorted(clearedBefore)) {
    if (after <= limits.boundBytes) break;
    const became = await clearOne(port, one).catch(() => "unread" as const);
    count[became] += 1;
    // What is in use again does not rest, so it is not under the bound.
    if (became === "cleared" || became === "inUse") after -= one.bytes;
  }
  return { before, after, ...count, restsAt };
}
