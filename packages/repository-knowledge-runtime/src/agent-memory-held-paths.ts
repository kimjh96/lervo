import { git } from "./agent-memory-git.js";

/** The paths no commit up to `tip` ever touched, as an earlier scan of the base branch found. */
export interface NeverHeldPaths {
  tip: string;
  paths: string[];
}

export interface HeldPathReader {
  /** Whether the base branch's history ever touched `path`; null when Git could not say. */
  heldOnce(path: string): Promise<boolean | null>;
  /** The paths this scan asked for and Git answered that no commit touched. */
  neverHeld(): NeverHeldPaths;
}

/** The kept answer as an earlier scan wrote it, or null when it is missing or another shape. */
export function keptNeverHeld(value: unknown): NeverHeldPaths | null {
  const kept = value as { tip?: unknown; paths?: unknown } | null | undefined;
  return typeof kept?.tip === "string" &&
    Array.isArray(kept.paths) &&
    kept.paths.every((path) => typeof path === "string")
    ? { tip: kept.tip, paths: kept.paths as string[] }
    : null;
}

/**
 * Whether a commit of `range` touched one of `paths`, or null when Git could not say. Git otherwise
 * follows one parent of a merge that left the paths as that parent had them, and skips what the
 * other side did: a path added and removed on a merged branch then reads as never touched.
 */
async function touched(root: string, range: string, paths: string[]): Promise<boolean | null> {
  const log = await git(root, [
    "log",
    "-1",
    "--full-history",
    "--format=%H",
    range,
    "--",
    ...paths,
  ]);
  return log.ok ? log.out.trim() !== "" : null;
}

/**
 * Whether Git refuses `path` itself, such as one outside the repository, so that no commit can hold
 * it. A range without commits reads no history: only the path can fail there.
 */
async function refused(root: string, tip: string, path: string): Promise<boolean> {
  const none = `${tip}..${tip}`;
  return (
    (await touched(root, none, [path])) === null && (await touched(root, none, ["."])) !== null
  );
}

/**
 * Reads which paths the history up to `tip` ever touched. Every commit `tip` reaches is one the
 * earlier tip reached or one after it, so a path the earlier history never touched needs only the
 * commits since: one read asks for all such paths, and only a hit asks for each path again.
 */
export function heldPathReader(
  root: string,
  tip: string,
  earlier: NeverHeldPaths | null,
): HeldPathReader {
  const known = new Set(earlier?.paths ?? []);
  const never = new Set<string>();
  let sinceEarlier: Promise<boolean | null> | null = null;
  return {
    async heldOnce(path) {
      if (never.has(path)) return false;
      if (earlier !== null && known.has(path)) {
        sinceEarlier ??= touched(root, `${earlier.tip}..${tip}`, [...known]);
        if ((await sinceEarlier) === false) {
          never.add(path);
          return false;
        }
      }
      const held = await touched(root, tip, [path]);
      if (held === false) never.add(path);
      // Not kept as never held: asked together with others, it would fail the read of them all.
      if (held === null && (await refused(root, tip, path))) return false;
      return held;
    },
    neverHeld: () => ({ tip, paths: [...never].sort() }),
  };
}
