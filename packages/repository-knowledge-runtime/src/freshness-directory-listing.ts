// A changed folder that one question cannot carry whole (ADR-1134): what the question is told of
// it. It gets the list of what changed below the folder and the whole changes of the files nearest
// to what the document says; the rest is named as not read.
import {
  MAXIMUM_JOINED_CHANGE_BYTES,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessPathChange,
} from "@lervo/repository-knowledge";

import { changedPathDiff, changedPathDiffBytes } from "./freshness-changed-path-text.js";
import { EVIDENCE_BYTES_PER_PATH } from "./freshness-evidence-share.js";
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
}

/** Says what the named moves leave out, so that a file the document names and they do not has not moved. */
const MOVES_TOLD =
  "moved, as old place → new place. Every moved file whose name the document writes is here, except one named below as not read, one that may not be read at all, and a name that several changed files share:";

/**
 * The listing of `path` as evidence. It says all that the listing does: a reviewer that gets the
 * evidence alone would otherwise refuse a correction that rests on a named move. The reviewer's
 * excerpt can end before the last names of unread files, so their number comes before them.
 */
export function freshnessListingText(path: string, listing: FreshnessDirectoryListing): string {
  const { lines, moved = [], notRead = [], notReadMore = 0 } = listing;
  return [
    path,
    ...lines,
    ...(moved.length === 0 ? [] : [MOVES_TOLD, ...moved]),
    ...(notRead.length === 0
      ? []
      : [
          `changed, but the change is not read (${notRead.length + notReadMore} files):`,
          ...notRead,
        ]),
  ].join("\n");
}

/** What `git diff --name-status` tells of one changed file. */
export interface FreshnessChangedFile {
  status: string;
  path: string;
  renamedTo: string | null;
}

/** The most bytes a list takes: every page of a split request repeats it. */
const MAXIMUM_LISTING_BYTES = 3 * 1024;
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
/** Git's status of a file that moved without a change. */
const ONLY_MOVED = "R100";

type Kind = "added" | "deleted" | "moved" | "modified";
const KINDS: readonly Kind[] = ["added", "deleted", "moved", "modified"];

/** Changed files by kind, with the deepest folder that every moved one of them left. */
interface Changes extends Record<Kind, number> {
  movedFrom: string | null;
}

/** The changed files at or below one folder. */
interface Folder {
  path: string;
  counts: Changes;
  direct: Changes;
  folders: Map<string, Folder>;
}

const none = (): Changes => ({ added: 0, deleted: 0, moved: 0, modified: 0, movedFrom: null });
const total = (counts: Changes) => KINDS.reduce((sum, kind) => sum + counts[kind], 0);
const emptyFolder = (path: string): Folder => ({
  path,
  counts: none(),
  direct: none(),
  folders: new Map(),
});

function kindOf(status: string): Kind {
  if (status.startsWith("R")) return "moved";
  if (status === "D") return "deleted";
  return status === "A" || status.startsWith("C") ? "added" : "modified";
}

/** The deepest folder above both `folder` and `path`, which may be the repository's own, "". */
function sharedFolder(folder: string | null, path: string): string {
  const above = path.split("/").slice(0, -1);
  if (folder === null) return above.join("/");
  const names = folder.split("/");
  const differs = names.findIndex((name, index) => name !== above[index]);
  return names.slice(0, differs === -1 ? names.length : differs).join("/");
}

function countChange(changes: Changes, file: FreshnessChangedFile): void {
  const kind = kindOf(file.status);
  changes[kind] += 1;
  if (kind === "moved") changes.movedFrom = sharedFolder(changes.movedFrom, file.path);
}

function folderTree(root: string, files: readonly FreshnessChangedFile[]): Folder {
  const top = emptyFolder(root);
  for (const file of files) {
    const path = file.renamedTo ?? file.path;
    // A file that moved out of the folder is told at the place it left.
    const below = (path.startsWith(`${root}/`) ? path : file.path).slice(root.length + 1);
    let folder = top;
    countChange(folder.counts, file);
    for (const name of below.split("/").slice(0, -1)) {
      const next = folder.folders.get(name) ?? emptyFolder(`${folder.path}/${name}`);
      folder.folders.set(name, next);
      folder = next;
      countChange(folder.counts, file);
    }
    countChange(folder.direct, file);
  }
  return top;
}

interface Line {
  folder: Folder;
  /** Only the files directly in the folder, because its subfolders have lines of their own. */
  split: boolean;
}

/**
 * The changed files below `path`, counted by subfolder, in at most `MAXIMUM_LISTING_BYTES`. The
 * subfolder with the most of them is split into its own while the list has room. `before` and
 * `after` hold every folder below `path` at the two revisions, so a new or removed one is told.
 */
export function freshnessDirectoryListing(input: {
  path: string;
  files: readonly FreshnessChangedFile[];
  before: ReadonlySet<string>;
  after: ReadonlySet<string>;
}): string[] {
  const text = ({ folder, split }: Line) => {
    const counts = split ? folder.direct : folder.counts;
    const { movedFrom } = counts;
    // A move below one folder says nothing of another place.
    const left =
      movedFrom === null || movedFrom === "" || movedFrom === folder.path
        ? ""
        : ` from ${movedFrom}/${input.after.has(movedFrom) ? "" : " (gone)"}`;
    const kinds = KINDS.filter((kind) => counts[kind] > 0).map(
      (kind) => `${counts[kind]} ${kind}${kind === "moved" ? left : ""}`,
    );
    const state =
      folder.path === input.path || input.before.has(folder.path) === input.after.has(folder.path)
        ? ""
        : input.after.has(folder.path)
          ? "new folder, "
          : "folder removed, ";
    return `${folder.path}/${split ? " (directly in it)" : ""}: ${state}${kinds.join(", ")}`;
  };
  const bytes = (lines: readonly Line[]) =>
    lines.reduce((sum, line) => sum + Buffer.byteLength(text(line)) + 1, 0);
  const divided = (folder: Folder): Line[] => [
    ...(total(folder.direct) === 0 ? [] : [{ folder, split: true }]),
    ...[...folder.folders.values()].map((below) => ({ folder: below, split: false })),
  ];
  let lines = divided(folderTree(input.path, input.files));
  const whole = new Set<Folder>();
  // A list over the bound already is not split further: only a longer one could come of it.
  while (bytes(lines) <= MAXIMUM_LISTING_BYTES) {
    const [largest] = lines
      .filter(({ folder, split }) => !split && folder.folders.size > 0 && !whole.has(folder))
      .sort((left, right) => total(right.folder.counts) - total(left.folder.counts));
    if (largest === undefined) break;
    const next = lines.flatMap((line) => (line === largest ? divided(line.folder) : [line]));
    if (bytes(next) <= MAXIMUM_LISTING_BYTES) lines = next;
    else whole.add(largest.folder);
  }
  lines.sort((left, right) => left.folder.path.localeCompare(right.folder.path));
  // Only a folder with very many subfolders is over the bound here: the largest changes stay.
  const size = ({ folder, split }: Line) => total(split ? folder.direct : folder.counts);
  const left = new Set<Line>();
  let listed = bytes(lines);
  for (const smallest of [...lines].sort((one, other) => size(one) - size(other))) {
    if (listed <= MAXIMUM_LISTING_BYTES || left.size === lines.length - 1) break;
    listed -= bytes([smallest]);
    left.add(smallest);
  }
  return [
    ...lines.filter((line) => !left.has(line)).map(text),
    ...(left.size === 0 ? [] : [`and changes in ${left.size} more places below ${input.path}/`]),
  ];
}

/** Every folder below `path` at `revision`. */
async function foldersBelow(root: string, revision: string, path: string): Promise<Set<string>> {
  const raw = await freshnessGit(root, [
    ...["ls-tree", "-r", "-d", "-z", "--name-only", revision, "--", `${path}/`],
  ]);
  return new Set(raw.split("\0").filter((name) => name !== ""));
}

/** `text` as its words in lower case, with a space around each: "readHistory.ts" is " read history ts ". */
const spokenWords = (text: string): string =>
  ` ${text
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")
    .join(" ")} `;

/**
 * Whether a document speaks of a file: it links it, writes its name, or says the two or more words
 * of its name in order ("the history reader" for `history-reader.mjs`). One word is no name. A name
 * that several of `files` share, such as `main.tsx`, points to one of them only when it is written
 * with folders that no other has (`host/main.tsx`).
 */
function speaksOf(
  finding: DocumentFreshnessFindingV1,
  documentText: string,
  files: readonly FreshnessChangedFile[],
): (file: FreshnessChangedFile) => boolean {
  const linked = new Set(finding.references.map((reference) => reference.target));
  const words = spokenWords(documentText);
  const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const holders = new Map<string, FreshnessChangedFile[]>();
  for (const file of files)
    for (const name of new Set([nameOf(file.path), nameOf(file.renamedTo ?? file.path)]))
      holders.set(name, [...(holders.get(name) ?? []), file]);
  const endsWith = (path: string, end: string) => `/${path}`.endsWith(`/${end}`);
  const writtenWithItsFolder = (path: string, sharing: readonly FreshnessChangedFile[]) => {
    const names = path.split("/");
    return names.slice(0, -1).some((_, start) => {
      const end = names.slice(start).join("/");
      return (
        words.includes(spokenWords(end)) &&
        sharing.filter((file) => endsWith(file.path, end) || endsWith(file.renamedTo ?? "", end))
          .length === 1
      );
    });
  };
  const speaksOfPath = (path: string) => {
    if (linked.has(path)) return true;
    const name = nameOf(path);
    const sharing = holders.get(name) ?? [];
    if (sharing.length > 1) return writtenWithItsFolder(path, sharing);
    const spoken = spokenWords(name.replace(/(?<=.)\..*$/u, ""));
    return (
      words.includes(spokenWords(name)) || (spoken.trim().includes(" ") && words.includes(spoken))
    );
  };
  return ({ path, renamedTo }) =>
    speaksOfPath(path) || (renamedTo !== null && speaksOfPath(renamedTo));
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
    if (kindOf(status) !== "moved" || renamedTo === null) continue;
    const move = `${path} → ${renamedTo}`;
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
  documentText: string;
  /** What an earlier answer to this question said it lacked: the paths it names come first. */
  lacked: string;
  /** Leaves out the near files that the document does not speak of. */
  onlyNamed: boolean;
  room: number;
  changesOf(files: readonly FreshnessChangedFile[]): Promise<DocumentFreshnessPathChange[]>;
}): Promise<{ near: DocumentFreshnessPathChange[]; listing: FreshnessDirectoryListing }> {
  const { root, finding, path, files } = input;
  const isSpokenOf = speaksOf(finding, input.documentText, files);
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
    },
  };
}
