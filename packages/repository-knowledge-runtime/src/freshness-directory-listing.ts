// A changed folder that one question cannot carry whole (ADR-1134): what the question is told of
// it. It gets the list of what changed below the folder and the whole changes of the files nearest
// to what the document says; the rest is named as not read.
import {
  freshnessEvidenceFileAllowed,
  MAXIMUM_JOINED_CHANGE_BYTES,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessPathChange,
} from "@lervo/repository-knowledge";

import { changedPathDiff, changedPathDiffBytes } from "./freshness-changed-path-text.js";
import { EVIDENCE_BYTES_PER_PATH } from "./freshness-evidence-share.js";
import {
  documentFileNames,
  fileNamesIn,
  type FreshnessChangedFile,
} from "./freshness-document-file-names.js";
import { freshnessDirectoryListing, freshnessChangeKind } from "./freshness-folder-counts.js";
import { freshnessBlob, freshnessGit } from "./freshness-git-evidence.js";

/** What a question over a folder is told instead of every change below it. */
export interface FreshnessDirectoryListing {
  /** The changed files the question is told of by `lines` alone. */
  unread: number;
  /** The changed files below the folder, counted by subfolder. */
  lines: string[];
  /**
   * The unread files the document speaks of, left out when there is none: a statement that rests on
   * one of them is not settled by this evidence.
   */
  notRead?: string[];
  /** How many more of them `notRead` has no room for, left out when there is none. */
  notReadMore?: number;
  /**
   * The moved files the document speaks of, each as "old place → new place", left out when there is
   * none. It tells all there is to a file that only moved.
   */
  moved?: string[];
  /**
   * Names the document writes that do not say which changed file is meant, each with what became of
   * the files it may mean, left out when there is none.
   */
  mayMean?: string[];
  /** The files the document names that did not change, left out when there is none. */
  unchanged?: string[];
}

/**
 * The listing of `path` as evidence. It says all that the listing does: a reviewer that gets the
 * evidence alone would otherwise refuse a correction that rests on a named file. It states only
 * what became of files it names, never that the others stayed. The reviewer's excerpt can end
 * before the last names, so the number of unread files comes before them.
 */
export function freshnessListingText(path: string, listing: FreshnessDirectoryListing): string {
  const {
    lines,
    moved = [],
    mayMean = [],
    unchanged = [],
    notRead = [],
    notReadMore = 0,
  } = listing;
  const told = (title: string, names: readonly string[]) =>
    names.length === 0 ? [] : [title, ...names];
  return [
    path,
    ...lines,
    ...told("moved, as old place → new place:", moved),
    ...(notRead.length === 0
      ? []
      : [`${notRead.length + notReadMore} files changed whose change is not read, named last`]),
    ...told("changed files that a name in the document may mean, their changes not read:", mayMean),
    ...told("not changed, and still at:", unchanged),
    ...told("changed, but the change is not read:", notRead),
  ].join("\n");
}

/**
 * `listing` for a request that has only the part `text` of the document. What became of a file
 * matters where the document names it, and each request would otherwise repeat all of them.
 */
export function freshnessListingBeside(
  listing: FreshnessDirectoryListing,
  text: string,
): FreshnessDirectoryListing {
  const { moved, mayMean, unchanged, ...rest } = listing;
  const isNamed = fileNamesIn(text);
  const kept = {
    moved: moved?.filter((move) => move.split(MOVED_TO).some(isNamed)),
    mayMean: mayMean?.filter((line) => {
      const end = line.indexOf(MEANS);
      // The line that counts names without room has none.
      return end === -1 || isNamed(line.slice(0, end));
    }),
    unchanged: unchanged?.filter(isNamed),
  };
  return {
    ...rest,
    ...Object.fromEntries(Object.entries(kept).filter(([, named]) => (named?.length ?? 0) > 0)),
  };
}

/** Between the old and the new place of a file. */
const MOVED_TO = " → ";
/** Behind a name that may mean several files. */
const MEANS = ": ";
/** The most bytes and files of whole changes read beside a list, and how many are looked at. */
const MAXIMUM_NEAR_BYTES = 8 * 1024;
/** The same when only spoken-of files are read: that question takes several requests, and each repeats the list. */
const MAXIMUM_NAMED_BYTES = 3 * 1024;
const MAXIMUM_NEAR_FILES = 16;
const NEAR_CANDIDATES = 32;
/** The most unread files a list names, the least deep first. */
const MAXIMUM_NOT_READ = 24;
/** The most bytes of moves a list names; a file whose move has no room is named as not read. */
const MAXIMUM_MOVED_BYTES = 2 * 1024;
/** The most bytes of names that may mean several files, and of unchanged files, in a list. */
const MAXIMUM_NAMED_FILES_BYTES = 1024;
/** The most files told of one such name. */
const MAXIMUM_MEANT = 4;
/** Git's status of a file that moved without a change. */
const ONLY_MOVED = "R100";

/** The first of `names` that fit `MAXIMUM_NAMED_FILES_BYTES`. */
function fitting(names: readonly string[]): string[] {
  let bytes = 0;
  return names.filter((name) => {
    const fits = bytes + Buffer.byteLength(name) <= MAXIMUM_NAMED_FILES_BYTES;
    if (fits) bytes += Buffer.byteLength(name);
    return fits;
  });
}

/** What became of the files each name may mean; a last line counts the names without room. */
function meantFiles(meant: ReadonlyMap<string, readonly FreshnessChangedFile[]>): string[] {
  const names = [...meant].map(([name, files]) => {
    const told = files
      .slice(0, MAXIMUM_MEANT)
      .map(({ status, path, renamedTo }) =>
        freshnessChangeKind(status) === "moved"
          ? `moved ${path}${MOVED_TO}${renamedTo}`
          : `${freshnessChangeKind(status)} ${renamedTo ?? path}`,
      );
    const more = files.length - told.length;
    return `${name}${MEANS}${told.join(", ")}${more === 0 ? "" : `, and ${more} more`}`;
  });
  const fit = fitting(names);
  return fit.length === names.length
    ? fit
    : [...fit, `and ${names.length - fit.length} more names that may mean changed files`];
}

/** The files below `path` at `revision` that may be read and are none of `changed`. */
async function unchangedFiles(
  root: string,
  revision: string,
  path: string,
  changed: ReadonlySet<string>,
): Promise<string[]> {
  const raw = await freshnessGit(root, [
    ...["ls-tree", "-r", "-z", "--name-only", revision, "--", `${path}/`],
  ]);
  return raw
    .split("\0")
    .filter((name) => name !== "" && !changed.has(name) && freshnessEvidenceFileAllowed(name));
}

/** Every folder below `path` at `revision`. */
async function foldersBelow(root: string, revision: string, path: string): Promise<Set<string>> {
  const raw = await freshnessGit(root, [
    ...["ls-tree", "-r", "-d", "-z", "--name-only", revision, "--", `${path}/`],
  ]);
  return new Set(raw.split("\0").filter((name) => name !== ""));
}

/**
 * The files nearest to what the document says, first those it speaks of, then the least deep ones:
 * what stands directly in a folder says most about it.
 */
function nearestFirst(
  isSpokenOf: (file: FreshnessChangedFile) => boolean,
  files: readonly FreshnessChangedFile[],
): FreshnessChangedFile[] {
  const depths = new Map(
    files.map((file) => [file, isSpokenOf(file) ? 0 : file.path.split("/").length] as const),
  );
  const rank = (file: FreshnessChangedFile) => depths.get(file)!;
  return [...files].sort(
    (left, right) => rank(left) - rank(right) || left.path.localeCompare(right.path),
  );
}

/** The moves of the files the document speaks of that a list has room to name, by the old place. */
function namedMoves(spokenOf: readonly FreshnessChangedFile[]): Map<string, string> {
  const moves = new Map<string, string>();
  let bytes = 0;
  for (const { status, path, renamedTo } of spokenOf) {
    if (freshnessChangeKind(status) !== "moved" || renamedTo === null) continue;
    const move = `${path}${MOVED_TO}${renamedTo}`;
    if (bytes + Buffer.byteLength(move) > MAXIMUM_MOVED_BYTES) continue;
    bytes += Buffer.byteLength(move);
    moves.set(path, move);
  }
  return moves;
}

/**
 * The list of a folder's changed `files`, and the changes to read whole beside it: the nearest ones
 * that are text and fit together, at most `room` of them. `changesOf` reads the files' objects.
 */
export async function listedDirectoryChange(input: {
  root: string;
  finding: DocumentFreshnessFindingV1;
  verifiedRevision: string;
  path: string;
  files: readonly FreshnessChangedFile[];
  /** Every changed path below the folder, also those that may not be read and are not in `files`. */
  changed: ReadonlySet<string>;
  documentText: string;
  /** What an earlier answer to this question said it lacked: the paths it names come first. */
  lacked: string;
  /** Leaves out the near files that the document does not speak of. */
  onlyNamed: boolean;
  room: number;
  changesOf(files: readonly FreshnessChangedFile[]): Promise<DocumentFreshnessPathChange[]>;
}): Promise<{ near: DocumentFreshnessPathChange[]; listing: FreshnessDirectoryListing }> {
  const { root, finding, path, files } = input;
  const names = documentFileNames(finding, input.documentText);
  const isSpokenOf = names.speaksOf(files);
  const near: DocumentFreshnessPathChange[] = [];
  const maximumBytes = input.onlyNamed ? MAXIMUM_NAMED_BYTES : MAXIMUM_NEAR_BYTES;
  let bytes = 0;
  let lackedBytes = 0;
  const missedBefore = (file: { path: string; renamedTo: string | null }) =>
    input.lacked.includes(file.renamedTo ?? file.path);
  const nearest = nearestFirst(isSpokenOf, files);
  const spokenOf = nearest.filter(isSpokenOf);
  const moves = namedMoves(spokenOf);
  const toldByItsMove = (file: FreshnessChangedFile) =>
    file.status === ONLY_MOVED && moves.has(file.path);
  const lacked = nearest.filter(missedBefore);
  // What was lacked needs the room that files of no name in the document would take.
  const onlyNamed = input.onlyNamed || lacked.length > 0;
  const candidates = [
    ...lacked,
    ...nearest.filter(
      (file) => !missedBefore(file) && !toldByItsMove(file) && (!onlyNamed || isSpokenOf(file)),
    ),
  ].slice(0, NEAR_CANDIDATES);
  for (const change of await input.changesOf(candidates)) {
    if (near.length >= Math.min(MAXIMUM_NEAR_FILES, input.room)) break;
    const gone = change.disposition === "deleted";
    if (
      !gone &&
      (await freshnessBlob(root, finding.currentRevision, change.renamedTo ?? change.path)) === null
    )
      continue;
    const diff = gone ? null : await changedPathDiff(root, finding, change);
    const need =
      (diff === null ? 0 : changedPathDiffBytes(change, diff)) +
      // What replaced a path that is gone is read beside it.
      (gone || change.disposition === "renamed" ? EVIDENCE_BYTES_PER_PATH : 0);
    // Whole changes beside a question of several requests would multiply them.
    if (missedBefore(change) && !input.onlyNamed) {
      if (lackedBytes + need > MAXIMUM_JOINED_CHANGE_BYTES) continue;
      lackedBytes += need;
    } else {
      if (bytes + need > maximumBytes) continue;
      bytes += need;
    }
    near.push(change);
  }
  const lines = freshnessDirectoryListing({
    path,
    files,
    before: await foldersBelow(root, input.verifiedRevision, path),
    after: await foldersBelow(root, finding.currentRevision, path),
  });
  const read = new Set(near.map((change) => change.path));
  const notRead = spokenOf
    .filter((file) => !toldByItsMove(file) && !read.has(file.path))
    .map((file) => file.renamedTo ?? file.path);
  const mayMean = meantFiles(names.mayMean(files));
  const still = await unchangedFiles(root, finding.currentRevision, path, input.changed);
  const asFiles = still.map((at) => ({ status: "", path: at, renamedTo: null }));
  // A name that a changed file has as well does not say which of them is meant.
  const unchanged = fitting(
    asFiles.filter(names.speaksOf([...files, ...asFiles])).map((file) => file.path),
  );
  return {
    near,
    listing: {
      unread: files.length - near.length,
      lines,
      ...(notRead.length === 0 ? {} : { notRead: notRead.slice(0, MAXIMUM_NOT_READ) }),
      ...(notRead.length > MAXIMUM_NOT_READ
        ? { notReadMore: notRead.length - MAXIMUM_NOT_READ }
        : {}),
      ...(moves.size === 0 ? {} : { moved: [...moves.values()] }),
      ...(mayMean.length === 0 ? {} : { mayMean }),
      ...(unchanged.length === 0 ? {} : { unchanged }),
    },
  };
}
