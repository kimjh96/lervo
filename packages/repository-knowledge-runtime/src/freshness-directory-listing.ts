// A changed folder that one question cannot carry whole (ADR-1134): what the question is told of
// it. It gets the list of what changed below the folder and the whole changes of the files nearest
// to what the document says; the rest is named as not read.
import { inOneOrder } from "@lervo/name-order-contract";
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
   * The names the document writes that a file below the folder has, each with what became of every
   * such file; left out when there is none.
   */
  named?: FreshnessNamedFiles[];
  /** How many more names of changed files `named` has no room for, left out when there is none. */
  namedMore?: number;
  /** The same for names whose files did not change. */
  unchangedMore?: number;
  /**
   * In a request with a part of the document: the files that the other parts name and whose change
   * is not read, since a statement can rest on one without its name; left out when there is none.
   */
  notRead?: string[];
}

/** One name the document writes, with what became of each file below the folder that has it. */
export interface FreshnessNamedFiles {
  name: string;
  files: string[];
}

/** Behind a file whose change neither the list nor the evidence beside it tells. */
const NOT_READ = " (change not read)";
/** Between the old and the new place of a file. */
const MOVED_TO = " → ";
/** The most bytes of names a list tells of: with the counts they fit one reviewer's excerpt. */
const MAXIMUM_NAMED_FILES_BYTES = 2_600;
/** The most files told of one name. */
const MAXIMUM_FILES_OF_A_NAME = 4;

const namedLine = ({ name, files }: FreshnessNamedFiles) => `${name}: ${files.join(", ")}`;

/**
 * The listing of `path` as evidence. It says all that the listing does: a reviewer that gets the
 * evidence alone would otherwise refuse a correction that rests on a named file.
 */
export function freshnessListingText(path: string, listing: FreshnessDirectoryListing): string {
  const { lines, named = [], namedMore = 0, unchangedMore = 0 } = listing;
  return [
    path,
    ...lines,
    ...(namedMore === 0
      ? []
      : [`${namedMore} more names in the document that changed files have, not told of here`]),
    ...(unchangedMore === 0
      ? []
      : [`${unchangedMore} more names in the document whose files did not change`]),
    ...(named.length === 0
      ? []
      : [
          "names in the document, each with what became of every file below this folder that has it; one elsewhere is not told of, so a place given for it that none of these had is not shown wrong:",
        ]),
    ...named.map(namedLine),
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
  const { named = [], ...rest } = listing;
  const isNamed = fileNamesIn(text);
  const kept = named.filter(({ name }) => isNamed(name));
  const notRead = named
    .filter((entry) => !kept.includes(entry))
    .flatMap(({ files }) => files.flatMap(notReadPath));
  return {
    ...rest,
    ...(kept.length === 0 ? {} : { named: kept }),
    ...(notRead.length === 0 ? {} : { notRead }),
  };
}

/** The most bytes and files of whole changes read beside a list, and how many are looked at. */
const MAXIMUM_NEAR_BYTES = 8 * 1024;
/** The same when only spoken-of files are read: that question takes several requests, and each repeats the list. */
const MAXIMUM_NAMED_BYTES = 3 * 1024;
const MAXIMUM_NEAR_FILES = 16;
const NEAR_CANDIDATES = 32;
/** Git's status of a file that moved without a change. */
const ONLY_MOVED = "R100";
/** The status of a file that did not change, which Git does not tell of. */
const STANDS = "";

/** What became of a file. Behind it stands whether its change is read. */
function whatBecameOf({ status, path, renamedTo }: FreshnessChangedFile, isRead: boolean): string {
  if (status === STANDS) return `not changed ${path}`;
  const kind = freshnessChangeKind(status);
  if (kind === "deleted") return `gone from ${path}`;
  const place = kind === "moved" ? `${path}${MOVED_TO}${renamedTo}` : (renamedTo ?? path);
  if (status === ONLY_MOVED) return `moved ${place}`;
  return `${kind === "moved" ? "moved-and-changed" : kind} ${place}${isRead ? "" : NOT_READ}`;
}

/** The path a file has now, when `told` by `whatBecameOf` says that its change is not read. */
function notReadPath(told: string): string[] {
  if (!told.endsWith(NOT_READ)) return [];
  const [place = ""] = told
    .slice(told.indexOf(" ") + 1, -NOT_READ.length)
    .split(MOVED_TO)
    .slice(-1);
  return [place];
}

/**
 * What became of every file that has a name the document writes. Names that a move or a deletion
 * settles come first, since a name without room is as undetermined as one whose change is unread;
 * names whose files did not change come last.
 */
function namedFiles(
  named: ReadonlyMap<string, readonly FreshnessChangedFile[]>,
  read: ReadonlySet<string>,
): Pick<FreshnessDirectoryListing, "named" | "namedMore" | "unchangedMore"> {
  const rank = (files: readonly FreshnessChangedFile[]) => {
    const kinds = files.filter(({ status }) => status !== STANDS).map((file) => file.status);
    if (kinds.length === 0) return 2;
    return kinds.some((status) => ["moved", "deleted"].includes(freshnessChangeKind(status)))
      ? 0
      : 1;
  };
  const told: FreshnessNamedFiles[] = [];
  const more = { changed: 0, unchanged: 0 };
  let bytes = 0;
  const ranked = [...named]
    .map(([name, files]) => ({ name, files, rank: rank(files) }))
    .sort((left, right) => left.rank - right.rank);
  for (const { name, files, rank } of ranked) {
    const shown = files.slice(0, MAXIMUM_FILES_OF_A_NAME);
    const entry = {
      name,
      files: [
        ...shown.map((file) => whatBecameOf(file, read.has(file.path))),
        ...(files.length === shown.length ? [] : [`and ${files.length - shown.length} more files`]),
      ],
    };
    const size = Buffer.byteLength(namedLine(entry)) + 1;
    if (bytes + size > MAXIMUM_NAMED_FILES_BYTES) more[rank === 2 ? "unchanged" : "changed"] += 1;
    else {
      bytes += size;
      told.push(entry);
    }
  }
  return {
    ...(told.length === 0 ? {} : { named: told }),
    ...(more.changed === 0 ? {} : { namedMore: more.changed }),
    ...(more.unchanged === 0 ? {} : { unchangedMore: more.unchanged }),
  };
}

/** The files below `path` at `revision` that may be read and are none of `changed`. */
async function standingFiles(
  root: string,
  revision: string,
  path: string,
  changed: ReadonlySet<string>,
): Promise<FreshnessChangedFile[]> {
  const raw = await freshnessGit(root, [
    ...["ls-tree", "-r", "-z", "--name-only", revision, "--", `${path}/`],
  ]);
  return raw
    .split("\0")
    .filter((name) => name !== "" && !changed.has(name) && freshnessEvidenceFileAllowed(name))
    .map((path) => ({ status: STANDS, path, renamedTo: null }));
}

/** Every folder below `path` at `revision`. */
async function foldersBelow(root: string, revision: string, path: string): Promise<Set<string>> {
  const raw = await freshnessGit(root, [
    ...["ls-tree", "-r", "-d", "-z", "--name-only", revision, "--", `${path}/`],
  ]);
  return new Set(raw.split("\0").filter((name) => name !== ""));
}

/**
 * The files nearest to what the document says, first those it speaks of, the ones that are gone
 * behind the others because the list tells it, then the least deep ones: what stands directly in a
 * folder says most about it.
 */
function nearestFirst(
  isSpokenOf: (file: FreshnessChangedFile) => boolean,
  files: readonly FreshnessChangedFile[],
): FreshnessChangedFile[] {
  const spoken = ({ status }: FreshnessChangedFile) =>
    freshnessChangeKind(status) === "deleted" ? 1 : 0;
  const ranks = new Map(
    // A file below the folder has two names in its path or more.
    files.map(
      (file) => [file, isSpokenOf(file) ? spoken(file) : file.path.split("/").length] as const,
    ),
  );
  const rank = (file: FreshnessChangedFile) => ranks.get(file)!;
  return [...files].sort(
    (left, right) => rank(left) - rank(right) || inOneOrder(left.path, right.path),
  );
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
  const toldByItsMove = (file: FreshnessChangedFile) =>
    file.status === ONLY_MOVED && isSpokenOf(file);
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
  const standing = await standingFiles(root, finding.currentRevision, path, input.changed);
  return {
    near,
    listing: {
      unread: files.length - near.length,
      lines,
      ...namedFiles(
        names.named([...files, ...standing]),
        new Set(near.map((change) => change.path)),
      ),
    },
  };
}
