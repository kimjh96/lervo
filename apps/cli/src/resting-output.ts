// Keeping what tools can make again within one bound of disk, in the worktrees agents rest in
// (ADR-0888). It decides by the marks tools leave (`conversation-worktree-marks.ts`) and by when a
// place was last used, never by a tool's or a directory's name.

export interface RestingOutputLimits {
  /** The most disk marked output may take in all resting places of this host together. */
  readonly boundBytes: number;
  /** How long nothing may have used a place before its output counts as resting. */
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

export interface PlaceOutput {
  /** The worktree the directory is ignored in. */
  readonly worktree: string;
  /** Relative to `worktree`. */
  readonly path: string;
  readonly bytes: number;
}

export interface PlaceLook {
  /** The last sign of use: what Git or a tool last wrote in the place. */
  readonly usedAt: number;
  /** The directories a tool marked as its own, or tags cover (ADR-0926), unmeasured. */
  readonly marked: readonly Omit<PlaceOutput, "bytes">[];
}

export interface RestingOutputPort<Place extends OutputPlace = OutputPlace> {
  /** Every place on this host; `unread` counts what of its places could not be read. */
  places(): Promise<{ readonly places: readonly Place[]; readonly unread: number }>;
  /** Tells whether a process works in a place, from one reading of the process table. */
  processes(): Promise<(worktree: string) => boolean>;
  look(place: Place): Promise<PlaceLook>;
  measure(output: Omit<PlaceOutput, "bytes">): Promise<number>;
  /** Removes the directory; throws when it stayed. */
  clear(output: PlaceOutput): Promise<void>;
  now(): number;
}

export interface RestingOutputOutcome {
  /** What marked output took in resting places before, and takes now. */
  readonly before: number;
  readonly after: number;
  readonly cleared: number;
  /** Places left alone: a process works there, or something used them within the rest time. */
  readonly inUse: number;
  readonly recent: number;
  /** Places and projects that could not be read, so nothing of them is in `before` or `after`. */
  readonly unread: number;
  /** Directories that were to go and stayed. */
  readonly failed: number;
  /**
   * When the first of the `recent` places can have rested, in milliseconds since the epoch; null
   * without one. A place in use has no such time: it can rest only once its process ended.
   */
  readonly restsAt: number | null;
}

interface RestingPlace<Place extends OutputPlace> {
  readonly place: Place;
  readonly usedAt: number;
  readonly outputs: readonly PlaceOutput[];
}

type Resting<Place extends OutputPlace> =
  RestingPlace<Place> | "in_use" | { readonly restsAt: number };

async function restingPlace<Place extends OutputPlace>(
  port: RestingOutputPort<Place>,
  place: Place,
  works: (worktree: string) => boolean,
  restMs: number,
): Promise<Resting<Place>> {
  if (works(place.worktree)) return "in_use";
  // A time ahead of the clock counts as now, so that no place is waited for longer than the rest.
  const recent = (usedAt: number) => ({ restsAt: Math.min(usedAt, port.now()) + restMs });
  if (port.now() - place.usedAt < restMs) return recent(place.usedAt);
  const look = await port.look(place);
  const usedAt = Math.max(place.usedAt, look.usedAt);
  if (port.now() - usedAt < restMs) return recent(usedAt);
  const outputs: PlaceOutput[] = [];
  for (const output of look.marked) outputs.push({ ...output, bytes: await port.measure(output) });
  return { place, usedAt, outputs };
}

/** What is still marked in the place, or null once something used it since it was looked at. */
async function stillMarked<Place extends OutputPlace>(
  port: RestingOutputPort<Place>,
  { place, usedAt }: RestingPlace<Place>,
): Promise<ReadonlySet<string> | null> {
  const look = await port.look(place);
  if (Math.max(place.usedAt, look.usedAt) !== usedAt) return null;
  return new Set(look.marked.map(outputKey));
}

const outputKey = ({ worktree, path }: Omit<PlaceOutput, "bytes">) =>
  JSON.stringify([worktree, path]);

const bytesOf = (outputs: readonly PlaceOutput[]) =>
  outputs.reduce((total, { bytes }) => total + bytes, 0);

/**
 * Clears a place's output, the largest first, while `over` bytes are to go. `used` says it
 * turned out to be in use, and nothing more of it was touched.
 */
async function clearPlace<Place extends OutputPlace>(
  port: RestingOutputPort<Place>,
  resting: RestingPlace<Place>,
  over: number,
): Promise<{ freed: number; cleared: number; failed: number; used: boolean }> {
  const done = { freed: 0, cleared: 0, failed: 0, used: false };
  const marked = await stillMarked(port, resting).catch(() => null);
  if (marked === null) return { ...done, used: true };
  for (const output of resting.outputs.toSorted((left, right) => right.bytes - left.bytes)) {
    if (done.freed >= over) break;
    // Asked before each one: removing the one before may have taken a while.
    const works = await port.processes().catch(() => () => true);
    if (works(resting.place.worktree)) return { ...done, used: true };
    if (
      marked.has(outputKey(output)) &&
      (await port.clear(output).then(
        () => true,
        () => false,
      ))
    ) {
      done.freed += output.bytes;
      done.cleared += 1;
    } else done.failed += 1;
  }
  return done;
}

/**
 * Clears marked output until what is left in resting places is within the bound: the place at rest
 * longest first, and its largest directory first. What cannot be read is left and counted.
 */
export async function boundRestingOutput<Place extends OutputPlace>(
  port: RestingOutputPort<Place>,
  limits: RestingOutputLimits = RESTING_OUTPUT_LIMITS,
): Promise<RestingOutputOutcome> {
  const { places, unread } = await port.places();
  const count = { cleared: 0, inUse: 0, recent: 0, unread, failed: 0 };
  const resting: RestingPlace<Place>[] = [];
  let restsAt: number | null = null;
  const works = await port.processes();
  for (const place of places) {
    const found = await restingPlace(port, place, works, limits.restMs).catch(() => null);
    if (found === null) count.unread += 1;
    else if (found === "in_use") count.inUse += 1;
    else if ("restsAt" in found) {
      count.recent += 1;
      restsAt = Math.min(found.restsAt, restsAt ?? found.restsAt);
    } else resting.push(found);
  }
  const before = bytesOf(resting.flatMap(({ outputs }) => outputs));
  let after = before;
  for (const place of resting.toSorted((left, right) => left.usedAt - right.usedAt)) {
    const over = after - limits.boundBytes;
    if (over <= 0) break;
    if (place.outputs.length === 0) continue;
    const { freed, cleared, failed, used } = await clearPlace(port, place, over);
    count.cleared += cleared;
    count.failed += failed;
    if (used) count.inUse += 1;
    // A place in use again is no resting place, so none of its output is under the bound.
    after -= used ? bytesOf(place.outputs) : freed;
  }
  return { before, after, ...count, restsAt };
}
