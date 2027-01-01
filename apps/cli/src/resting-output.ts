// Keeping what tools can make again within one bound of disk, in the worktrees agents rest in
// (ADR-0888). It decides by the marks tools leave (`conversation-worktree-marks.ts`) and by when
// each directory was last used (ADR-1153), never by a tool's or a directory's name.

import { join } from "node:path";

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
  readonly repositoryRoot: string;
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
  /** What tells its use, as far as it shows without a look inside; the latest one counts. */
  readonly uses: readonly DirectoryUse[];
  /** The use of the worktree around it. */
  readonly worktreeUse: DirectoryUse;
}

/** A registered worktree in no place, such as the owner's own checkout: nothing in it ever goes. */
export interface BesideWorktree {
  readonly worktree: string;
  readonly repositoryRoot: string;
}

/** A worktree whose links may lead to output of another one. */
export interface LinkHolder {
  readonly use: DirectoryUse;
  /** The real paths the links Git does not track in it lead to. */
  readonly leadsTo: readonly string[];
}

export interface WorktreeLook extends LinkHolder {
  readonly outputs: readonly FoundOutput[];
}

export interface RestingOutputPort<Place extends OutputPlace = OutputPlace> {
  /** Every place on this host; `unread` counts what of its places could not be read. */
  places(): Promise<{
    readonly places: readonly Place[];
    readonly beside: readonly BesideWorktree[];
    readonly unread: number;
  }>;
  /** Tells whether a process uses a directory, from one reading of the process table. */
  processes(): Promise<(directory: string) => boolean>;
  /** The output of one of the place's worktrees, by the marks of tools or by tags (ADR-0926). */
  look(place: Place, worktree: string): Promise<WorktreeLook>;
  /** The links of a worktree that is in no place. */
  lookAtLinks(worktree: string): Promise<LinkHolder>;
  /** Whether nothing stands at the worktree's path any more; rejects when nobody can tell. */
  isGone(worktree: string): Promise<boolean>;
  /** The uses of a directory it found, as they are now; null when it no longer is output. */
  lookAgain(place: Place, output: FoundOutput): Promise<readonly DirectoryUse[] | null>;
  /** What stands in the directory, or null when it may hold more than a tool can make again. */
  contents(output: FoundOutput): Promise<OutputContents | null>;
  /** Removes the directory; throws when it stayed. */
  clear(output: FoundOutput): Promise<void>;
  now(): number;
}

/** A worktree whose output and links nobody knows. */
export interface UnreadWorktree {
  readonly worktree: string;
  readonly reason: string;
}

/** How much of what did not read the outcome names, so that it stays one short line of the log. */
const NAMED_UNREAD = 3;
const REASON_CHARACTERS = 200;
const reasonOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, REASON_CHARACTERS);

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
  /** The first worktrees that did not read, each with why: they also keep what is installed beside them. */
  readonly unreadWorktrees: readonly UnreadWorktree[];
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
const lastUse = (kind: OutputKind, uses: readonly DirectoryUse[], { changedAt }: OutputContents) =>
  Math.max(...uses.map(({ at }) => at), kind === "built" ? changedAt : 0);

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
  if (again.some(({ directory }) => uses(directory))) return "inUse";
  return port.clear(output).then(
    () => "cleared",
    () => "failed",
  );
}

interface Found<Place extends OutputPlace> {
  readonly place: Place;
  readonly output: FoundOutput;
}

const holds = (outer: string, inner: string) => inner === outer || inner.startsWith(`${outer}/`);

/** The directory with the uses of the worktrees that reach it through a link of theirs. */
function withLinkedUses(output: FoundOutput, holders: readonly LinkHolder[]): FoundOutput {
  // What was built shows its use itself, whoever writes there.
  if (output.kind === "built") return output;
  const directory = join(output.worktree, output.path, ".").normalize("NFC");
  const linked = holders.filter(
    ({ use, leadsTo }) =>
      use.directory !== output.worktree &&
      leadsTo.some((path) => holds(directory, path) || holds(path, directory)),
  );
  return { ...output, uses: [...output.uses, ...linked.map(({ use }) => use)] };
}

interface FoundOutputs<Place extends OutputPlace> {
  readonly found: readonly Found<Place>[];
  readonly unread: number;
  readonly unreadWorktrees: readonly UnreadWorktree[];
}

/**
 * All output of the places, each with every use of it that shows. While a worktree of a repository
 * does not read, nobody knows where its links lead, so what is installed there is `unread` too. One
 * that was removed since the places were listed has no links and no output, so it hides nothing.
 */
async function findOutput<Place extends OutputPlace>(
  port: RestingOutputPort<Place>,
): Promise<FoundOutputs<Place>> {
  const { places, beside, unread } = await port.places();
  const found: Found<Place>[] = [];
  const holders: LinkHolder[] = [];
  const failed: (BesideWorktree & UnreadWorktree)[] = [];
  const reading = async (
    { worktree, repositoryRoot }: BesideWorktree,
    look: () => Promise<LinkHolder>,
  ) => {
    try {
      const { use, leadsTo } = await look();
      if (leadsTo.length > 0)
        holders.push({ use, leadsTo: leadsTo.map((path) => path.normalize("NFC")) });
    } catch (error) {
      failed.push({ worktree, repositoryRoot, reason: reasonOf(error) });
    }
  };
  for (const place of places)
    for (const worktree of place.worktrees)
      await reading({ worktree, repositoryRoot: place.repositoryRoot }, async () => {
        const look = await port.look(place, worktree);
        found.push(...look.outputs.map((output) => ({ place, output })));
        return look;
      });
  for (const one of beside) await reading(one, () => port.lookAtLinks(one.worktree));
  // Asked after all looks: one that was still being removed at its own look is gone by now.
  const unreadWorktrees: typeof failed = [];
  for (const one of failed)
    if (!(await port.isGone(one.worktree).catch(() => false))) unreadWorktrees.push(one);
  const unknownLinks = new Set(unreadWorktrees.map(({ repositoryRoot }) => repositoryRoot));
  const known = found.filter(
    ({ place, output }) => output.kind === "built" || !unknownLinks.has(place.repositoryRoot),
  );
  return {
    found: known.map((one) => ({ ...one, output: withLinkedUses(one.output, holders) })),
    unread: unread + unreadWorktrees.length + found.length - known.length,
    unreadWorktrees: unreadWorktrees
      .slice(0, NAMED_UNREAD)
      .map(({ worktree, reason }) => ({ worktree, reason })),
  };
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
  const { found, unread, unreadWorktrees } = await findOutput(port);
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
  const judge = async ({ place, output }: Found<Place>) => {
    if (output.uses.some(({ directory }) => uses(directory))) count.inUse += 1;
    else if (!recent(Math.max(...output.uses.map(({ at }) => at)))) {
      const contents = await port.contents(output);
      if (contents === null) return;
      const usedAt = lastUse(output.kind, output.uses, contents);
      if (recent(usedAt)) return;
      const { directory, at } = output.worktreeUse;
      const worktreeRests = !uses(directory) && restedAt(at) <= port.now();
      resting.push({ place, output, usedAt, bytes: contents.bytes, worktreeRests });
    }
  };
  for (const one of found) await judge(one).catch(() => (count.unread += 1));
  const before = resting.reduce((total, { bytes }) => total + bytes, 0);
  let after = before;
  for (const one of resting.toSorted(clearedBefore)) {
    if (after <= limits.boundBytes) break;
    const became = await clearOne(port, one).catch(() => "unread" as const);
    count[became] += 1;
    // What is in use again does not rest, so it is not under the bound.
    if (became === "cleared" || became === "inUse") after -= one.bytes;
  }
  return { before, after, ...count, unreadWorktrees, restsAt };
}
