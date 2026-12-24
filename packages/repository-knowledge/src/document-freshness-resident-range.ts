import { firstHead } from "./document-freshness-first-head.js";
import { residentGit } from "./document-freshness-resident-git.js";
import type { DocumentFreshnessUncheckedStore } from "./document-freshness-unchecked-store.js";

/**
 * ADR-0716 section 4, amended by ADR-0887: where a resident check starts and which paths its range
 * changed. A range is two trees, the start's and HEAD's, so the start needs no line of history to
 * HEAD: the knowledge store view's HEAD is a new commit on the checkout's HEAD at every move, and
 * no such commit descends from the one before.
 */
/** Which of `revisions` are commits this repository still holds. */
async function existingCommits(root: string, revisions: readonly string[]): Promise<Set<string>> {
  if (revisions.length === 0) return new Set();
  const lines = (
    await residentGit(
      root,
      ["cat-file", "--batch-check=%(objecttype)"],
      `${revisions.join("\n")}\n`,
    )
  ).split("\n");
  return new Set(revisions.filter((_, index) => lines[index] === "commit"));
}

/** Where the next resident check starts, and which earlier starts its range covers. */
export interface ResidentStart {
  /**
   * The first HEAD when a range was lost and the log of HEAD still begins there. Otherwise the
   * oldest start still unchecked, else the checked revision; null when Git holds neither.
   */
  base: string | null;
  /** The starts Git still holds. A success from `base` covers every one of them. */
  covered: ReadonlySet<string>;
  /** Whether `base` is the first HEAD, so a success covers the ranges whose start was lost too. */
  coversLost: boolean;
}

/**
 * The first HEAD of `root`, when no start can be older. Every start was HEAD of this checkout when
 * the resident wrote it, so the log of HEAD names it, unless the log began after `observedAt`, the
 * oldest time the resident's state holds, as when a checkout was made anew around that state.
 */
async function startOfEveryRange(
  root: string,
  observedAt: readonly string[],
): Promise<string | null> {
  const first = await firstHead(root);
  if (first === null || observedAt.some((at) => Date.parse(at) < first.at.getTime())) return null;
  return (await existingCommits(root, [first.revision])).has(first.revision)
    ? first.revision
    : null;
}

/**
 * The oldest resident record that names a start Git still holds comes first: comparing its tree
 * with HEAD's covers every range that began later, the checked revision's included, so one check
 * closes every gap behind it. A range whose start is gone, was never named, or was dropped with its
 * record is covered only from the first HEAD.
 */
export async function residentStart(input: {
  root: string;
  checkedRevision: string | null;
  unchecked: DocumentFreshnessUncheckedStore;
  /** When each kept suspicion set was recorded. */
  setTimes: readonly string[];
}): Promise<ResidentStart> {
  const { root, checkedRevision, unchecked } = input;
  const ranges = unchecked.changes
    .filter((change) => change.enforcementPoint === "resident")
    .sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt));
  const skipped = ranges.flatMap((change) =>
    change.baseRevision === undefined ? [] : [change.baseRevision],
  );
  const starts = [...skipped, ...(checkedRevision === null ? [] : [checkedRevision])];
  const covered = await existingCommits(root, starts);
  // A store that could not be read now may be whole, so it says nothing about a lost range.
  const lost =
    unchecked.unreadable !== "read_failed" &&
    (unchecked.droppedResidentCount !== 0 ||
      ranges.some(({ baseRevision }) => baseRevision === undefined || !covered.has(baseRevision)));
  if (lost) {
    const first = await startOfEveryRange(root, [
      ...input.setTimes,
      ...unchecked.changes.map((change) => change.occurredAt),
      ...(unchecked.lastDroppedAt === null ? [] : [unchecked.lastDroppedAt]),
    ]);
    if (first !== null) return { base: first, covered, coversLost: true };
  }
  const base = starts.find((start) => covered.has(start)) ?? null;
  return { base, covered, coversLost: false };
}

export interface ResidentPaths {
  changed: string[];
  deleted: string[];
}

export interface ResidentChangedPaths extends ResidentPaths {
  /**
   * What an unchecked commit changed although `head` holds it as `base` did: it went back to an
   * earlier text. Only a document whose own text differs can no longer match it.
   */
  restored: ResidentPaths;
  /**
   * What differs through commits a turn end checked alone. Only a document an unchecked commit
   * put back can no longer match it.
   */
  checkedOnly: ResidentPaths;
}

/**
 * Every added, modified, and deleted path between two revisions, renames as delete and add. None
 * is left out: a range Git cannot list throws, and the check is recorded as unchecked.
 */
async function diffPaths(root: string, base: string, head: string): Promise<ResidentPaths> {
  const records = (
    await residentGit(root, ["diff", "--name-status", "--no-renames", "-z", base, head])
  ).split("\0");
  const changed: string[] = [];
  const deleted: string[] = [];
  for (let index = 0; index + 1 < records.length; index += 2) {
    const status = records[index]!;
    const path = records[index + 1]!;
    if (status === "" || path === "") continue;
    (status.startsWith("D") ? deleted : changed).push(path);
  }
  return { changed, deleted };
}

/** Every path the commits changed, each compared with its first parent, or with nothing. */
async function touchedPaths(root: string, commits: readonly string[]): Promise<Set<string>> {
  if (commits.length === 0) return new Set();
  const names = await residentGit(
    root,
    [
      ...["-c", "log.showRoot=true", "log", "--no-walk=unsorted", "--stdin", "--format="],
      ...["--name-only", "--no-renames", "--diff-merges=first-parent", "-z"],
    ],
    `${commits.join("\n")}\n`,
  );
  return new Set(names.split("\0").filter(Boolean));
}

async function listCommits(root: string, range: string): Promise<string[]> {
  return (await residentGit(root, ["rev-list", range])).split("\n").filter(Boolean);
}

/** `paths` by whether `head` holds them. A path added and removed within a range is deleted. */
async function pathsAt(
  root: string,
  head: string,
  paths: readonly string[],
): Promise<ResidentPaths> {
  if (paths.length === 0) return { changed: [], deleted: [] };
  const held = new Set(
    (await residentGit(root, ["ls-tree", "-r", "--name-only", "-z", head])).split("\0"),
  );
  return {
    changed: paths.filter((path) => held.has(path)),
    deleted: paths.filter((path) => !held.has(path)),
  };
}

/**
 * The paths that differ between `base` and `head`, apart from those only commits a turn end
 * checked changed. Commits on either side count: a base that is no ancestor of HEAD left its own
 * changes behind. The commit Lervo assembled for the view sets a whole overlay again, so it puts
 * no path back; it names only what the overlay really changed.
 */
export async function residentChangedPaths(input: {
  root: string;
  base: string;
  head: string;
  checked: ReadonlySet<string>;
  assembledCommit: string | null;
}): Promise<ResidentChangedPaths> {
  const { root, base, head, checked, assembledCommit } = input;
  const net = await diffPaths(root, base, head);
  const unchecked = (commit: string) => !checked.has(commit);
  const commits = await listCommits(root, `${base}...${head}`);
  const touched = commits.every(unchecked)
    ? null
    : await touchedPaths(root, commits.filter(unchecked));
  const differs = new Set([...net.changed, ...net.deleted]);
  const edited = await touchedPaths(
    root,
    (await listCommits(root, `${base}..${head}`)).filter(
      (commit) => unchecked(commit) && commit !== assembledCommit,
    ),
  );
  const restored = await pathsAt(
    root,
    head,
    [...edited].filter((path) => !differs.has(path)),
  );
  const seen = (path: string) => touched?.has(path) ?? true;
  return {
    changed: net.changed.filter(seen),
    deleted: net.deleted.filter(seen),
    restored,
    checkedOnly: {
      changed: net.changed.filter((path) => !seen(path)),
      deleted: net.deleted.filter((path) => !seen(path)),
    },
  };
}
